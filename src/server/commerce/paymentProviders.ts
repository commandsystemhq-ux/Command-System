import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

export type PaymentProviderName = 'moyasar' | 'tap' | 'stripe' | 'paymob'
export type PaymentMode = 'live' | 'dry-run'

export interface CreatePaymentLinkInput {
  amountMinor: number
  currency: string
  description: string
  successUrl?: string
  customerEmail?: string
  metadata?: Record<string, string>
  quantity?: number
}

export interface PaymentLink {
  provider: PaymentProviderName
  paymentId: string
  url: string
  mode: PaymentMode
  payload: Record<string, unknown>
}

export interface NormalizedPaymentEvent {
  provider: PaymentProviderName
  eventId: string
  externalPaymentId: string
  paymentLinkId: string | null
  documentId: string | null
  eventType: string
  status: 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'expired' | 'refunded' | 'unknown'
  amountMinor: number | null
  currency: string | null
  metadata: Record<string, unknown>
  originalPayload: Record<string, unknown>
}

export type PaymentWebhookHeaders = Headers | Record<string, string | null | undefined>

export interface PaymentCrypto {
  hmac(algorithm: 'sha256' | 'sha512', secret: string | Uint8Array, data: string): Uint8Array
}

export interface PaymentProviderOptions {
  apiKey?: string
  secretKey?: string
  integrationId?: string
  webhookSecret?: string
  fetcher?: typeof fetch
  crypto?: PaymentCrypto
  nowSeconds?: () => number
}

export interface PaymentProviderAdapter {
  createPaymentLink(input: CreatePaymentLinkInput): Promise<PaymentLink>
  verifyWebhook(rawBody: string, headers: PaymentWebhookHeaders): boolean
  normalizeWebhook(payload: unknown): NormalizedPaymentEvent
}

const nodeCrypto: PaymentCrypto = {
  hmac: (algorithm, secret, data) =>
    createHmac(algorithm, secret).update(data).digest(),
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('PAYMENT_WEBHOOK_INVALID')
  }
  return value as Record<string, unknown>
}

function objectAt(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function stringAt(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value
    if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
  }
  return null
}

function safeEqualHex(expected: Uint8Array, suppliedHex: string): boolean {
  if (!/^[a-f0-9]+$/i.test(suppliedHex) || suppliedHex.length % 2 !== 0) return false
  const supplied = Buffer.from(suppliedHex, 'hex')
  return supplied.length === expected.length && timingSafeEqual(Buffer.from(expected), supplied)
}

function validPaymentInput(input: CreatePaymentLinkInput): void {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0
    || !/^[A-Z]{3}$/.test(input.currency)
    || typeof input.description !== 'string' || input.description.trim() === ''
    || (input.quantity !== undefined
      && (!Number.isSafeInteger(input.quantity) || input.quantity <= 0))
    || (input.metadata !== undefined
      && (!input.metadata || typeof input.metadata !== 'object' || Array.isArray(input.metadata)))) {
    throw new Error('PAYMENT_LINK_INPUT_INVALID')
  }
  if (input.successUrl !== undefined) {
    let url: URL
    try {
      url = new URL(input.successUrl)
    } catch {
      throw new Error('PAYMENT_LINK_URL_INVALID')
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new Error('PAYMENT_LINK_URL_INVALID')
    }
  }
}

