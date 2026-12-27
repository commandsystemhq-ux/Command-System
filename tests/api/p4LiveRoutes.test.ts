import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createApiApp, FixedWindowRateLimiter, type ApiReadiness, type ApiServices } from '../../src/server/api/app'
import {
  autoFixWatchdogIncident,
  createCommerceDocument,
  testCustomIntegration,
  type P4RpcClient,
} from '../../src/server/api/p4Handlers'
import {
  createTriggerWebhookHandler,
  type TriggerConnection,
  type TriggerWebhookDeps,
} from '../../src/server/api/triggerWebhooks'
import { scheduleBroadcastCampaign, type BroadcastScheduleDeps } from '../../src/server/commerce/broadcastScheduler'
import { runBroadcastBatch, type BroadcastRunnerDeps } from '../../src/server/commerce/broadcastRunner'
import type { AudienceContact } from '../../src/lib/commerce/smartBroadcasts'

const orgId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const connectionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const incidentId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const campaignId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const webhookKey = 'hook-key-0123456789abcdef'
const secret = 'trigger-secret-value'

const readiness: ApiReadiness = {
  supabase: true, ai: true, stt: true, e2b: true, trigger: true, whatsapp: true,
  creem: true, polar: false, whop: false,
}

let role: 'owner' | 'manager' | 'agent' | 'viewer' = 'owner'

function baseServices(overrides: Partial<ApiServices>): ApiServices {
  const unused = () => { throw new Error('unexpected service call') }
  return {
    readiness: () => readiness,
    verifyAccessToken: async (token) => token === 'valid-token'
      ? { userId: 'user-1', email: 'owner@example.test' }
      : null,
    getMembership: async (_userId, organizationId) => organizationId === orgId ? { role } : null,
    verifyWhatsAppSignature: () => false,
    verifyWhatsAppChallenge: () => null,
    dispatchWhatsAppEvent: unused,
    verifyBillingSignature: () => false,
    processBillingWebhook: unused,
    handleCommercePaymentWebhook: unused,
    resolveCustomWebhook: async () => null,
    dispatchCustomWebhook: unused,
    sendInboxMessage: unused,
    sendExecutiveBriefTest: unused,
    handleTriggerWebhook: unused,
    verifyTriggerChallenge: () => null,
    autoFixWatchdogIncident: unused,
    testCustomIntegration: unused,
    createCommerceDocument: unused,
    scheduleBroadcast: unused,
    createCommercePaymentLink: unused,
    createCheckout: unused,
    runSandbox: unused,
    persistKnowledgeSource: unused,
    fetchOnboardingPage: unused,
    ...overrides,
  } as ApiServices
}

function appWith(overrides: Partial<ApiServices>) {
  return createApiApp(baseServices(overrides), new FixedWindowRateLimiter(1000))
}

const authHeaders = { authorization: 'Bearer valid-token', 'content-type': 'application/json' }
const hex = (body: string, key = secret) => createHmac('sha256', key).update(body).digest('hex')
const base64 = (body: string, key = secret) => createHmac('sha256', key).update(body).digest('base64')

beforeEach(() => { role = 'owner' })

