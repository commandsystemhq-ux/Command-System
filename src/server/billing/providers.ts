import { createHmac, timingSafeEqual } from 'node:crypto'

export type BillingProviderName = 'creem' | 'polar' | 'whop'
export type SubscriptionLifecycle = 'active' | 'trialing' | 'past_due' | 'canceled' | 'expired'

export interface NormalizedBillingEvent {
  provider: BillingProviderName
  externalEventId: string
  eventType: string
  organizationId: string
  subscriptionId: string | null
  subscriptionStatus: SubscriptionLifecycle | null
  planCode: string | null
  periodEnd: string | null
  payload: Record<string, unknown>
}

export interface BillingRpcClient {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>
}

export interface BillingProviderAdapter {
  createCheckout(input: CreemCheckoutInput): Promise<{ checkoutUrl: string; checkoutId: string }>
  verifyWebhook(rawBody: string, signature: string | null): boolean
  normalizeWebhook(payload: unknown): NormalizedBillingEvent
}

export interface CreemCheckoutInput {
  organizationId: string
  planCode: string
  customerEmail: string
  successUrl: string
}

export interface CreemOptions {
  apiKey?: string
  productId?: string
  webhookSecret?: string
  fetcher?: typeof fetch
}

function safeSignatureEqual(expected: Buffer, suppliedHex: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(suppliedHex)) return false
  const supplied = Buffer.from(suppliedHex, 'hex')
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

export function verifyCreemWebhookSignature(
  rawBody: string,
  signature: string | null,
  secret: string | undefined,
): boolean {
  if (!signature || !secret) return false
  const timestampVersioned = /(?:^|,)t=(\d+)(?:,|$).*?(?:^|,)v1=([a-f0-9]{64})(?:,|$)/i.exec(signature)
  if (timestampVersioned) {
    const timestamp = Number(timestampVersioned[1])
    if (!Number.isSafeInteger(timestamp)) return false
    const expected = createHmac('sha256', secret)
      .update(`${timestamp}.${rawBody}`)
      .digest()
    return safeSignatureEqual(expected, timestampVersioned[2])
  }
  const bareSignature = /^(?:sha256=)?([a-f0-9]{64})$/i.exec(signature.trim())
  if (!bareSignature) return false
  return safeSignatureEqual(
    createHmac('sha256', secret).update(rawBody).digest(),
    bareSignature[1],
  )
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('INVALID_BILLING_WEBHOOK')
  }
  return value as Record<string, unknown>
}

function nestedString(
  values: Array<Record<string, unknown> | undefined>,
  key: string,
): string | null {
  for (const value of values) {
    if (typeof value?.[key] === 'string') return value[key]
  }
  return null
}

const CREEM_EVENT_STATUS: Record<string, SubscriptionLifecycle | null> = {
  'checkout.completed': 'active',
  'subscription.active': 'active',
  'subscription.paid': 'active',
  'subscription.trialing': 'trialing',
  'subscription.past_due': 'past_due',
  'subscription.canceled': 'canceled',
  'subscription.cancelled': 'canceled',
  'subscription.expired': 'expired',
}

export function normalizeCreemEvent(payloadValue: unknown): NormalizedBillingEvent {
  const payload = asObject(payloadValue)
  const data = payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
    ? payload.data as Record<string, unknown>
    : payload
  const subscription = data.subscription && typeof data.subscription === 'object'
    ? data.subscription as Record<string, unknown>
    : undefined
  const metadata = (data.metadata && typeof data.metadata === 'object'
    ? data.metadata
    : payload.metadata) as Record<string, unknown> | undefined
  const eventType = typeof payload.eventType === 'string'
    ? payload.eventType
    : typeof payload.event_type === 'string'
      ? payload.event_type
      : typeof payload.type === 'string'
        ? payload.type
        : null
  const eventId = typeof payload.id === 'string' ? payload.id : null
  const organizationId = typeof metadata?.organization_id === 'string'
    ? metadata.organization_id
    : null
  if (!eventType || !eventId || !organizationId) throw new Error('BILLING_WEBHOOK_FIELDS_REQUIRED')

  const subscriptionId = nestedString([subscription], 'id')
    ?? nestedString([data], 'subscription_id')
    ?? (eventType.startsWith('subscription.') ? nestedString([data], 'id') : null)
  const status = CREEM_EVENT_STATUS[eventType]
    ?? (typeof subscription?.status === 'string'
      && ['active', 'trialing', 'past_due', 'canceled', 'expired'].includes(subscription.status)
      ? subscription.status as SubscriptionLifecycle
      : null)
  const planCode = nestedString([metadata, subscription, data], 'plan_code')
    ?? nestedString([data, subscription], 'product_id')
  const periodEnd = nestedString([subscription, data], 'current_period_end')
    ?? nestedString([subscription, data], 'period_end')
  return {
    provider: 'creem',
    externalEventId: eventId,
    eventType,
    organizationId,
    subscriptionId,
    subscriptionStatus: status,
    planCode,
    periodEnd,
    payload,
  }
}

