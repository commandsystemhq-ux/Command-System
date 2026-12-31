import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHmac } from 'node:crypto'
import { createApiApp, FixedWindowRateLimiter, type ApiReadiness, type ApiServices } from '../../src/server/api/app'
import { verifyCreemWebhookSignature } from '../../src/server/billing/providers'
import { fetchOnboardingUrl } from '../../src/server/onboarding/urlFetcher'
import {
  verifyHubChallenge,
  verifyWhatsAppSignature,
  type ParsedWhatsAppEvent,
} from '../../src/server/whatsapp/webhookHandler'

const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const conversationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const endpointId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

const readiness: ApiReadiness = {
  supabase: true,
  ai: true,
  stt: true,
  e2b: true,
  trigger: true,
  whatsapp: true,
  creem: true,
  polar: false,
  whop: false,
}

function createServices(overrides: Partial<ApiServices> = {}): ApiServices {
  return {
    readiness: () => readiness,
    verifyAccessToken: async (token) => token === 'valid-token'
      ? { userId: 'user-1', email: 'owner@example.test' }
      : null,
    getMembership: async (userId, orgId) =>
      userId === 'user-1' && orgId === organizationId ? { role: 'owner' } : null,
    verifyWhatsAppSignature: (rawBody, signature) =>
      verifyWhatsAppSignature(rawBody, signature, process.env.WHATSAPP_APP_SECRET),
    verifyWhatsAppChallenge: (url) =>
      verifyHubChallenge(url, process.env.WHATSAPP_VERIFY_TOKEN),
    dispatchWhatsAppEvent: async () => {},
    verifyBillingSignature: (provider, body, signature) =>
      provider === 'creem' && verifyCreemWebhookSignature(body, signature, process.env.CREEM_WEBHOOK_SECRET),
    processBillingWebhook: async (_provider, rawBody) => {
      const body = JSON.parse(rawBody) as { id: string }
      return { eventId: body.id }
    },
    handleCommercePaymentWebhook: async (_provider, rawBody) => {
      const body = JSON.parse(rawBody) as { id: string }
      return { eventId: body.id, duplicate: false }
    },
    resolveCustomWebhook: async (key) => key === endpointId
      ? { organizationId, secret: 'custom-secret' }
      : null,
    dispatchCustomWebhook: async () => {},
    sendInboxMessage: async () => ({ messageId: 'wamid.sent', mode: 'live' }),
    sendExecutiveBriefTest: async () => ({ mode: 'mock', format: 'text' }),
    handleTriggerWebhook: async () => ({ accepted: 0, ignored: 0, drift: false, incidentLogged: false }),
    verifyTriggerChallenge: () => null,
    autoFixWatchdogIncident: async (input) => ({ incidentId: input.incidentId, status: 'auto_fixed', patchKind: 'field_remap' }),
    testCustomIntegration: async () => ({ status: 200, ok: true, bodyPreview: '', truncated: false }),
    createCommerceDocument: async () => ({
      documentId: 'doc-1', docNumber: 'INV-1', invoiceHtml: '',
      totals: { subtotalMinor: 0, taxMinor: 0, totalMinor: 0, netMinor: 0 },
    }),
    scheduleBroadcast: async (input) => ({
      campaignId: input.campaignId, scheduled: 0, dispatched: 'local',
      stats: { audience: 0, eligible: 0, optedOut: 0, deferredQuietHours: 0, estimatedMinutes: 0 },
    }),
    createCommercePaymentLink: async () => ({
      paymentLinkId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      checkoutUrl: 'https://pay.example.test/checkout',
      mode: 'dry-run',
    }),
    createCheckout: async () => ({ checkoutId: 'checkout-1', checkoutUrl: 'https://pay.example.test/checkout' }),
    runSandbox: async () => ({ exitCode: 0, stdout: 'ok', stderr: '', durationMs: 3 }),
    persistKnowledgeSource: async () => ({ sourceId: 'knowledge-source-1' }),
    fetchOnboardingPage: async () => ({
      url: 'https://public.example/menu',
      title: 'Menu',
      description: 'Public menu',
      openGraphTitle: 'Menu',
      openGraphDescription: 'Fresh items',
      text: 'Menu\nCoffee - 18 SAR\nWorking hours: 9 AM - 5 PM',
    }),
    airtableRpc: async () => ({}),
    ...overrides,
  }
}

function sign(rawBody: string, secret: string, prefix = 'sha256='): string {
  return `${prefix}${createHmac('sha256', secret).update(rawBody).digest('hex')}`
}

