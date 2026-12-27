import { describe, expect, it } from 'vitest'
import {
  matchTriggerKeywords,
  parseInstagramComments,
  parseInstagramDirectMessages,
  parseMetaLeadAds,
  parsePaymentCompletedEvent,
  parseSallaWebhook,
  parseShopifyWebhook,
  parseSnapchatLeadAds,
  parseTikTokLeadAds,
  parseZidWebhook,
} from '../../src/lib/automation/triggerParsers'
import {
  buildSchemaSnapshot,
  buildWatchdogIncident,
  classifyFailure,
  computeBackoffMs,
  detectSchemaDrift,
  sanitizePayloadSample,
} from '../../src/lib/automation/watchdog'
import { createCustomApiClient } from '../../src/server/automation/customApiClient'

describe('social trigger parsers', () => {
  it('detects the Arabic keyword in an Instagram comment and keeps the commenter identity', () => {
    const events = parseInstagramComments({
      object: 'instagram',
      entry: [{
        id: 'ig-1', time: 1_766_862_000,
        changes: [
          { field: 'comments', value: { id: 'c-1', text: 'اكتب مهتم', from: { id: 'u-9', username: 'sara' }, media: { id: 'm-1' } } },
          { field: 'comments', value: { id: 'c-2', text: 'منتج جميل', from: { id: 'u-10' }, media: { id: 'm-1' } } },
          { field: 'mentions', value: { id: 'x' } },
        ],
      }],
    })
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({
      provider: 'instagram', kind: 'comment', eventId: 'c-1', text: 'اكتب مهتم',
      keywordMatches: ['مهتم'], customer: { id: 'u-9', username: 'sara' },
      occurredAt: '2025-12-27T19:00:00.000Z',
    })
    expect(events[1]!.keywordMatches).toEqual([])
  })

  it('matches Arabic keyword variants regardless of diacritics and letter forms', () => {
    expect(matchTriggerKeywords('أنا مُهتمّ جداً', ['مهتم'])).toEqual(['مهتم'])
    expect(matchTriggerKeywords('كم السِّعر؟', ['السعر'])).toEqual(['السعر'])
    expect(matchTriggerKeywords('تفاصيل', ['مهتم'])).toEqual([])
    expect(matchTriggerKeywords(null)).toEqual([])
  })

  it('parses Instagram DMs and ignores echoes of our own messages', () => {
    const events = parseInstagramDirectMessages({
      entry: [{
        id: 'ig-1',
        messaging: [
          { sender: { id: 'u-1' }, recipient: { id: 'ig-1' }, timestamp: 1_766_862_000_000, message: { mid: 'mid-1', text: 'السعر؟' } },
          { sender: { id: 'ig-1' }, recipient: { id: 'u-1' }, message: { mid: 'mid-2', text: 'رد', is_echo: true } },
        ],
      }],
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ kind: 'direct_message', eventId: 'mid-1', customer: { id: 'u-1' }, text: 'السعر؟' })
  })
})

describe('lead ad parsers', () => {
  it('normalizes Meta, TikTok, and Snapchat lead forms into the same shape', () => {
    const [meta] = parseMetaLeadAds({
      entry: [{ id: 'page-1', time: 1_766_862_000, changes: [{
        field: 'leadgen',
        value: {
          leadgen_id: 'lead-m1', form_id: 'f1', page_id: 'page-1',
          field_data: [
            { name: 'full_name', values: ['أحمد علي'] },
            { name: 'phone_number', values: ['+966500000001'] },
            { name: 'email', values: ['a@example.test'] },
          ],
        },
      }] }],
    })
    expect(meta).toMatchObject({
      provider: 'meta_leads', kind: 'lead_form', eventId: 'lead-m1',
      customer: { name: 'أحمد علي', phone: '+966500000001', email: 'a@example.test' },
      fields: { form_id: 'f1' },
    })
    const [tiktok] = parseTikTokLeadAds({
      event: 'lead.created',
      data: { lead_id: 'lead-t1', form_id: 'tf1', fields: [{ name: 'name', value: 'Mona' }, { name: 'mobile', value: '+971500000002' }] },
    })
    expect(tiktok).toMatchObject({ provider: 'tiktok_leads', eventId: 'lead-t1', customer: { name: 'Mona', phone: '+971500000002' } })
    const [snap] = parseSnapchatLeadAds({
      lead_id: 'lead-s1', form_id: 'sf1',
      answers: [{ name: 'first_name', value: 'Omar' }, { name: 'last_name', value: 'Said' }, { name: 'email', value: 'o@example.test' }],
    })
    expect(snap).toMatchObject({ provider: 'snap_leads', eventId: 'lead-s1', customer: { name: 'Omar Said', email: 'o@example.test' } })
    expect(parseMetaLeadAds({ entry: [{ changes: [{ field: 'leadgen', value: {} }] }] })).toEqual([])
  })
})