describe('trigger webhook routes', () => {
  let connection: TriggerConnection
  let dispatched: Array<{ eventId: string; eventType: string; payload: Record<string, unknown> }>
  let incidents: Array<{ eventKey: string; incidentType: string; patchKind: string; diagnosisAr: string }>
  let snapshots: Array<Record<string, string>>
  let deps: TriggerWebhookDeps

  beforeEach(() => {
    connection = {
      id: connectionId, organizationId: orgId, status: 'active', secret,
      lastSchemaSnapshot: {}, config: {},
    }
    dispatched = []
    incidents = []
    snapshots = []
    deps = {
      findConnection: async (_provider, key) => key === webhookKey ? connection : null,
      recordSnapshot: async (_org, _id, snapshot) => {
        snapshots.push(snapshot)
        connection = { ...connection, lastSchemaSnapshot: snapshot }
      },
      logIncident: async ({ eventKey, incident }) => {
        incidents.push({
          eventKey, incidentType: incident.incidentType,
          patchKind: incident.proposedPatch.kind, diagnosisAr: incident.diagnosisAr,
        })
      },
      dispatch: async (event) => { dispatched.push(event) },
    }
  })

  const postWebhook = (provider: string, body: string, headers: Record<string, string>, key: string | null = webhookKey) =>
    appWith({ handleTriggerWebhook: createTriggerWebhookHandler(deps) })
      .request(`/api/webhooks/triggers/${provider}${key ? `?key=${key}` : ''}`, {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body,
      })

  const post = postWebhook
  const instagramComment = (text: string, id = 'c-1') => JSON.stringify({
    object: 'instagram',
    entry: [{ id: 'ig-1', time: 1_766_862_000, changes: [{
      field: 'comments',
      value: { id, text, from: { id: 'u-9', username: 'sara' }, media: { id: 'm-1' } },
    }] }],
  })

  it('accepts a signed Instagram comment containing «مهتم» and dispatches a normalized event', async () => {
    const body = instagramComment('اكتب مهتم')
    const response = await post('instagram', body, { 'x-hub-signature-256': `sha256=${hex(body)}` })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ accepted: 1, drift: false })
    expect(dispatched).toHaveLength(1)
    expect(dispatched[0]).toMatchObject({
      eventId: 'instagram:c-1', eventType: 'instagram.comment',
      payload: { kind: 'comment', keywordMatches: ['مهتم'], customer: { id: 'u-9' } },
    })
    expect(snapshots).toHaveLength(1)
  })

  it('ignores Instagram comments without a trigger keyword', async () => {
    const body = instagramComment('منتج جميل')
    const response = await post('instagram', body, { 'x-hub-signature-256': `sha256=${hex(body)}` })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ accepted: 0 })
    expect(dispatched).toHaveLength(0)
  })

  it('fails closed: bad, missing, wrong-secret, no-secret, and unknown-key requests are rejected without dispatch', async () => {
    const body = instagramComment('مهتم')
    expect((await post('instagram', body, {})).status).toBe(401)
    expect((await post('instagram', body, { 'x-hub-signature-256': `sha256=${hex(body, 'other')}` })).status).toBe(401)
    expect((await post('instagram', body, { 'x-hub-signature-256': 'sha256=zz' })).status).toBe(401)
    expect((await post('instagram', `${body} `, { 'x-hub-signature-256': `sha256=${hex(body)}` })).status).toBe(401)
    expect((await post('instagram', body, { 'x-hub-signature-256': `sha256=${hex(body)}` }, null)).status).toBe(401)
    expect((await post('instagram', body, { 'x-hub-signature-256': `sha256=${hex(body)}` }, 'unknown-key-0000000')).status).toBe(401)
    connection = { ...connection, secret: null }
    expect((await post('instagram', body, { 'x-hub-signature-256': `sha256=${hex(body)}` })).status).toBe(401)
    expect((await post('unknown_provider', body, {})).status).toBe(404)
    expect(dispatched).toHaveLength(0)
    expect(snapshots).toHaveLength(0)
  })

  it('rejects paused integrations after verifying the signature', async () => {
    connection = { ...connection, status: 'paused' }
    const body = instagramComment('مهتم')
    const response = await post('instagram', body, { 'x-hub-signature-256': `sha256=${hex(body)}` })
    expect(response.status).toBe(409)
    expect(dispatched).toHaveLength(0)
  })

  it('parses TikTok, Snapchat, Meta, Salla, Zid, and Shopify webhooks with their own signature headers', async () => {
    // Each provider has its own connection (and schema snapshot) in production.
    const post = (provider: string, body: string, headers: Record<string, string>) => {
      connection = { ...connection, lastSchemaSnapshot: {} }
      return postWebhook(provider, body, headers)
    }
    const tiktok = JSON.stringify({ event: 'lead.created', data: { lead_id: 't-1', fields: [{ name: 'name', value: 'Mona' }] } })
    expect((await post('tiktok_leads', tiktok, { 'x-tiktok-signature': hex(tiktok) })).status).toBe(200)
    const snap = JSON.stringify({ lead_id: 's-1', answers: [{ name: 'email', value: 'a@example.test' }] })
    expect((await post('snap_leads', snap, { 'x-snap-signature': hex(snap) })).status).toBe(200)
    const meta = JSON.stringify({ entry: [{ id: 'p', time: 1_766_862_000, changes: [{
      field: 'leadgen', value: { leadgen_id: 'm-1', field_data: [{ name: 'full_name', values: ['Ali'] }] },
    }] }] })
    expect((await post('meta_leads', meta, { 'x-hub-signature-256': `sha256=${hex(meta)}` })).status).toBe(200)
    const salla = JSON.stringify({ event: 'order.created', data: { id: 7, amounts: { total: { amount: 10, currency: 'SAR' } } } })
    expect((await post('salla', salla, { 'x-salla-signature': hex(salla) })).status).toBe(200)
    const zid = JSON.stringify({ event: 'order.create', data: { id: 'z-1', order_total: '5.00', currency_code: 'SAR' } })
    expect((await post('zid', zid, { 'x-zid-signature': hex(zid) })).status).toBe(200)
    const shopify = JSON.stringify({ id: 99, total_price: '12.00', currency: 'USD' })
    expect((await post('shopify', shopify, {
      'x-shopify-hmac-sha256': base64(shopify), 'x-shopify-topic': 'orders/create',
    })).status).toBe(200)
    expect(dispatched.map((event) => event.eventType)).toEqual([
      'tiktok_leads.lead_form', 'snap_leads.lead_form', 'meta_leads.lead_form',
      'salla.order_created', 'zid.order_created', 'shopify.order_created',
    ])
    // Shopify uses base64: a hex signature in its header must not be accepted.
    expect((await post('shopify', shopify, {
      'x-shopify-hmac-sha256': hex(shopify), 'x-shopify-topic': 'orders/create',
    })).status).toBe(401)
  })

  it('creates a Watchdog incident (and dispatches nothing) when the payload schema drifts', async () => {
    const first = JSON.stringify({ event: 'order.created', data: { id: 1, total: 10, currency: 'SAR' } })
    expect((await post('salla', first, { 'x-salla-signature': hex(first) })).status).toBe(200)
    expect(dispatched).toHaveLength(1)

    const drifted = JSON.stringify({ event: 'order.created', data: { id: 2, total_amount: 10, currency: 'SAR' } })
    const response = await post('salla', drifted, { 'x-salla-signature': hex(drifted) })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ accepted: 0, drift: true, incidentLogged: true })
    expect(dispatched).toHaveLength(1)
    expect(incidents).toHaveLength(1)
    expect(incidents[0]).toMatchObject({ incidentType: 'schema_drift', patchKind: 'field_remap' })
    expect(incidents[0]!.diagnosisAr).toContain('«data.total» أصبح «data.total_amount»')

    // Same drift again => same event key (idempotent incident), still no dispatch.
    await post('salla', drifted, { 'x-salla-signature': hex(drifted) })
    expect(new Set(incidents.map((incident) => incident.eventKey)).size).toBe(1)
    expect(dispatched).toHaveLength(1)
  })

  it('answers the Meta hub challenge only through the service verifier', async () => {
    const app = appWith({
      verifyTriggerChallenge: (provider, url) =>
        provider === 'instagram' && url.searchParams.get('hub.verify_token') === 'ok'
          ? url.searchParams.get('hub.challenge') : null,
    })
    expect(await (await app.request(
      '/api/webhooks/triggers/instagram?hub.mode=subscribe&hub.verify_token=ok&hub.challenge=42',
    )).text()).toBe('42')
    expect((await app.request(
      '/api/webhooks/triggers/instagram?hub.mode=subscribe&hub.verify_token=bad&hub.challenge=42',
    )).status).toBe(403)
    expect((await app.request('/api/webhooks/triggers/nope')).status).toBe(404)
  })
})