export function createCreemAdapter(options: CreemOptions = {}): BillingProviderAdapter {
  const apiKey = options.apiKey ?? process.env.CREEM_API_KEY
  const webhookSecret = options.webhookSecret ?? process.env.CREEM_WEBHOOK_SECRET
  const fetcher = options.fetcher ?? fetch
  return {
    async createCheckout(input) {
      const planProductId = process.env[`CREEM_${input.planCode.toUpperCase()}_PRODUCT_ID`]
      const productId = options.productId ?? planProductId ?? process.env.CREEM_PRODUCT_ID
      if (!apiKey || !productId) throw new Error('CREEM_CHECKOUT_CONFIGURATION_REQUIRED')
      const response = await fetcher('https://api.creem.io/v1/checkouts', {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          product_id: productId,
          success_url: input.successUrl,
          customer: { email: input.customerEmail },
          metadata: { organization_id: input.organizationId, plan_code: input.planCode },
        }),
      })
      if (!response.ok) throw new Error(`CREEM_CHECKOUT_ERROR:${response.status}`)
      const result = await response.json() as { id?: string; checkout_url?: string; url?: string }
      const checkoutUrl = result.checkout_url ?? result.url
      if (!result.id || !checkoutUrl) throw new Error('CREEM_CHECKOUT_RESPONSE_INVALID')
      return { checkoutUrl, checkoutId: result.id }
    },
    verifyWebhook: (rawBody, signature) =>
      verifyCreemWebhookSignature(rawBody, signature, webhookSecret),
    normalizeWebhook: normalizeCreemEvent,
  }
}

function unconfiguredAdapter(provider: Exclude<BillingProviderName, 'creem'>): BillingProviderAdapter {
  return {
    async createCheckout() {
      throw new Error(`${provider.toUpperCase()}_ADAPTER_NOT_CONFIGURED`)
    },
    verifyWebhook() {
      throw new Error(`${provider.toUpperCase()}_SIGNATURE_ADAPTER_NOT_CONFIGURED`)
    },
    normalizeWebhook() {
      throw new Error(`${provider.toUpperCase()}_EVENT_ADAPTER_NOT_CONFIGURED`)
    },
  }
}

export function getBillingProvider(provider: BillingProviderName): BillingProviderAdapter {
  if (provider === 'creem') return createCreemAdapter()
  return unconfiguredAdapter(provider)
}

export function getBillingProviderFromEnvironment(): BillingProviderAdapter {
  const configured = process.env.BILLING_PROVIDER ?? 'creem'
  if (configured !== 'creem' && configured !== 'polar' && configured !== 'whop') {
    throw new Error('UNSUPPORTED_BILLING_PROVIDER')
  }
  return getBillingProvider(configured)
}

export async function processCreemWebhook(
  rawBody: string,
  signature: string | null,
  client: BillingRpcClient,
  adapter: BillingProviderAdapter = createCreemAdapter(),
): Promise<NormalizedBillingEvent> {
  if (!adapter.verifyWebhook(rawBody, signature)) throw new Error('INVALID_CREEM_WEBHOOK_SIGNATURE')
  let payload: unknown
  try {
    payload = JSON.parse(rawBody) as unknown
  } catch {
    throw new Error('INVALID_CREEM_WEBHOOK_JSON')
  }
  const event = adapter.normalizeWebhook(payload)
  const billingEvent = await client.rpc('record_billing_event', {
    p_org_id: event.organizationId,
    p_provider: event.provider,
    p_external_event_id: event.externalEventId,
    p_event_type: event.eventType,
    p_payload: event.payload,
  })
  if (billingEvent.error) throw new Error(`record_billing_event:${billingEvent.error.message}`)
  if (event.subscriptionId && event.subscriptionStatus && event.planCode) {
    const subscription = await client.rpc('upsert_billing_subscription', {
      p_org_id: event.organizationId,
      p_provider: event.provider,
      p_external_subscription_id: event.subscriptionId,
      p_status: event.subscriptionStatus,
      p_plan_code: event.planCode,
      p_period_end: event.periodEnd,
      p_metadata: { last_event_id: event.externalEventId },
    })
    if (subscription.error) throw new Error(`upsert_billing_subscription:${subscription.error.message}`)
  }
  return event
}