describe('commerce platform parsers', () => {
  it('parses Salla orders and abandoned carts with minor-unit totals', () => {
    const order = parseSallaWebhook({
      event: 'order.created', merchant: 7, created_at: '2026-12-27T10:00:00Z',
      data: {
        id: 1001, status: { slug: 'under_review' },
        amounts: { total: { amount: 115, currency: 'SAR' } },
        customer: { id: 5, first_name: 'Nora', last_name: 'K', mobile: '500000003', mobile_code: '+966', email: 'n@example.test' },
      },
    })
    expect(order).toMatchObject({
      provider: 'salla', kind: 'order_created', eventId: 'order.created:1001',
      customer: { name: 'Nora K', phone: '+966500000003' },
      order: { id: '1001', currency: 'SAR', totalMinor: 11_500, status: 'under_review' },
    })
    const cart = parseSallaWebhook({
      event: 'abandoned.cart',
      data: { id: 55, total: { amount: 40.5, currency: 'SAR' }, customer: { id: 6, mobile: '500000004', mobile_code: '966' }, checkout_url: 'https://shop.example.test/cart/55' },
    })
    expect(cart).toMatchObject({ kind: 'abandoned_cart', order: { totalMinor: 4_050, checkoutUrl: 'https://shop.example.test/cart/55' } })
    expect(parseSallaWebhook({ event: 'product.created', data: {} })).toBeNull()
    expect(parseSallaWebhook({})).toBeNull()
  })

  it('parses Zid order and abandoned-cart events and marks paid status updates', () => {
    expect(parseZidWebhook({
      event: 'order.create',
      data: { id: 'z-1', order_total: '230.00', currency_code: 'SAR', customer: { id: 1, name: 'Huda', mobile: '+966500000005' } },
    })).toMatchObject({ provider: 'zid', kind: 'order_created', order: { totalMinor: 23_000 }, customer: { name: 'Huda' } })
    expect(parseZidWebhook({ event: 'abandoned_cart.create', data: { id: 'c-9', cart_total: '10.5', currency_code: 'SAR' } }))
      .toMatchObject({ kind: 'abandoned_cart', order: { totalMinor: 1_050 } })
    expect(parseZidWebhook({ event: 'order.payment_status.update', data: { id: 'z-1', payment_status: 'paid' } }))
      .toMatchObject({ kind: 'payment_completed' })
  })

  it('parses Shopify topics and only treats unfinished checkouts with a recovery URL as abandoned carts', () => {
    expect(parseShopifyWebhook({
      id: 450, total_price: '99.90', currency: 'USD', financial_status: 'pending',
      customer: { id: 3, first_name: 'Lee', last_name: 'Wong', email: 'l@example.test' },
    }, 'orders/create')).toMatchObject({
      provider: 'shopify', kind: 'order_created', eventId: 'orders/create:450',
      order: { totalMinor: 9_990, currency: 'USD' }, customer: { name: 'Lee Wong' },
    })
    expect(parseShopifyWebhook({ id: 450 }, 'orders/paid')).toMatchObject({ kind: 'payment_completed' })
    expect(parseShopifyWebhook({ id: 450 }, 'orders/updated')).toMatchObject({ kind: 'order_updated' })
    expect(parseShopifyWebhook({
      id: 9, token: 't', total_price: '20.00', currency: 'USD',
      abandoned_checkout_url: 'https://shop.example.test/recover/9', completed_at: null,
    }, 'checkouts/update')).toMatchObject({ kind: 'abandoned_cart', order: { checkoutUrl: 'https://shop.example.test/recover/9' } })
    expect(parseShopifyWebhook({ id: 9, completed_at: '2026-12-27T10:00:00Z', abandoned_checkout_url: 'https://x.test' }, 'checkouts/update')).toBeNull()
    expect(parseShopifyWebhook({}, 'customers/create')).toBeNull()
  })

  it('normalizes the internal payment_completed event', () => {
    expect(parsePaymentCompletedEvent({
      externalEventId: 'evt-1', paymentLinkId: 'pl-1', documentId: 'doc-1', provider: 'stripe',
      amountMinor: 11_500, currency: 'sar', recordId: 'rec-1', paidAt: '2026-12-27T10:00:00Z',
    })).toMatchObject({
      provider: 'internal', kind: 'payment_completed', eventId: 'evt-1',
      order: { totalMinor: 11_500, currency: 'SAR', status: 'paid' },
      fields: { payment_link_id: 'pl-1', document_id: 'doc-1' },
    })
    expect(parsePaymentCompletedEvent({})).toBeNull()
  })
})