function normalizedUrl(
  provider: PaymentProviderName,
  value: unknown,
): string {
  if (typeof value !== 'string') throw new Error(`${provider.toUpperCase()}_PAYMENT_URL_MISSING`)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${provider.toUpperCase()}_PAYMENT_URL_INVALID`)
  }
  const domains: Record<PaymentProviderName, string[]> = {
    moyasar: ['moyasar.com'],
    tap: ['tap.company'],
    stripe: ['stripe.com'],
    paymob: ['paymob.com', 'paymobsolutions.com'],
  }
  const hostname = url.hostname.toLowerCase()
  if (url.protocol !== 'https:' || url.username || url.password
    || !domains[provider].some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))) {
    throw new Error(`${provider.toUpperCase()}_PAYMENT_URL_INVALID`)
  }
  return url.toString()
}

function dryRun(provider: PaymentProviderName, input: CreatePaymentLinkInput): PaymentLink {
  const canonicalInput = JSON.stringify({
    amountMinor: input.amountMinor,
    currency: input.currency,
    description: input.description,
    successUrl: input.successUrl ?? null,
    customerEmail: input.customerEmail ?? null,
    metadata: input.metadata ?? {},
    quantity: input.quantity ?? 1,
  })
  const id = createHash('sha256').update(canonicalInput).digest('hex').slice(0, 20)
  return {
    provider,
    paymentId: `dry-run-${provider}-${id}`,
    url: `https://dry-run.invalid/${provider}/${id}`,
    mode: 'dry-run',
    payload: { amountMinor: input.amountMinor, currency: input.currency, metadata: input.metadata ?? {} },
  }
}

function normalizedStatus(value: unknown, eventType: string): NormalizedPaymentEvent['status'] {
  const status = typeof value === 'string' ? value.toLowerCase() : ''
  if (['succeeded', 'paid', 'captured', 'success', 'completed'].includes(status)
    || /paid|succeed|captur|complete/.test(eventType.toLowerCase())) return 'succeeded'
  if (['failed', 'declined', 'error'].includes(status)
    || /fail|declin|error/.test(eventType.toLowerCase())) return 'failed'
  if (['cancelled', 'canceled', 'voided'].includes(status)
    || /cancel|void/.test(eventType.toLowerCase())) return 'cancelled'
  if (['refunded', 'refund'].includes(status) || /refund/.test(eventType.toLowerCase())) return 'refunded'
  if (['pending', 'initiated', 'processing', 'created'].includes(status)
    || /pending|initiated|processing|created/.test(eventType.toLowerCase())) return 'pending'
  return 'unknown'
}

const THREE_DECIMAL_CURRENCIES = new Set(['BHD', 'JOD', 'KWD', 'OMR'])

function providerSpecificStatus(
  provider: PaymentProviderName,
  data: Record<string, unknown>,
  eventType: string,
): NormalizedPaymentEvent['status'] | null {
  const type = eventType.toLowerCase()
  if (/refund/.test(type) || data.is_refunded === true) return 'refunded'
  if (provider === 'stripe') {
    if (type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded') {
      return data.payment_status === 'paid' ? 'succeeded' : 'pending'
    }
    if (type === 'checkout.session.async_payment_failed') return 'failed'
    if (type === 'checkout.session.expired') return 'expired'
    return null
  }
  if (provider === 'paymob') {
    if (data.is_voided === true) return 'cancelled'
    if (data.pending === true) return 'pending'
    if (data.success === true) return 'succeeded'
    if (data.success === false) return 'failed'
  }
  return null
}