describe('watchdog auto-fix route', () => {
  const request = (token: string | null = 'valid-token') =>
    appWith({
      autoFixWatchdogIncident: async (input) => autoFixWatchdogIncident({
        async rpc(name, args) {
          expect(name).toBe('apply_watchdog_incident_patch')
          expect(args).toEqual({ p_org_id: orgId, p_incident_id: incidentId })
          return { data: 'field_remap', error: null }
        },
      }, input),
    }).request(`/api/watchdog/incidents/${incidentId}/auto-fix`, {
      method: 'POST',
      headers: token ? { ...authHeaders, authorization: `Bearer ${token}` } : { 'content-type': 'application/json' },
      body: JSON.stringify({ organizationId: orgId }),
    })

  it('requires authentication and manager-or-owner role', async () => {
    expect((await request(null)).status).toBe(401)
    expect((await request('bad-token')).status).toBe(401)
    role = 'viewer'
    expect((await request()).status).toBe(403)
    role = 'agent'
    expect((await request()).status).toBe(403)
    role = 'manager'
    const response = await request()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ incidentId, status: 'auto_fixed', patchKind: 'field_remap' })
  })

  it('maps database errors to safe codes and rejects malformed ids', async () => {
    const failing = (message: string): P4RpcClient => ({ rpc: async () => ({ data: null, error: { message } }) })
    await expect(autoFixWatchdogIncident(failing('OPEN_DRIFT_INCIDENT_NOT_FOUND'), { organizationId: orgId, incidentId }))
      .rejects.toMatchObject({ status: 409, code: 'INCIDENT_NOT_OPEN' })
    await expect(autoFixWatchdogIncident(failing('FORBIDDEN'), { organizationId: orgId, incidentId }))
      .rejects.toMatchObject({ status: 403 })
    await expect(autoFixWatchdogIncident(failing('boom'), { organizationId: orgId, incidentId }))
      .rejects.toMatchObject({ status: 503, code: 'WATCHDOG_PATCH_FAILED' })
    const response = await appWith({}).request('/api/watchdog/incidents/not-a-uuid/auto-fix', {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ organizationId: orgId }),
    })
    expect(response.status).toBe(400)
  })
})

