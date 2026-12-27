import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import {
  matchTriggerKeywords,
  parseInstagramComments,
  parseInstagramDirectMessages,
  parseMetaLeadAds,
  parseSallaWebhook,
  parseShopifyWebhook,
  parseSnapchatLeadAds,
  parseTikTokLeadAds,
  parseZidWebhook,
  DEFAULT_TRIGGER_KEYWORDS,
  type NormalizedTriggerEvent,
} from '../../lib/automation/triggerParsers'
import {
  buildSchemaSnapshot,
  buildWatchdogIncident,
  detectSchemaDrift,
  type SchemaSnapshot,
  type WatchdogIncident,
} from '../../lib/automation/watchdog'
import { ApiError } from './errors'

export const TRIGGER_PROVIDERS = [
  'instagram', 'tiktok_leads', 'snap_leads', 'meta_leads', 'salla', 'zid', 'shopify',
] as const
export type TriggerProviderName = typeof TRIGGER_PROVIDERS[number]

export function isTriggerProvider(value: string): value is TriggerProviderName {
  return (TRIGGER_PROVIDERS as readonly string[]).includes(value)
}

export interface TriggerConnection {
  id: string
  organizationId: string
  status: 'active' | 'paused' | 'error'
  /** Decrypted signing secret; null when the connection has no vault secret (always rejected). */
  secret: string | null
  lastSchemaSnapshot: SchemaSnapshot
  config: Record<string, unknown>
}

export interface TriggerWebhookDeps {
  findConnection(provider: TriggerProviderName, webhookKey: string): Promise<TriggerConnection | null>
  recordSnapshot(organizationId: string, connectionId: string, snapshot: SchemaSnapshot): Promise<void>
  logIncident(input: {
    organizationId: string
    connectionId: string
    eventKey: string
    incident: WatchdogIncident
  }): Promise<void>
  dispatch(input: {
    organizationId: string
    eventId: string
    eventType: string
    payload: Record<string, unknown>
  }): Promise<void>
}

export interface TriggerWebhookResult {
  accepted: number
  ignored: number
  drift: boolean
  incidentLogged: boolean
}

type HeaderBag = Record<string, string | undefined>

const SIGNATURE_HEADERS: Record<TriggerProviderName, { header: string; encoding: 'hex' | 'base64' }> = {
  instagram: { header: 'x-hub-signature-256', encoding: 'hex' },
  meta_leads: { header: 'x-hub-signature-256', encoding: 'hex' },
  shopify: { header: 'x-shopify-hmac-sha256', encoding: 'base64' },
  salla: { header: 'x-salla-signature', encoding: 'hex' },
  zid: { header: 'x-zid-signature', encoding: 'hex' },
  tiktok_leads: { header: 'x-tiktok-signature', encoding: 'hex' },
  snap_leads: { header: 'x-snap-signature', encoding: 'hex' },
}