function normalizeEvent(provider: PaymentProviderName, value: unknown): NormalizedPaymentEvent {
  const root = asObject(value)
  const outerData = objectAt(root.data) ?? objectAt(root.obj)
  const data = (outerData && objectAt(outerData.object)) ?? outerData ?? root
  const metadata = objectAt(data.metadata) ?? objectAt(root.metadata) ?? {}
  const eventType = stringAt(root.type, root.event, root.event_type, root.eventType, data.status)
  const paymentId = stringAt(
    data.payment_intent,
    data.payment_id,
    data.charge_id,
    data.invoice_id,
    data.id,
  )
  const eventId = stringAt(root.event_id, data.event_id, root.id, paymentId)
  const amount = data.amount_total ?? data.amount ?? data.amount_cents ?? data.amount_minor
  const currency = stringAt(data.currency, objectAt(data.currency)?.code)
  let numericAmount = typeof amount === 'number' && Number.isFinite(amount) ? amount : null
  if (provider === 'tap' && numericAmount !== null) {
    // Tap reports decimal major units; the rest of the system uses integer minor units.
    const exponent = THREE_DECIMAL_CURRENCIES.has(currency?.toUpperCase() ?? '') ? 3 : 2
    numericAmount = Math.round(numericAmount * 10 ** exponent)
  }
  if (!eventType || !eventId || !paymentId) throw new Error('PAYMENT_WEBHOOK_FIELDS_REQUIRED')
  const safePayload = redactSensitiveFields(root) as Record<string, unknown>
  const safeMetadata = redactSensitiveFields(metadata) as Record<string, unknown>
  return {
    provider,
    eventId,
    externalPaymentId: paymentId,
    paymentLinkId: stringAt(
      metadata.payment_link_id,
      metadata.paymentLinkId,
      data.payment_link_id,
      data.payment_link,
    ),
    documentId: stringAt(metadata.document_id, metadata.documentId, data.document_id),
    eventType,
    status: providerSpecificStatus(provider, data, eventType)
      ?? normalizedStatus(data.status ?? data.payment_status, eventType),
    amountMinor: numericAmount,
    currency: currency?.toUpperCase() ?? null,
    metadata: safeMetadata,
    originalPayload: safePayload,
  }
}

function redactSensitiveFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSensitiveFields)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, nested]) => [
    key,
    /secret|token|authorization|signature|hmac|password|(^|_)pan$|cvv|cvc/i.test(key)
      ? '[REDACTED]'
      : redactSensitiveFields(nested),
  ]))
}

function tapCanonicalPayload(value: unknown): string | null {
  const root = objectAt(value)
  if (!root) return null
  const reference = objectAt(root.reference) ?? {}
  const transaction = objectAt(root.transaction) ?? {}
  if (typeof root.id !== 'string' || typeof root.amount !== 'number'
    || typeof root.currency !== 'string' || typeof root.status !== 'string') return null
  const decimals = ['BHD', 'JOD', 'KWD', 'OMR'].includes(root.currency) ? 3 : 2
  const amount = root.amount.toFixed(decimals)
  const field = (value: unknown) => value === undefined || value === null ? '' : String(value)
  return `x_id${root.id}x_amount${amount}x_currency${root.currency}`
    + `x_gateway_reference${field(reference.gateway)}`
    + `x_payment_reference${field(reference.payment)}`
    + `x_status${root.status}x_created${field(transaction.created)}`
}

export function verifyMoyasarWebhookSignature(
  rawBody: string,
  signature: string | null,
  secret: string | undefined,
  crypto: PaymentCrypto = nodeCrypto,
): boolean {
  if (!signature || !secret) return false
  const supplied = /^(?:sha256=)?([a-f0-9]{64})$/i.exec(signature.trim())?.[1]
  if (!supplied) return false
  return safeEqualHex(crypto.hmac('sha256', secret, rawBody), supplied)
}

export function verifyTapWebhookSignature(
  payload: unknown,
  signature: string | null,
  secret: string | undefined,
  crypto: PaymentCrypto = nodeCrypto,
): boolean {
  if (!signature || !secret) return false
  const canonical = tapCanonicalPayload(payload)
  if (!canonical) return false
  const supplied = /^(?:sha256=)?([a-f0-9]{64})$/i.exec(signature.trim())?.[1]
  return Boolean(supplied && safeEqualHex(crypto.hmac('sha256', secret, canonical), supplied))
}

export function verifyStripeWebhookSignature(
  rawBody: string,
  signature: string | null,
  secret: string | undefined,
  crypto: PaymentCrypto = nodeCrypto,
  nowSeconds = Math.floor(Date.now() / 1_000),
): boolean {
  if (!signature || !secret) return false
  const timestamp = /(?:^|,)t=(\d+)(?:,|$)/.exec(signature)?.[1]
  const signatures = [...signature.matchAll(/(?:^|,)v1=([a-f0-9]{64})(?:,|$)/gi)]
    .map((match) => match[1]!)
  if (!timestamp || signatures.length === 0 || !/^\d+$/.test(timestamp)) return false
  const seconds = Number(timestamp)
  if (!Number.isSafeInteger(seconds) || Math.abs(nowSeconds - seconds) > 300) return false
  const expected = crypto.hmac('sha256', secret, `${timestamp}.${rawBody}`)
  return signatures.some((candidate) => safeEqualHex(expected, candidate))
}