describe('custom REST / GraphQL test route (SSRF-safe, server only)', () => {
  const connections: Record<string, { provider: string; config: Record<string, unknown>; secret: string | null }> = {
    [connectionId]: { provider: 'custom_rest', config: { baseUrl: 'https://api.example.test/v1/' }, secret: 'super-secret-token' },
  }
  beforeEach(() => {
    connections[connectionId] = {
      provider: 'custom_rest', config: { baseUrl: 'https://api.example.test/v1/' }, secret: 'super-secret-token',
    }
  })
  const services = (overrides: Partial<Parameters<typeof testCustomIntegration>[0]> = {}) => appWith({
    testCustomIntegration: (input) => testCustomIntegration({
      loadConnection: async (_org, id) => connections[id] ?? null,
      ...overrides,
    }, input),
  })
  const call = (app: ReturnType<typeof services>, body: Record<string, unknown>) =>
    app.request('/api/integrations/custom/test', {
      method: 'POST', headers: authHeaders,
      body: JSON.stringify({ organizationId: orgId, connectionId, kind: 'rest', ...body }),
    })

  it.each([
    'http://localhost/api',
    'http://127.0.0.1/api',
    'http://10.0.0.5/api',
    'http://172.16.0.1/api',
    'http://192.168.1.10/api',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/api',
    'file:///etc/passwd',
  ])('rejects %s before any outbound request', async (baseUrl) => {
    connections[connectionId] = { provider: 'custom_rest', config: { baseUrl }, secret: 'super-secret-token' }
    const response = await call(services(), {})
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'CUSTOM_API_TARGET_BLOCKED' })
  })

  it('also blocks GraphQL targets and absolute-URL path overrides', async () => {
    connections[connectionId] = { provider: 'custom_graphql', config: { baseUrl: 'http://127.0.0.1/graphql' }, secret: null }
    expect((await call(services(), { kind: 'graphql', query: '{ me { id } }' })).status).toBe(400)
    connections[connectionId] = { provider: 'custom_rest', config: { baseUrl: 'https://api.example.test/v1/' }, secret: null }
    const response = await call(services(), { path: 'http://127.0.0.1/admin' })
    expect(response.status).toBe(400)
  })

  it('runs through the injected client, truncates large bodies, and never returns the stored secret', async () => {
    const seen: Array<{ endpoint: string; secret?: string }> = []
    const app = services({
      createClient: (options) => {
        seen.push({ endpoint: options.endpoint, ...(options.secret ? { secret: options.secret } : {}) })
        return {
          request: async () => ({ status: 200, headers: {}, body: `echo super-secret-token ${'x'.repeat(5_000)}` }),
          graphql: async () => ({ status: 200, headers: {}, body: '{"data":{}}' }),
        }
      },
    })
    const response = await call(app, { method: 'POST', body: { a: 1 } })
    expect(response.status).toBe(200)
    const result = await response.json() as { bodyPreview: string; truncated: boolean; ok: boolean }
    expect(result.ok).toBe(true)
    expect(result.truncated).toBe(true)
    expect(result.bodyPreview).not.toContain('super-secret-token')
    expect(result.bodyPreview).toContain('[REDACTED]')
    expect(seen[0]).toEqual({ endpoint: 'https://api.example.test/v1/', secret: 'super-secret-token' })
  })

  it('requires auth, manager role, a matching integration kind, and the connection to exist', async () => {
    const app = services()
    expect((await app.request('/api/integrations/custom/test', {
      method: 'POST', body: JSON.stringify({ organizationId: orgId, connectionId, kind: 'rest' }),
    })).status).toBe(401)
    role = 'agent'
    expect((await call(app, {})).status).toBe(403)
    role = 'manager'
    expect((await call(app, { kind: 'graphql', query: '{ a }' })).status).toBe(409)
    expect((await call(app, { connectionId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' })).status).toBe(404)
    expect((await call(app, { method: 'DELETE' })).status).toBe(400)
  })
})

describe('commerce document route', () => {
  function makeClient() {
    const calls: Array<Record<string, unknown>> = []
    const client: P4RpcClient = {
      async rpc(name, args) {
        expect(name).toBe('create_commerce_document')
        calls.push(args)
        return { data: 'doc-uuid-1', error: null }
      },
    }
    return { client, calls }
  }
  const app = (client: P4RpcClient) => appWith({
    createCommerceDocument: ({ request }) => createCommerceDocument({
      client,
      loadBranding: async () => ({ organizationName: 'متجر القمة', branchName: 'فرع الكويت', taxNumber: 'KW-123' }),
    }, request),
  })
  const body = {
    organizationId: orgId, docType: 'invoice', currency: 'KWD', taxRateBps: 500, taxInclusive: false,
    lineItems: [{ name: 'خدمة', quantity: 1, unitPriceMinor: 12_345 }],
    idempotencyKey: 'idem-key-0001',
  }
  const post = (target: ReturnType<typeof app>, payload: unknown) => target.request('/api/commerce/documents', {
    method: 'POST', headers: authHeaders, body: JSON.stringify(payload),
  })

  it('computes BigInt minor-unit totals, persists them via RPC, and returns a branded RTL invoice', async () => {
    const { client, calls } = makeClient()
    const response = await post(app(client), body)
    expect(response.status).toBe(200)
    const result = await response.json() as {
      documentId: string; docNumber: string; invoiceHtml: string
      totals: { subtotalMinor: number; taxMinor: number; totalMinor: number; netMinor: number }
    }
    expect(result.totals).toEqual({ subtotalMinor: 12_345, taxMinor: 617, totalMinor: 12_962, netMinor: 12_345 })
    expect(result.documentId).toBe('doc-uuid-1')
    expect(result.docNumber).toMatch(/^INV-\d{4}-[0-9A-F]{8}$/)
    expect(result.invoiceHtml).toContain('dir="rtl"')
    expect(result.invoiceHtml).toContain('متجر القمة')
    expect(result.invoiceHtml).toContain('KW-123')
    expect(calls[0]).toMatchObject({
      p_org_id: orgId, p_doc_type: 'invoice', p_currency: 'KWD', p_subtotal_minor: 12_345,
      p_tax_minor: 617, p_total_minor: 12_962, p_tax_rate_bps: 500, p_tax_inclusive: false,
      p_status: 'draft', p_id: null, p_idempotency_key: 'idem-key-0001',
    })
    // The same idempotency key yields the same document number (safe retries).
    const retry = await (await post(app(client), body)).json() as { docNumber: string }
    expect(retry.docNumber).toBe(result.docNumber)
  })

  it('supports tax-inclusive pricing, quotes, and rejects invalid amounts or viewers', async () => {
    const { client } = makeClient()
    const inclusive = await (await post(app(client), {
      ...body, docType: 'quote', currency: 'SAR', taxRateBps: 1500, taxInclusive: true,
      lineItems: [{ name: 'باقة', quantity: 1, unitPriceMinor: 11_500 }],
    })).json() as { docNumber: string; totals: { taxMinor: number; netMinor: number; totalMinor: number } }
    expect(inclusive.docNumber.startsWith('QUO-')).toBe(true)
    expect(inclusive.totals).toMatchObject({ taxMinor: 1_500, netMinor: 10_000, totalMinor: 11_500 })

    expect((await post(app(client), { ...body, currency: 'XYZ' })).status).toBe(400)
    expect((await post(app(client), { ...body, lineItems: [] })).status).toBe(400)
    expect((await post(app(client), { ...body, lineItems: [{ name: 'x', quantity: 1, unitPriceMinor: 1.5 }] })).status).toBe(400)
    role = 'viewer'
    expect((await post(app(client), body)).status).toBe(403)
    expect((await app(client).request('/api/commerce/documents', { method: 'POST', body: '{}' })).status).toBe(401)
  })

  it('maps persistence failures to safe error codes', async () => {
    const failing = (message: string): P4RpcClient => ({ rpc: async () => ({ data: null, error: { message } }) })
    expect((await post(app(failing('IDEMPOTENCY_CONFLICT')), body)).status).toBe(409)
    expect((await post(app(failing('BRANCH_NOT_FOUND')), body)).status).toBe(404)
    const response = await post(app(failing('database exploded with secrets')), body)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'COMMERCE_DOCUMENT_PERSIST_FAILED' })
  })
})