function whatsappPayload() {
  return {
    entry: [{
      changes: [{
        value: {
          metadata: { phone_number_id: 'phone-1' },
          contacts: [{ wa_id: '15551234567', profile: { name: 'Amina' } }],
          messages: [
            { id: 'wamid.text-1', from: '15551234567', type: 'text', text: { body: 'أريد معرفة السعر' } },
            { id: 'wamid.audio-1', from: '15551234567', type: 'audio', audio: { id: 'audio-1', voice: true } },
          ],
          statuses: [{
            id: 'wamid.out-1',
            recipient_id: '15551234567',
            status: 'delivered',
            timestamp: '1766862000',
          }],
        },
      }],
    }],
  }
}

describe('live Hono API webhooks and protected routes', () => {
  it('authenticates payment-link creation and blocks viewer roles', async () => {
    const createCommercePaymentLink = vi.fn().mockResolvedValue({
      paymentLinkId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      checkoutUrl: 'https://pay.example.test/checkout',
      mode: 'dry-run',
    })
    const body = {
      organizationId,
      documentId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      provider: 'stripe',
      successUrl: 'https://app.example.test/paid',
      customerEmail: 'customer@example.test',
    }
    const app = createApiApp(createServices({ createCommercePaymentLink }))
    const response = await app.request('/api/commerce/payment-links', {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ mode: 'dry-run' })
    expect(createCommercePaymentLink).toHaveBeenCalledWith(body)

    const viewerApp = createApiApp(createServices({
      getMembership: async () => ({ role: 'viewer' }),
      createCommercePaymentLink,
    }))
    const viewerResponse = await viewerApp.request('/api/commerce/payment-links', {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    expect(viewerResponse.status).toBe(403)
    expect(createCommercePaymentLink).toHaveBeenCalledOnce()
  })

  it('routes commerce payment events with provider headers and rejects unknown providers', async () => {
    const handleCommercePaymentWebhook = vi.fn().mockResolvedValue({
      eventId: 'evt-payment-1',
      duplicate: false,
    })
    const app = createApiApp(createServices({ handleCommercePaymentWebhook }))
    const response = await app.request('/api/webhooks/payments/stripe', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': 't=1,v1=signature',
      },
      body: JSON.stringify({ id: 'evt-payment-1' }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      status: 'EVENT_RECEIVED',
      eventId: 'evt-payment-1',
      duplicate: false,
    })
    expect(handleCommercePaymentWebhook).toHaveBeenCalledWith(
      'stripe',
      JSON.stringify({ id: 'evt-payment-1' }),
      { 'stripe-signature': 't=1,v1=signature' },
    )
    expect((await app.request('/api/webhooks/payments/unknown', {
      method: 'POST',
      body: '{}',
    })).status).toBe(404)
  })

  it('authenticates and restricts executive brief test delivery to organization managers', async () => {
    const sendExecutiveBriefTest = vi.fn().mockResolvedValue({ mode: 'mock', format: 'text' })
    const app = createApiApp(createServices({ sendExecutiveBriefTest }))
    const response = await app.request('/api/analytics/executive-brief/test', {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
      body: JSON.stringify({ organizationId }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ mode: 'mock', format: 'text' })
    expect(sendExecutiveBriefTest).toHaveBeenCalledWith({ organizationId })

    const viewerApp = createApiApp(createServices({
      getMembership: async () => ({ role: 'viewer' }),
      sendExecutiveBriefTest,
    }))
    const viewerResponse = await viewerApp.request('/api/analytics/executive-brief/test', {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
      body: JSON.stringify({ organizationId }),
    })
    expect(viewerResponse.status).toBe(403)
    expect(sendExecutiveBriefTest).toHaveBeenCalledOnce()
  })

  let env: Record<string, string | undefined>
  let consoleInfo: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    env = {
      WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET,
      WHATSAPP_VERIFY_TOKEN: process.env.WHATSAPP_VERIFY_TOKEN,
      CREEM_WEBHOOK_SECRET: process.env.CREEM_WEBHOOK_SECRET,
      ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
    }
    process.env.WHATSAPP_APP_SECRET = 'whatsapp-secret-value'
    process.env.WHATSAPP_VERIFY_TOKEN = 'verify-token-value'
    process.env.CREEM_WEBHOOK_SECRET = 'creem-secret-value'
    process.env.ALLOWED_ORIGINS = 'https://app.example.test'
    consoleInfo = vi.spyOn(console, 'info').mockImplementation(() => {})
  })

  afterEach(() => {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    consoleInfo.mockRestore()
  })

  it('returns readiness booleans without exposing any configured secret', async () => {
    const secrets = [
      'whatsapp-secret-value',
      'verify-token-value',
      'creem-secret-value',
      'service-role-secret',
      'ai-api-secret',
      'e2b-api-secret',
    ]
    const response = await createApiApp(createServices()).request('/api/health')
    const body = await response.text()
    expect(response.status).toBe(200)
    expect(JSON.parse(body)).toEqual({ status: 'ok', readiness })
    for (const secret of secrets) expect(body).not.toContain(secret)
  })

  it('accepts the Meta hub challenge only for the configured verification token', async () => {
    const app = createApiApp(createServices())
    const accepted = await app.request(
      '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-token-value&hub.challenge=abc123',
    )
    const rejected = await app.request(
      '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc123',
    )
    expect(accepted.status).toBe(200)
    expect(await accepted.text()).toBe('abc123')
    expect(rejected.status).toBe(403)
  })

  it('fails closed on absent or invalid Meta signatures and dispatches parsed messages/statuses', async () => {
    const dispatch = vi.fn(async (_event: ParsedWhatsAppEvent) => {})
    const app = createApiApp(createServices({ dispatchWhatsAppEvent: dispatch }))
    const rawBody = JSON.stringify(whatsappPayload())
    const absent = await app.request('/api/webhooks/whatsapp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: rawBody,
    })
    const invalid = await app.request('/api/webhooks/whatsapp', {
      method: 'POST',
      headers: { 'x-hub-signature-256': sign(rawBody, 'wrong-secret') },
      body: rawBody,
    })
    expect(absent.status).toBe(401)
    expect(invalid.status).toBe(401)

    const accepted = await app.request('/api/webhooks/whatsapp', {
      method: 'POST',
      headers: { 'x-hub-signature-256': sign(rawBody, 'whatsapp-secret-value') },
      body: rawBody,
    })
    expect(accepted.status).toBe(200)
    expect(dispatch).toHaveBeenCalledTimes(3)
    expect(dispatch.mock.calls.map(([event]) => event.type)).toEqual(['message', 'message', 'status'])
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
      externalMessageId: 'wamid.text-1',
      text: 'أريد معرفة السعر',
    })
    expect(dispatch.mock.calls[1]?.[0]).toMatchObject({
      externalMessageId: 'wamid.audio-1',
      audioMediaId: 'audio-1',
    })
  })

  it('acknowledges duplicate WhatsApp events idempotently through the message dispatcher', async () => {
    const persisted = new Set<string>()
    const dispatch = vi.fn(async (event: ParsedWhatsAppEvent) => {
      if (event.type === 'message') persisted.add(event.externalMessageId)
    })
    const app = createApiApp(createServices({ dispatchWhatsAppEvent: dispatch }))
    const rawBody = JSON.stringify(whatsappPayload())
    const request = () => app.request('/api/webhooks/whatsapp', {
      method: 'POST',
      headers: { 'x-hub-signature-256': sign(rawBody, 'whatsapp-secret-value') },
      body: rawBody,
    })
    expect((await request()).status).toBe(200)
    expect((await request()).status).toBe(200)
    expect(persisted).toEqual(new Set(['wamid.text-1', 'wamid.audio-1']))
  })

  it('rejects invalid Creem signatures and forwards valid duplicate event IDs for idempotent RPC processing', async () => {
    const processed = new Set<string>()
    const process = vi.fn(async (_provider: string, rawBody: string) => {
      const payload = JSON.parse(rawBody) as { id: string }
      processed.add(payload.id)
      return { eventId: payload.id }
    })
    const app = createApiApp(createServices({ processBillingWebhook: process }))
    const rawBody = JSON.stringify({ id: 'evt-1', type: 'subscription.active' })
    const invalid = await app.request('/api/webhooks/billing/creem', {
      method: 'POST',
      headers: { 'creem-signature': sign(rawBody, 'bad-secret') },
      body: rawBody,
    })
    expect(invalid.status).toBe(401)

    const request = () => app.request('/api/webhooks/billing/creem', {
      method: 'POST',
      headers: { 'creem-signature': sign(rawBody, 'creem-secret-value') },
      body: rawBody,
    })
    expect((await request()).status).toBe(200)
    expect((await request()).status).toBe(200)
    expect(processed).toEqual(new Set(['evt-1']))
    expect(process).toHaveBeenCalledTimes(2)
  })

  it('rejects custom endpoint keys and signatures, then dispatches a valid signed event', async () => {
    const dispatch = vi.fn(async () => {})
    const app = createApiApp(createServices({ dispatchCustomWebhook: dispatch }))
    const rawBody = JSON.stringify({ type: 'crm.contact.updated', record_id: 'record-1' })
    const badKey = await app.request('/api/webhooks/custom/not-an-endpoint', {
      method: 'POST',
      body: rawBody,
    })
    const badSignature = await app.request(`/api/webhooks/custom/${endpointId}`, {
      method: 'POST',
      headers: { 'x-command-signature': sign(rawBody, 'wrong-secret') },
      body: rawBody,
    })
    const accepted = await app.request(`/api/webhooks/custom/${endpointId}`, {
      method: 'POST',
      headers: { 'x-command-signature': sign(rawBody, 'custom-secret'), 'x-webhook-id': 'evt-custom-1' },
      body: rawBody,
    })
    expect(badKey.status).toBe(401)
    expect(badSignature.status).toBe(401)
    expect(accepted.status).toBe(200)
    expect(dispatch).toHaveBeenCalledWith({
      organizationId,
      eventId: 'evt-custom-1',
      eventType: 'crm.contact.updated',
      payload: { type: 'crm.contact.updated', record_id: 'record-1' },
    })
  })

  it('authenticates all protected routes before invoking their services', async () => {
    const services = createServices()
    const app = createApiApp(services)
    const body = JSON.stringify({ organizationId })
    const endpoints = [
      ['/api/inbox/send', JSON.stringify({ organizationId, conversationId, text: 'Hello' })],
      ['/api/billing/checkout', JSON.stringify({
        organizationId,
        provider: 'creem',
        productType: 'subscription',
        productId: 'starter',
        successUrl: 'https://app.example.test/billing',
      })],
      ['/api/sandbox/run', JSON.stringify({
        organizationId,
        source: 'console.log("ok")',
        language: 'javascript',
      })],
    ] as const
    expect(body).toContain(organizationId)
    for (const [path, payload] of endpoints) {
      const response = await app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
      })
      expect(response.status).toBe(401)
    }
    for (const [path, payload] of endpoints) {
      const response = await app.request(path, {
        method: 'POST',
        headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
        body: payload,
      })
      expect(response.status).toBe(200)
    }
  })

  it('authenticates URL ingestion and rejects SSRF targets before any fetch', async () => {
    const app = createApiApp(createServices({
      fetchOnboardingPage: (url, sourceType) => fetchOnboardingUrl(url, sourceType),
    }))
    const payload = JSON.stringify({
      organizationId,
      sourceType: 'website_url',
      url: 'http://127.0.0.1/admin',
    })
    const unauthenticated = await app.request('/api/onboarding/ingest-url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    })
    expect(unauthenticated.status).toBe(401)

    const blocked = await app.request('/api/onboarding/ingest-url', {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
      body: payload,
    })
    expect(blocked.status).toBe(400)
    expect(await blocked.json()).toEqual({ error: 'PRIVATE_URL_BLOCKED' })

    const viewerApp = createApiApp(createServices({
      getMembership: async () => ({ role: 'viewer' }),
    }))
    const forbidden = await viewerApp.request('/api/onboarding/ingest-url', {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
      body: payload,
    })
    expect(forbidden.status).toBe(403)
  })

  it('persists validated onboarding extraction through the audited-source service', async () => {
    const persist = vi.fn(async () => ({ sourceId: 'knowledge-source-2' }))
    const app = createApiApp(createServices({ persistKnowledgeSource: persist }))
    const response = await app.request('/api/onboarding/ingest-url', {
      method: 'POST',
      headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
      body: JSON.stringify({
        organizationId,
        sourceType: 'website_url',
        url: 'https://public.example/menu',
      }),
    })
    expect(response.status).toBe(200)
    const body = await response.json() as {
      sourceId: string
      items: Array<{ name: string; price: number | null }>
      facts: Record<string, string>
    }
    expect(body.sourceId).toBe('knowledge-source-2')
    expect(body.items[0]).toMatchObject({ name: 'Coffee', price: 18 })
    expect(body.facts.working_hours).toContain('9 AM')
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({
      accessToken: 'valid-token',
      organizationId,
      sourceType: 'website_url',
    }))
  })

  it('applies the rate-limit hook without binding an HTTP port', async () => {
    const app = createApiApp(createServices(), new FixedWindowRateLimiter(1, 60_000))
    expect((await app.request('/api/health')).status).toBe(200)
    expect((await app.request('/api/health')).status).toBe(429)
  })
})