const PAYMOB_HMAC_FIELDS = [
  'amount_cents', 'created_at', 'currency', 'error_occured', 'has_parent_transaction',
  'id', 'integration_id', 'is_3d_secure', 'is_auth', 'is_capture', 'is_refunded',
  'is_standalone_payment', 'is_voided', 'order.id', 'owner', 'pending',
  'source_data.pan', 'source_data.sub_type', 'source_data.type', 'success',
] as const

function nestedPath(record: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((current, key) => objectAt(current)?.[key], record)
}

export function verifyPaymobWebhookSignature(
  payloadValue: unknown,
  signature: string | null,
  secret: string | undefined,
  crypto: PaymentCrypto = nodeCrypto,
): boolean {
  if (!signature || !secret) return false
  const root = objectAt(payloadValue)
  const payload = root && (objectAt(root.obj) ?? objectAt(root.data) ?? root)
  if (!payload) return false
  const values = PAYMOB_HMAC_FIELDS.map((field) => nestedPath(payload, field))
  if (values.some((value) => value === undefined || value === null)) return false
  const canonical = values.map(String).join('')
  const supplied = /^(?:sha512=)?([a-f0-9]{128})$/i.exec(signature.trim())?.[1]
  return Boolean(supplied && safeEqualHex(crypto.hmac('sha512', secret, canonical), supplied))
}

function requestFetcher(options: PaymentProviderOptions): typeof fetch {
  return options.fetcher ?? fetch
}