describe('broadcast schedule route and worker', () => {
  const contact = (index: number, overrides: Partial<AudienceContact> = {}): AudienceContact => ({
    recordId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    name: `عميل ${index}`, phone: `+9665000000${String(index).padStart(2, '0')}`, stage: 'qualified',
    leadTemperature: 'hot', dialect: 'saudi_najdi', branchCode: 'RUH', tags: [], optedOut: false,
    fields: {}, ...overrides,
  })

  function makeDeps(overrides: Partial<BroadcastScheduleDeps> = {}) {
    const staged: Array<{ record_id: string; status: string; scheduled_for: string | null; rendered_body: string }> = []
    const markScheduled = vi.fn(async () => {})
    const dispatch = vi.fn(async () => 'local' as const)
    const deps: BroadcastScheduleDeps = {
      loadCampaign: async () => ({
        id: campaignId, name: 'عرض', segmentFilter: { stages: ['qualified'] },
        templateBody: 'مرحبا {{name}} من {{branch}}', quietHoursStart: '22:00', quietHoursEnd: '09:00',
        timezone: 'Asia/Riyadh', maxPerMinute: 2, status: 'draft', scheduledFor: null,
      }),
      loadContacts: async () => [
        contact(1), contact(2), contact(3), contact(4, { optedOut: true }),
        contact(5, { stage: 'lost' }), contact(6, { phone: null }),
      ],
      stageRecipients: async (_org, _id, items) => { staged.push(...items); return items.length },
      markScheduled,
      dispatch,
      // 20:59 UTC = 23:59 in Riyadh, inside quiet hours.
      now: () => new Date('2026-12-27T20:59:00Z'),
      ...overrides,
    }
    return { deps, staged, markScheduled, dispatch }
  }
  const post = (deps: BroadcastScheduleDeps, id = campaignId) =>
    appWith({
      scheduleBroadcast: ({ organizationId, campaignId: target }) =>
        scheduleBroadcastCampaign(deps, { organizationId, campaignId: target }),
    }).request(`/api/broadcasts/${id}/schedule`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ organizationId: orgId }),
    })

  it('builds a quiet-hours and rate-limited queue, skips opt-outs, and dispatches the worker', async () => {
    const { deps, staged, markScheduled, dispatch } = makeDeps()
    const response = await post(deps)
    expect(response.status).toBe(200)
    const result = await response.json() as {
      scheduled: number; dispatched: string
      stats: { audience: number; eligible: number; optedOut: number; deferredQuietHours: number }
    }
    expect(result.scheduled).toBe(3)
    expect(result.dispatched).toBe('local')
    expect(result.stats).toMatchObject({ audience: 5, eligible: 3, optedOut: 1 })
    expect(result.stats.deferredQuietHours).toBeGreaterThanOrEqual(1)
    const byStatus = (status: string) => staged.filter((row) => row.status === status)
    expect(byStatus('skipped_opt_out')).toHaveLength(1)
    expect(byStatus('skipped_opt_out')[0]!.scheduled_for).toBeNull()
    expect(byStatus('deferred_quiet_hours').length + byStatus('pending').length).toBe(3)
    // Nothing is scheduled inside quiet hours: the first slot is 09:00 Riyadh (06:00 UTC) the next day.
    for (const row of [...byStatus('deferred_quiet_hours'), ...byStatus('pending')]) {
      expect(new Date(row.scheduled_for!).getTime()).toBeGreaterThanOrEqual(Date.parse('2026-12-28T06:00:00Z'))
    }
    expect(staged.find((row) => row.status !== 'skipped_opt_out')!.rendered_body).toContain('عميل')
    expect(staged.some((row) => row.record_id.endsWith('0005') || row.record_id.endsWith('0006'))).toBe(false)
    expect(markScheduled).toHaveBeenCalledOnce()
    expect(dispatch).toHaveBeenCalledWith(orgId, campaignId)
  })

  it('rejects non-draft campaigns, empty audiences, bad settings, missing campaigns, and unauthorized roles', async () => {
    const draft = makeDeps().deps
    const campaign = await draft.loadCampaign(orgId, campaignId)
    const withCampaign = (patch: Record<string, unknown>) => makeDeps({
      loadCampaign: async () => ({ ...campaign!, ...patch }),
    }).deps
    expect((await post(withCampaign({ status: 'running' }))).status).toBe(409)
    expect((await post(withCampaign({ segmentFilter: { stages: ['nonexistent'] } }))).status).toBe(409)
    expect((await post(withCampaign({ timezone: 'Mars/Base' }))).status).toBe(422)
    expect((await post(withCampaign({ maxPerMinute: 0 }))).status).toBe(422)
    expect((await post(makeDeps({ loadCampaign: async () => null }).deps)).status).toBe(404)
    expect((await post(draft, 'not-a-uuid')).status).toBe(400)
    role = 'agent'
    expect((await post(draft)).status).toBe(403)
    role = 'viewer'
    expect((await post(draft)).status).toBe(403)
  })

  describe('worker tick', () => {
    function makeRunner(now: Date, optedOut = new Set<string>()) {
      const recorded: Array<{ id: string; status: string; scheduledFor?: Date }> = []
      const sent: string[] = []
      const recipients = Array.from({ length: 5 }, (_unused, index) => ({
        id: `r-${index}`, recordId: `rec-${index}`, phone: `+96650000000${index}`, renderedBody: `رسالة ${index}`,
        scheduledFor: new Date(now.getTime() - 60_000 * (5 - index)), status: 'pending' as const,
      }))
      const deps: BroadcastRunnerDeps = {
        loadActiveCampaigns: async () => [{
          id: campaignId, organizationId: orgId, status: 'running', timezone: 'Asia/Riyadh',
          quietHoursStart: '22:00', quietHoursEnd: '09:00', maxPerMinute: 2,
        }],
        loadDueRecipients: async () => recipients,
        countSentSince: async () => 0,
        isOptedOut: async (_org, recordId) => optedOut.has(recordId),
        markRunning: async () => {},
        send: async (_campaign, phone) => { sent.push(phone); return { mode: 'mock' } },
        record: async ({ recipientId, status, scheduledFor }) => {
          recorded.push({ id: recipientId, status, ...(scheduledFor ? { scheduledFor } : {}) })
        },
      }
      return { deps, recorded, sent }
    }

    it('sends at most max_per_minute messages per tick, re-checks opt-out, and reports dry-run sends', async () => {
      const now = new Date('2026-12-27T10:00:00Z') // 13:00 Riyadh
      const { deps, recorded, sent } = makeRunner(now, new Set(['rec-0']))
      const [summary] = await runBroadcastBatch(deps, { now })
      expect(summary).toMatchObject({ sent: 1, skippedOptOut: 1, failed: 0, dryRun: 1 })
      expect(sent).toHaveLength(1)
      expect(recorded.map((row) => row.status)).toEqual(['skipped_opt_out', 'sent'])
      const second = await runBroadcastBatch({ ...deps, countSentSince: async () => 2 }, { now })
      expect(second[0]).toMatchObject({ sent: 0 })
    })

    it('defers due recipients to the end of the quiet window instead of sending', async () => {
      const now = new Date('2026-12-27T20:59:00Z') // 23:59 Riyadh
      const { deps, recorded, sent } = makeRunner(now)
      const [summary] = await runBroadcastBatch(deps, { now })
      expect(sent).toHaveLength(0)
      expect(summary).toMatchObject({ sent: 0, deferred: 2 })
      expect(recorded.every((row) => row.status === 'deferred_quiet_hours')).toBe(true)
      expect(recorded[0]!.scheduledFor!.toISOString()).toBe('2026-12-28T06:00:00.000Z')
    })

    it('records failures without stopping the batch', async () => {
      const now = new Date('2026-12-27T10:00:00Z')
      const { deps, recorded } = makeRunner(now)
      let calls = 0
      const flaky: BroadcastRunnerDeps = {
        ...deps,
        send: async () => {
          calls += 1
          if (calls === 1) throw new Error('WHATSAPP_API_ERROR:500')
          return { mode: 'live' }
        },
      }
      const [summary] = await runBroadcastBatch(flaky, { now })
      expect(summary).toMatchObject({ failed: 1, sent: 1 })
      expect(recorded.map((row) => row.status)).toEqual(['failed', 'sent'])
    })
  })
})