describe('self-healing watchdog', () => {
  it('classifies 429, 5xx, API-down, and timeout failures', () => {
    expect(classifyFailure({ statusCode: 429 })).toEqual({ incidentType: 'rate_limit', retryable: true })
    expect(classifyFailure({ statusCode: 500 })).toMatchObject({ incidentType: 'http_5xx' })
    expect(classifyFailure({ statusCode: 503 })).toMatchObject({ incidentType: 'api_down' })
    expect(classifyFailure({ statusCode: 504 })).toMatchObject({ incidentType: 'timeout' })
    expect(classifyFailure({ errorMessage: 'connect ECONNREFUSED 10.0.0.1:443' })).toMatchObject({ incidentType: 'api_down' })
    expect(classifyFailure({ errorMessage: 'The operation timed out' })).toMatchObject({ incidentType: 'timeout' })
    expect(classifyFailure({ latencyMs: 20_000, errorMessage: 'x', statusCode: null })).toBeTruthy()
    expect(classifyFailure({ statusCode: 200 })).toBeNull()
    expect(classifyFailure({ statusCode: 404 })).toBeNull()
  })

  it('computes capped exponential backoff with jitter and honors Retry-After', () => {
    const mid = () => 0.5
    expect(computeBackoffMs(0, { random: mid })).toBe(1_000)
    expect(computeBackoffMs(3, { random: mid })).toBe(8_000)
    expect(computeBackoffMs(20, { random: mid })).toBe(300_000)
    expect(computeBackoffMs(1, { random: () => 0 })).toBe(1_500)
    expect(computeBackoffMs(1, { random: () => 1 })).toBe(2_500)
    expect(computeBackoffMs(0, { random: mid, retryAfterMs: 30_000 })).toBe(30_000)
    expect(() => computeBackoffMs(-1)).toThrow('INVALID_BACKOFF_ATTEMPT')
  })

  it('detects renamed, missing, and type-changed webhook fields', () => {
    const previous = buildSchemaSnapshot({
      id: 'a', order: { total: 10, currency: 'SAR', customer_phone: '+1' }, tags: ['x'],
    })
    const drift = detectSchemaDrift(previous, {
      id: 'a', order: { total_amount: 10, currency: 123, customer_phone: '+1' }, tags: ['x'],
    })
    expect(drift.drifted).toBe(true)
    expect(drift.renamed).toEqual([{ from: 'order.total', to: 'order.total_amount' }])
    expect(drift.typeChanged).toEqual([{ path: 'order.currency', from: 'string', to: 'number' }])
    expect(drift.missing).toEqual([])
    expect(detectSchemaDrift(previous, {
      id: 'a', order: { total: 1, currency: 'SAR', customer_phone: '+1' }, tags: [], extra: true,
    }).drifted).toBe(false)
    expect(detectSchemaDrift(previous, { id: 'a', order: { currency: 'SAR' }, tags: ['x'] }).missing)
      .toEqual(['order.customer_phone', 'order.total'])
  })

  it('builds a plain-Arabic incident with a one-click field remap patch and no leaked PII', () => {
    const previous = buildSchemaSnapshot({ order: { total: 10, phone: '+1' } })
    const payload = { order: { total_amount: 10, phone: '+966500000000' }, api_key: 'secret-key' }
    const incident = buildWatchdogIncident({ drift: detectSchemaDrift(previous, payload), payloadSample: payload })
    expect(incident).toMatchObject({
      incidentType: 'schema_drift', status: 'open',
      proposedPatch: { kind: 'field_remap', remaps: [{ from: 'order.total', to: 'order.total_amount' }] },
    })
    expect(incident!.diagnosisAr).toContain('«order.total» أصبح «order.total_amount»')
    expect(incident!.diagnosisAr).not.toMatch(/stack|Error:|undefined/)
    expect(JSON.stringify(incident!.originalPayloadSample)).not.toContain('+966500000000')
    expect(JSON.stringify(incident!.originalPayloadSample)).not.toContain('secret-key')
  })

  it('pauses the node when fields vanish or types change, and proposes retry policies for outages', () => {
    const previous = buildSchemaSnapshot({ order: { total: 10, id: 'x' } })
    const paused = buildWatchdogIncident({ drift: detectSchemaDrift(previous, { order: { id: 'x' } }) })
    expect(paused).toMatchObject({ proposedPatch: { kind: 'pause_node', reason: 'missing_fields', details: ['order.total'] } })

    const rateLimited = buildWatchdogIncident({
      failure: { statusCode: 429, retryAfterMs: 20_000 }, attempt: 1, random: () => 0.5,
    })
    expect(rateLimited).toMatchObject({
      incidentType: 'rate_limit', status: 'retrying', retryCount: 1,
      proposedPatch: { kind: 'retry_policy', nextDelayMs: 20_000, maxAttempts: 4 },
    })
    expect(rateLimited!.diagnosisAr).toContain('20 ثانية')

    const down = buildWatchdogIncident({ failure: { statusCode: 503 }, attempt: 3 })
    expect(down).toMatchObject({ incidentType: 'api_down', proposedPatch: { kind: 'pause_node', reason: 'repeated_outage' } })
    expect(buildWatchdogIncident({ failure: { statusCode: 200 } })).toBeNull()
  })

  it('redacts credentials and bounds nested payload samples', () => {
    const sample = sanitizePayloadSample({
      authorization: 'Bearer abc', email: 'a@example.test', note: 'x'.repeat(500),
      deep: { a: { b: { c: { d: 1 } } } },
    })
    expect(sample.authorization).toBe('[REDACTED]')
    expect(sample.email).toBe('[PII]')
    expect((sample.note as string).length).toBeLessThan(250)
    expect(JSON.stringify(sample.deep)).not.toContain('"d"')
  })
})

describe('custom REST/GraphQL connector SSRF guard', () => {
  it.each([
    'http://localhost/api',
    'http://127.0.0.1/api',
    'http://10.0.0.5/api',
    'http://172.16.0.1/api',
    'http://192.168.1.1/api',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/api',
    'file:///etc/passwd',
    'ftp://example.com/file',
  ])('rejects %s before any request is made', async (url) => {
    const client = createCustomApiClient({ endpoint: url, secret: 'server-secret' })
    await expect(client.request({ method: 'GET' })).rejects.toThrow(/PRIVATE_URL_BLOCKED|UNSUPPORTED_URL_SCHEME/)
    await expect(client.graphql({ query: '{ me { id } }' })).rejects.toThrow(/PRIVATE_URL_BLOCKED|UNSUPPORTED_URL_SCHEME/)
  })
})