async function postJson(
  fetcher: typeof fetch,
  url: string,
  headers: Record<string, string>,
  payload: unknown,
  errorPrefix: string,
): Promise<Record<string, unknown>> {
  let response: Response
  try {
    response = await fetcher(url, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    throw new Error(`${errorPrefix}_REQUEST_FAILED`)
  }
  if (!response.ok) throw new Error(`${errorPrefix}_ERROR:${response.status}`)
  try {
    return asObject(await response.json())
  } catch {
    throw new Error(`${errorPrefix}_RESPONSE_INVALID`)
  }
}

function adapter(
  provider: PaymentProviderName,
  createPaymentLink: PaymentProviderAdapter['createPaymentLink'],
  verify: (rawBody: string, signature: string | null, payload: unknown) => boolean,
): PaymentProviderAdapter {
  return {
    createPaymentLink,
    verifyWebhook(rawBody, headers) {
      let payload: unknown
      try {
        payload = JSON.parse(rawBody) as unknown
      } catch {
        return false
      }
      return verify(rawBody, paymentSignature(provider, headers), payload)
    },
    normalizeWebhook: (payload) => normalizeEvent(provider, payload),
  }
}

function paymentSignature(provider: PaymentProviderName, headers: PaymentWebhookHeaders): string | null {
  const names: Record<PaymentProviderName, string[]> = {
    moyasar: ['x-moyasar-signature'],
    tap: ['hashstring', 'x-tap-signature'],
    stripe: ['stripe-signature'],
    paymob: ['x-paymob-signature', 'x-paymob-hmac', 'hmac'],
  }
  for (const name of names[provider]) {
    const value = headers instanceof Headers
      ? headers.get(name)
      : Object.entries(headers).find(([header]) => header.toLowerCase() === name)?.[1]
    if (value) return value
  }
  return null
}

export function createMoyasarAdapter(options: PaymentProviderOptions = {}): PaymentProviderAdapter {
  const apiKey = options.apiKey ?? process.env.MOYASAR_API_KEY
  const webhookSecret = options.webhookSecret ?? process.env.MOYASAR_WEBHOOK_SECRET
  const fetcher = requestFetcher(options)
  const crypto = options.crypto ?? nodeCrypto
  return adapter('moyasar', async (input) => {
    validPaymentInput(input)
    if (!apiKey) return dryRun('moyasar', input)
    const result = await postJson(fetcher, 'https://api.moyasar.com/v1/payment-links', {
      authorization: `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}`,
    }, {
      amount: input.amountMinor,
      currency: input.currency,
      description: input.description,
      callback_url: input.successUrl,
      customer_email: input.customerEmail,
      metadata: input.metadata ?? {},
    }, 'MOYASAR_PAYMENT')
    const paymentId = stringAt(result.id)
    if (!paymentId) throw new Error('MOYASAR_PAYMENT_ID_MISSING')
    return {
      provider: 'moyasar',
      paymentId,
      url: normalizedUrl('moyasar', result.url ?? result.payment_url),
      mode: 'live',
      payload: {
        id: paymentId,
        amountMinor: input.amountMinor,
        currency: input.currency,
        metadata: input.metadata ?? {},
      },
    }
  }, (rawBody, signature) =>
    verifyMoyasarWebhookSignature(rawBody, signature, webhookSecret, crypto))
}

export function createTapAdapter(options: PaymentProviderOptions = {}): PaymentProviderAdapter {
  const secretKey = options.secretKey ?? options.apiKey ?? process.env.TAP_SECRET_KEY
  const webhookSecret = options.webhookSecret ?? process.env.TAP_WEBHOOK_SECRET
    ?? secretKey
  const fetcher = requestFetcher(options)
  const crypto = options.crypto ?? nodeCrypto
  return adapter('tap', async (input) => {
    validPaymentInput(input)
    if (!secretKey) return dryRun('tap', input)
    const result = await postJson(fetcher, 'https://api.tap.company/v2/charges', {
      authorization: `Bearer ${secretKey}`,
    }, {
      amount: input.amountMinor,
      currency: input.currency,
      description: input.description,
      customer: input.customerEmail ? { email: input.customerEmail } : undefined,
      redirect: input.successUrl ? { url: input.successUrl } : undefined,
      metadata: input.metadata ?? {},
    }, 'TAP_PAYMENT')
    const paymentId = stringAt(result.id)
    if (!paymentId) throw new Error('TAP_PAYMENT_ID_MISSING')
    return {
      provider: 'tap',
      paymentId,
      url: normalizedUrl('tap', objectAt(result.transaction)?.url ?? result.url),
      mode: 'live',
      payload: {
        id: paymentId,
        amountMinor: input.amountMinor,
        currency: input.currency,
        metadata: input.metadata ?? {},
      },
    }
  }, (_rawBody, signature, payload) =>
    verifyTapWebhookSignature(payload, signature, webhookSecret, crypto))
}

export function createStripeAdapter(options: PaymentProviderOptions = {}): PaymentProviderAdapter {
  const secretKey = options.secretKey ?? options.apiKey ?? process.env.STRIPE_SECRET_KEY
  const webhookSecret = options.webhookSecret ?? process.env.STRIPE_WEBHOOK_SECRET
  const fetcher = requestFetcher(options)
  const crypto = options.crypto ?? nodeCrypto
  return adapter('stripe', async (input) => {
    validPaymentInput(input)
    if (!secretKey) return dryRun('stripe', input)
    if (Object.hasOwn(input, 'priceId')) throw new Error('STRIPE_PRICE_ID_UNSUPPORTED')
    if (!input.successUrl) throw new Error('STRIPE_SUCCESS_URL_REQUIRED')
    const form = new URLSearchParams()
    form.set('mode', 'payment')
    form.set('line_items[0][price_data][currency]', input.currency.toLowerCase())
    form.set('line_items[0][price_data][unit_amount]', String(input.amountMinor))
    form.set('line_items[0][price_data][product_data][name]', input.description)
    form.set('line_items[0][quantity]', String(input.quantity ?? 1))
    form.set('success_url', input.successUrl)
    if (input.customerEmail) form.set('customer_email', input.customerEmail)
    for (const [key, value] of Object.entries(input.metadata ?? {})) {
      form.set(`metadata[${key}]`, value)
      form.set(`payment_intent_data[metadata][${key}]`, value)
    }
    let response: Response
    try {
      response = await fetcher('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${secretKey}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      throw new Error('STRIPE_PAYMENT_REQUEST_FAILED')
    }
    if (!response.ok) throw new Error(`STRIPE_PAYMENT_ERROR:${response.status}`)
    let result: Record<string, unknown>
    try {
      result = asObject(await response.json())
    } catch {
      throw new Error('STRIPE_PAYMENT_RESPONSE_INVALID')
    }
    const paymentId = stringAt(result.id)
    if (!paymentId) throw new Error('STRIPE_PAYMENT_ID_MISSING')
    return {
      provider: 'stripe',
      paymentId,
      url: normalizedUrl('stripe', result.url),
      mode: 'live',
      payload: {
        id: paymentId,
        amountMinor: input.amountMinor,
        currency: input.currency,
        description: input.description,
        quantity: input.quantity ?? 1,
        metadata: input.metadata ?? {},
      },
    }
  }, (rawBody, signature) =>
    verifyStripeWebhookSignature(
      rawBody,
      signature,
      webhookSecret,
      crypto,
      options.nowSeconds?.() ?? Math.floor(Date.now() / 1_000),
    ))
}

export function createPaymobAdapter(options: PaymentProviderOptions = {}): PaymentProviderAdapter {
  const apiKey = options.apiKey ?? process.env.PAYMOB_API_KEY
  const integrationId = options.integrationId ?? process.env.PAYMOB_INTEGRATION_ID
  const webhookSecret = options.webhookSecret ?? process.env.PAYMOB_HMAC_SECRET
  const fetcher = requestFetcher(options)
  const crypto = options.crypto ?? nodeCrypto
  return adapter('paymob', async (input) => {
    validPaymentInput(input)
    if (!apiKey || !integrationId) return dryRun('paymob', input)
    if (!/^\d+$/.test(integrationId)) throw new Error('PAYMOB_INTEGRATION_ID_INVALID')
    const result = await postJson(fetcher, 'https://accept.paymob.com/api/acceptance/payment_links', {
      authorization: `Bearer ${apiKey}`,
    }, {
      amount_cents: input.amountMinor,
      currency: input.currency,
      description: input.description,
      integration: Number(integrationId),
      billing_data: input.customerEmail ? { email: input.customerEmail } : undefined,
      notification_url: input.successUrl,
      extras: input.metadata ?? {},
    }, 'PAYMOB_PAYMENT')
    const paymentId = stringAt(result.id, result.order_id)
    if (!paymentId) throw new Error('PAYMOB_PAYMENT_ID_MISSING')
    return {
      provider: 'paymob',
      paymentId,
      url: normalizedUrl('paymob', result.url ?? result.payment_url),
      mode: 'live',
      payload: {
        id: paymentId,
        amountMinor: input.amountMinor,
        currency: input.currency,
        metadata: input.metadata ?? {},
      },
    }
  }, (_rawBody, signature, payload) =>
    verifyPaymobWebhookSignature(payload, signature, webhookSecret, crypto))
}

export function getPaymentProvider(provider: PaymentProviderName): PaymentProviderAdapter {
  if (provider === 'moyasar') return createMoyasarAdapter()
  if (provider === 'tap') return createTapAdapter()
  if (provider === 'stripe') return createStripeAdapter()
  return createPaymobAdapter()
}

export function createPaymentProvider(
  provider: PaymentProviderName,
  options: PaymentProviderOptions = {},
): PaymentProviderAdapter {
  if (provider === 'moyasar') return createMoyasarAdapter(options)
  if (provider === 'tap') return createTapAdapter(options)
  if (provider === 'stripe') return createStripeAdapter(options)
  if (provider === 'paymob') return createPaymobAdapter(options)
  throw new Error('UNSUPPORTED_PAYMENT_PROVIDER')
}