function safeEqual(expected: Buffer, supplied: Buffer): boolean {
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

/** Fail-closed HMAC-SHA256 verification over the raw body using the connection's vault secret. */
export function verifyTriggerSignature(
  provider: TriggerProviderName,
  rawBody: string,
  headers: HeaderBag,
  secret: string | null,
): boolean {
  if (!secret) return false
  const expected = createHmac('sha256', secret).update(rawBody).digest()
  const specific = SIGNATURE_HEADERS[provider]
  const candidates: Array<{ value: string | undefined; encoding: 'hex' | 'base64' }> = [
    { value: headers[specific.header], encoding: specific.encoding },
    { value: headers['x-command-signature'], encoding: 'hex' },
  ]
  for (const { value, encoding } of candidates) {
    if (!value) continue
    const trimmed = value.trim().replace(/^sha256=/i, '')
    if (encoding === 'hex') {
      if (!/^[a-f0-9]{64}$/i.test(trimmed)) continue
      if (safeEqual(expected, Buffer.from(trimmed, 'hex'))) return true
    } else if (/^[A-Za-z0-9+/]{43}=$/.test(trimmed)) {
      if (safeEqual(expected, Buffer.from(trimmed, 'base64'))) return true
    }
  }
  return false
}

function asObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

/** Distinguishes payload families so alternating event shapes never register as drift. */
function shapeKey(provider: TriggerProviderName, payload: unknown, headers: HeaderBag): string {
  const root = asObject(payload)
  let raw = 'default'
  if (provider === 'instagram') {
    const entry = asObject(Array.isArray(root.entry) ? root.entry[0] : undefined)
    raw = Array.isArray(entry.messaging) ? 'messaging' : 'changes'
  } else if (provider === 'shopify') {
    raw = headers['x-shopify-topic'] ?? 'unknown'
  } else if (provider === 'salla' || provider === 'zid') {
    raw = typeof root.event === 'string' ? root.event
      : typeof root.event_name === 'string' ? root.event_name : 'unknown'
  }
  return raw.replace(/[^A-Za-z0-9_./-]/g, '_').slice(0, 60) || 'default'
}

function snapshotForShape(snapshot: SchemaSnapshot, shape: string): SchemaSnapshot {
  const prefix = `${shape}|`
  const result: SchemaSnapshot = {}
  for (const [path, type] of Object.entries(snapshot)) {
    if (path.startsWith(prefix)) result[path.slice(prefix.length)] = type
  }
  return result
}

function parseEvents(
  provider: TriggerProviderName,
  payload: unknown,
  headers: HeaderBag,
  config: Record<string, unknown>,
): NormalizedTriggerEvent[] {
  switch (provider) {
    case 'instagram': {
      const configured = Array.isArray(config.keywords)
        ? config.keywords.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
        : []
      const keywords = configured.length ? configured : DEFAULT_TRIGGER_KEYWORDS
      const comments = parseInstagramComments(payload, keywords)
        .filter((event) => config.requireKeyword === false || event.keywordMatches.length > 0)
      return [...comments, ...parseInstagramDirectMessages(payload)]
    }
    case 'meta_leads': return parseMetaLeadAds(payload)
    case 'tiktok_leads': return parseTikTokLeadAds(payload)
    case 'snap_leads': return parseSnapchatLeadAds(payload)
    case 'salla': return [parseSallaWebhook(payload)].filter((event) => event !== null)
    case 'zid': return [parseZidWebhook(payload)].filter((event) => event !== null)
    case 'shopify': {
      const topic = headers['x-shopify-topic']
      return topic ? [parseShopifyWebhook(payload, topic)].filter((event) => event !== null) : []
    }
  }
}

export { matchTriggerKeywords }

export function createTriggerWebhookHandler(deps: TriggerWebhookDeps) {
  return async function handleTriggerWebhook(input: {
    provider: string
    webhookKey: string | null
    rawBody: string
    headers: HeaderBag
  }): Promise<TriggerWebhookResult> {
    if (!isTriggerProvider(input.provider)) throw new ApiError(404, 'UNSUPPORTED_TRIGGER_PROVIDER')
    const provider = input.provider
    if (!input.webhookKey || input.webhookKey.length < 8 || input.webhookKey.length > 128) {
      throw new ApiError(401, 'INVALID_WEBHOOK_SIGNATURE')
    }
    const connection = await deps.findConnection(provider, input.webhookKey)
    // Unknown key, missing secret, or bad signature are indistinguishable to the caller.
    if (!connection || !verifyTriggerSignature(provider, input.rawBody, input.headers, connection.secret)) {
      throw new ApiError(401, 'INVALID_WEBHOOK_SIGNATURE')
    }
    if (connection.status === 'paused') throw new ApiError(409, 'INTEGRATION_PAUSED')

    let payload: unknown
    try {
      payload = JSON.parse(input.rawBody) as unknown
    } catch {
      throw new ApiError(400, 'INVALID_JSON')
    }
    if (payload === null || typeof payload !== 'object') throw new ApiError(400, 'INVALID_WEBHOOK_PAYLOAD')

    const shape = shapeKey(provider, payload, input.headers)
    const previous = snapshotForShape(connection.lastSchemaSnapshot, shape)
    const incoming = buildSchemaSnapshot(payload)

    if (Object.keys(previous).length > 0) {
      const drift = detectSchemaDrift(previous, payload)
      if (drift.drifted) {
        const incident = buildWatchdogIncident({ drift, payloadSample: payload })
        if (incident) {
          // Identical drift maps to one incident (event_key is unique per organization).
          const signature = [
            ...drift.missing,
            ...drift.renamed.map((item) => `${item.from}>${item.to}`),
            ...drift.typeChanged.map((item) => `${item.path}:${item.to}`),
          ].sort().join('|')
          const eventKey = `${connection.id}:${shape}:${createHash('sha256').update(signature).digest('hex').slice(0, 16)}`
          await deps.logIncident({
            organizationId: connection.organizationId,
            connectionId: connection.id,
            eventKey,
            incident,
          })
          return { accepted: 0, ignored: 0, drift: true, incidentLogged: true }
        }
      }
    } else {
      const merged: SchemaSnapshot = { ...connection.lastSchemaSnapshot }
      for (const [path, type] of Object.entries(incoming)) merged[`${shape}|${path}`] = type
      await deps.recordSnapshot(connection.organizationId, connection.id, merged)
    }

    const events = parseEvents(provider, payload, input.headers, connection.config)
    for (const event of events) {
      await deps.dispatch({
        organizationId: connection.organizationId,
        eventId: `${provider}:${event.eventId}`,
        eventType: `${provider}.${event.kind}`,
        payload: { ...event } as unknown as Record<string, unknown>,
      })
    }
    return { accepted: events.length, ignored: 0, drift: false, incidentLogged: false }
  }
}
