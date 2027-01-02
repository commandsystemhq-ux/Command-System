import { cors } from 'hono/cors'
import { Hono } from 'hono'
import { z } from 'zod'
import {
  parseWhatsAppWebhook,
  verifyWhatsAppSignature,
  type ParsedWhatsAppEvent,
} from '../whatsapp/webhookHandler'
import { createDefaultApiServices } from './services'
import { ApiError } from './errors'
import { extractKnowledge } from '../../lib/brain/knowledgeIngestor'
import type { FetchedOnboardingPage } from '../onboarding/urlFetcher'
import { commerceDocumentSchema, customTestSchema } from './p4Handlers'
import { isTriggerProvider, type TriggerWebhookResult } from './triggerWebhooks'
import { createHash, randomUUID } from 'node:crypto'
import {
  airtableRpcArguments,
  airtableRpcRequestSchema,
  airtableSnapshotRequestSchema,
  omniOperationSchema,
  type AirtableRpcOperation,
} from '../../lib/airtable/schemas'
import { planOmniRequest } from '../ai/omni'

export { ApiError } from './errors'

export interface ApiIdentity {
  userId: string
  email: string | null
}

function routeLabel(path: string): string {
  return path
    .replace(/^\/api\/webhooks\/custom\/[^/]+$/, '/api/webhooks/custom/:endpointKey')
    .replace(/^\/api\/webhooks\/billing\/[^/]+$/, '/api/webhooks/billing/:provider')
    .replace(/^\/api\/webhooks\/payments\/[^/]+$/, '/api/webhooks/payments/:provider')
    .replace(/^\/api\/webhooks\/triggers\/[^/]+$/, '/api/webhooks/triggers/:provider')
    .replace(/^\/api\/watchdog\/incidents\/[^/]+\/auto-fix$/, '/api/watchdog/incidents/:id/auto-fix')
    .replace(/^\/api\/broadcasts\/[^/]+\/schedule$/, '/api/broadcasts/:id/schedule')
}

export interface ApiMembership {
  role: 'owner' | 'manager' | 'agent' | 'viewer'
}

export interface ApiReadiness {
  supabase: boolean
  ai: boolean
  stt: boolean
  e2b: boolean
  trigger: boolean
  whatsapp: boolean
  creem: boolean
  polar: boolean
  whop: boolean
}

export interface ApiServices {
  readiness(): ApiReadiness
  submitPublicAirtableForm?(input: { shareTokenHash: string; cells: Record<string, unknown>; honeypot?: string }): Promise<string>
  verifyAccessToken(token: string): Promise<ApiIdentity | null>
  getMembership(userId: string, organizationId: string): Promise<ApiMembership | null>
  verifyWhatsAppSignature(rawBody: string, signature: string | null): boolean
  verifyWhatsAppChallenge(url: URL): string | null
  dispatchWhatsAppEvent(event: ParsedWhatsAppEvent): Promise<void>
  verifyBillingSignature(
    provider: string,
    rawBody: string,
    signature: string | null,
    headers: { id: string | null; timestamp: string | null },
  ): boolean
  processBillingWebhook(
    provider: string,
    rawBody: string,
    signature: string | null,
    headers: { id: string | null; timestamp: string | null },
  ): Promise<{ eventId: string }>
  handleCommercePaymentWebhook(
    provider: string,
    rawBody: string,
    headers: Record<string, string>,
  ): Promise<{ eventId: string; duplicate: boolean }>
  resolveCustomWebhook(endpointKey: string): Promise<{ organizationId: string; secret: string } | null>
  dispatchCustomWebhook(input: {
    organizationId: string
    eventId: string
    eventType: string
    payload: Record<string, unknown>
  }): Promise<void>
  sendInboxMessage(input: {
    userId: string
    role: ApiMembership['role']
    organizationId: string
    conversationId: string
    text?: string
    draftRunId?: string
  }): Promise<{ messageId: string; mode: 'live' | 'mock' }>
  sendExecutiveBriefTest(input: {
    organizationId: string
  }): Promise<{ mode: 'live' | 'mock'; format: 'text' | 'voice' }>
  handleTriggerWebhook(input: {
    provider: string
    webhookKey: string | null
    rawBody: string
    headers: Record<string, string | undefined>
  }): Promise<TriggerWebhookResult>
  verifyTriggerChallenge(provider: string, url: URL): string | null
  autoFixWatchdogIncident(input: {
    accessToken: string
    organizationId: string
    incidentId: string
  }): Promise<{ incidentId: string; status: 'auto_fixed'; patchKind: string }>
  testCustomIntegration(input: z.infer<typeof customTestSchema>): Promise<{
    status: number
    ok: boolean
    bodyPreview: string
    truncated: boolean
  }>
  createCommerceDocument(input: {
    accessToken: string
    request: z.infer<typeof commerceDocumentSchema>
  }): Promise<{
    documentId: string
    docNumber: string
    totals: { subtotalMinor: number; taxMinor: number; totalMinor: number; netMinor: number }
    invoiceHtml: string
  }>
  scheduleBroadcast(input: {
    accessToken: string
    organizationId: string
    campaignId: string
  }): Promise<{
    campaignId: string
    scheduled: number
    stats: {
      audience: number
      eligible: number
      optedOut: number
      deferredQuietHours: number
      estimatedMinutes: number
    }
    dispatched: 'trigger' | 'local'
  }>
  createCommercePaymentLink(input: {
    organizationId: string
    documentId: string
    provider: 'moyasar' | 'tap' | 'stripe' | 'paymob'
    successUrl: string
    customerEmail?: string
  }): Promise<{ paymentLinkId: string; checkoutUrl: string; mode: 'live' | 'dry-run' }>
  createCheckout(input: {
    organizationId: string
    email: string | null
    provider: 'creem' | 'polar' | 'whop'
    productType: 'subscription' | 'token_topup'
    productId: string
    successUrl: string
  }): Promise<{ checkoutUrl: string; checkoutId: string }>
  runSandbox(input: {
    organizationId: string
    source: string
    language: 'javascript' | 'python'
    timeoutMs?: number
  }): Promise<{ exitCode: number; stdout: string; stderr: string; durationMs: number }>
  persistKnowledgeSource(input: {
    accessToken: string
    organizationId: string
    sourceType: 'website_url' | 'instagram_url'
    title: string
    sourceUrl: string
    extractedItems: Array<{ name: string; price: number | null; category: string | null; description: string | null }>
    facts: Record<string, string>
    summary: string
  }): Promise<{ sourceId: string }>
  fetchOnboardingPage(
    url: string,
    sourceType: 'website_url' | 'instagram_url',
  ): Promise<FetchedOnboardingPage>
  airtableRpc(input: {
    accessToken: string
    organizationId: string
    operation: AirtableRpcOperation | 'get_at_workspace_snapshot'
    args: Record<string, unknown>
  }): Promise<unknown>
  authenticatePersonalToken?(tokenHash: string): Promise<{
    tokenId: string
    organizationId: string
    baseId: string
    scopes: string[]
    createdBy: string | null
  } | null>
  getPublicApiRecords?(input: {
    tokenHash: string
    baseId: string
    tableId: string
    limit: number
    filterFieldId: string | null
    filterValue: string | null
    sortFieldId: string | null
    sortDirection: 'asc' | 'desc'
    afterValue: string | null
    afterId: string | null
  }): Promise<unknown>
  mutatePublicApiRecord?(input: {
    tokenHash: string
    baseId: string
    tableId: string
    recordId: string | null
    action: 'create' | 'patch' | 'delete'
    cells: Record<string, unknown>
  }): Promise<string>
  dispatchAirtableRecordEvent?(input: {
    organizationId: string | null
    recordId: string
    eventType: 'record_created'|'record_updated'|'record_deleted'|'form_submitted'
  }): Promise<void>
  retryAirtableWebhookDelivery?(input: {
    accessToken: string
    organizationId: string
    deliveryId: string
  }): Promise<void>
}

const READ_ONLY_AIRTABLE_OPERATIONS = new Set<AirtableRpcOperation>([
  'list_at_interfaces',
  'list_at_api_tokens',
  'list_at_webhooks',
  'list_at_webhook_deliveries',
])

interface RateLimitEntry {
  resetAt: number
  count: number
}

export class FixedWindowRateLimiter {
  private readonly entries = new Map<string, RateLimitEntry>()
  private readonly limit: number
  private readonly windowMs: number
  private readonly clock: () => number

  constructor(
    limit = 120,
    windowMs = 60_000,
    clock: () => number = Date.now,
  ) {
    this.limit = limit
    this.windowMs = windowMs
    this.clock = clock
  }

  allow(key: string): boolean {
    const now = this.clock()
    const entry = this.entries.get(key)
    if (!entry || entry.resetAt <= now) {
      this.entries.set(key, { resetAt: now + this.windowMs, count: 1 })
      if (this.entries.size > 10_000) {
        for (const [entryKey, value] of this.entries) {
          if (value.resetAt <= now) this.entries.delete(entryKey)
        }
      }
      return true
    }
    if (entry.count >= this.limit) return false
    entry.count += 1
    return true
  }
}

const metaWebhookSchema = z.object({
  entry: z.array(z.object({
    changes: z.array(z.object({
      value: z.object({
        metadata: z.object({ phone_number_id: z.string().min(1) }).passthrough().optional(),
        contacts: z.array(z.object({
          wa_id: z.string().optional(),
          profile: z.object({ name: z.string().optional() }).passthrough().optional(),
        }).passthrough()).optional(),
        messages: z.array(z.object({
          id: z.string().optional(),
          from: z.string().optional(),
          type: z.string().optional(),
          text: z.object({ body: z.string().optional() }).passthrough().optional(),
          audio: z.object({ id: z.string().optional(), voice: z.boolean().optional() }).passthrough().optional(),
        }).passthrough()).optional(),
        statuses: z.array(z.object({
          id: z.string().optional(),
          recipient_id: z.string().optional(),
          status: z.string().optional(),
          timestamp: z.string().optional(),
          errors: z.array(z.unknown()).optional(),
        }).passthrough()).optional(),
      }).passthrough(),
    }).passthrough()),
  }).passthrough()),
}).passthrough()

const inboxSendSchema = z.object({
  organizationId: z.string().uuid(),
  conversationId: z.string().uuid(),
  text: z.string().trim().min(1).max(4096).optional(),
  draftRunId: z.string().uuid().optional(),
}).refine((input) => Boolean(input.text) || Boolean(input.draftRunId), {
  message: 'Provide text or draftRunId',
})

const checkoutSchema = z.object({
  organizationId: z.string().uuid(),
  provider: z.enum(['creem', 'polar', 'whop']),
  productType: z.enum(['subscription', 'token_topup']),
  productId: z.string().min(1).max(64),
  successUrl: z.string().url().optional(),
})

const sandboxSchema = z.object({
  organizationId: z.string().uuid(),
  source: z.string().min(1).max(50_000),
  language: z.enum(['javascript', 'python']),
  timeoutMs: z.number().int().min(100).max(10_000).optional(),
})

const onboardingUrlSchema = z.object({
  organizationId: z.string().uuid(),
  sourceType: z.enum(['website_url', 'instagram_url']),
  url: z.string().trim().min(1).max(2048),
})

const executiveBriefTestSchema = z.object({
  organizationId: z.string().uuid(),
})

const publicFormSubmitSchema = z.object({
  cells: z.record(z.string(), z.unknown()),
  honeypot: z.string().max(200).optional(),
})

const commercePaymentLinkSchema = z.object({
  organizationId: z.string().uuid(),
  documentId: z.string().uuid(),
  provider: z.enum(['moyasar', 'tap', 'stripe', 'paymob']),
  successUrl: z.string().url().optional(),
  customerEmail: z.string().email().max(320).optional(),
})

const customPayloadSchema = z.record(z.string(), z.unknown())
const TRIGGER_HEADER_NAMES = [
  'x-hub-signature-256', 'x-shopify-hmac-sha256', 'x-shopify-topic', 'x-salla-signature',
  'x-zid-signature', 'x-tiktok-signature', 'x-snap-signature', 'x-command-signature',
] as const
const MAX_BODY_BYTES = 1_000_000

async function readRawBody(request: Request): Promise<string> {
  const declaredLength = Number(request.headers.get('content-length') ?? '0')
  if (declaredLength > MAX_BODY_BYTES) throw new ApiError(413, 'PAYLOAD_TOO_LARGE')
  const rawBody = await request.text()
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE')
  }
  return rawBody
}

function getBearerToken(header: string | undefined): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? '')
  return match?.[1] ?? null
}

function getRateLimitKey(request: Request): string {
  const forwardedFor = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwardedFor || request.headers.get('x-real-ip') || 'unknown'
}

export function createApiApp(
  overrides: Partial<ApiServices> = {},
  rateLimiter = new FixedWindowRateLimiter(),
  personalTokenRateLimiter = new FixedWindowRateLimiter(120, 60_000),
) {
  const services = { ...createDefaultApiServices(), ...overrides }
  const app = new Hono()
  const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)

  app.use('/api/*', cors({
    origin: (origin) => !origin || allowedOrigins.includes(origin) ? origin : null,
    allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: [
      'Authorization',
      'Content-Type',
      'X-Hub-Signature-256',
      'Creem-Signature',
      'Webhook-Id',
      'Webhook-Timestamp',
      'Webhook-Signature',
      'X-Webhook-Signature',
      'X-Command-Signature',
      'Stripe-Signature',
      'X-Moyasar-Signature',
      'X-Tap-Signature',
      'hashstring',
      'X-Paymob-Hmac',
      'X-Paymob-Signature',
      'Hashstring',
      'Hash',
      'Hmac',
    ],
    maxAge: 600,
  }))

  app.use('/api/*', async (context, next) => {
    const startedAt = Date.now()
    await next()
    console.info(JSON.stringify({
      event: 'api_request',
      method: context.req.method,
      route: routeLabel(context.req.path),
      status: context.res.status,
      durationMs: Date.now() - startedAt,
    }))
  })

  app.use('/api/*', async (context, next) => {
    const key = `${getRateLimitKey(context.req.raw)}:${context.req.method}:${routeLabel(context.req.path)}`
    if (!rateLimiter.allow(key)) {
      context.header('retry-after', '60')
      return context.json({ error: 'RATE_LIMITED' }, 429)
    }
    await next()
  })

  app.onError((error, context) => {
    if (error instanceof ApiError) return context.json({ error: error.code }, error.status)
    console.error(JSON.stringify({ event: 'api_error', route: routeLabel(context.req.path) }))
    return context.json({ error: 'INTERNAL_ERROR' }, 500)
  })

  app.get('/api/health', (context) => context.json({
    status: 'ok',
    readiness: services.readiness(),
  }))

  app.post('/api/v1/ai/omni', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const body = await parseJson(context.req.raw, z.object({
      organizationId: z.string().uuid(),
      baseId: z.string().uuid(),
      request: z.string().trim().min(1).max(8000),
      tables: z.array(z.object({
        id: z.string().uuid(),
        name: z.string().max(120),
        fields: z.array(z.object({ id: z.string().uuid(), name: z.string().max(120) }).strict()).max(100),
      }).strict()).max(500),
    }).strict())
    await requireMembership(authorized.userId, body.organizationId, services)
    try {
      return context.json(await planOmniRequest({
        organizationId: body.organizationId,
        request: body.request,
        tables: body.tables,
      }))
    } catch (error) {
      throw mapOmniError(error)
    }
  })

  app.post('/api/v1/ai/omni/apply', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const accessToken = getBearerToken(context.req.header('authorization'))
    if (!accessToken) throw new ApiError(401, 'UNAUTHENTICATED')
    const body = await parseJson(context.req.raw, z.object({
      organizationId: z.string().uuid(),
      baseId: z.string().uuid(),
      operations: z.array(omniOperationSchema).min(1).max(100),
    }).strict())
    const membership = await requireMembership(authorized.userId, body.organizationId, services)
    if (membership.role === 'viewer') throw new ApiError(403, 'FORBIDDEN')
    const batchId = randomUUID()
    const result = await services.airtableRpc({
      accessToken,
      organizationId: body.organizationId,
      operation: 'apply_at_omni_batch',
      args: {
        p_base_id: body.baseId,
        p_batch_id: batchId,
        p_operations: body.operations,
      },
    })
    return context.json({ batchId, result })
  })

  app.get('/api/v1/bases/:baseId/tables/:tableId/records', async (context) => {
    const token = getPersonalToken(context.req.header('authorization'))
    if (!token) throw new ApiError(401, 'INVALID_API_TOKEN')
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const principal = await services.authenticatePersonalToken?.(tokenHash)
    if (!principal) throw new ApiError(401, 'INVALID_API_TOKEN')
    if (!personalTokenRateLimiter.allow(tokenHash)) {
      context.header('retry-after', '60')
      return context.json({ error: 'RATE_LIMITED' }, 429)
    }
    if (!services.getPublicApiRecords) throw new ApiError(503, 'PUBLIC_API_UNAVAILABLE')
    const baseId = parseUuidPath(context.req.param('baseId'))
    const tableId = parseUuidPath(context.req.param('tableId'))
    const url = new URL(context.req.url)
    const limitValue = url.searchParams.get('limit')
    const limit = limitValue === null ? 50 : Number(limitValue)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ApiError(400, 'INVALID_API_QUERY')
    const filterFieldId = url.searchParams.get('filterFieldId')
    const sortFieldId = url.searchParams.get('sortFieldId')
    if (filterFieldId && !isUuid(filterFieldId) || sortFieldId && !isUuid(sortFieldId)) {
      throw new ApiError(400, 'INVALID_API_QUERY')
    }
    const sortDirection = url.searchParams.get('sortDirection') ?? 'asc'
    if (sortDirection !== 'asc' && sortDirection !== 'desc') throw new ApiError(400, 'INVALID_API_QUERY')
    const cursor = decodeApiCursor(url.searchParams.get('cursor'))
    const rawRows = await services.getPublicApiRecords({
      tokenHash,
      baseId,
      tableId,
      limit,
      filterFieldId,
      filterValue: url.searchParams.get('filterValue'),
      sortFieldId,
      sortDirection,
      afterValue: cursor?.value ?? null,
      afterId: cursor?.id ?? null,
    })
    if (!Array.isArray(rawRows)) throw new ApiError(503, 'PUBLIC_API_RESPONSE_INVALID')
    const rows = rawRows.filter(isObjectRecord)
    const hasMore = rows.length > limit
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    const nextCursor = hasMore && last && typeof last.sort_value === 'string' && typeof last.id === 'string'
      ? encodeApiCursor({ value: last.sort_value, id: last.id })
      : null
    return context.json({
      items: page.map(({ sort_value: _sortValue, ...record }) => record),
      nextCursor,
    })
  })

  app.post('/api/v1/bases/:baseId/tables/:tableId/records', async (context) => {
    const token = getPersonalToken(context.req.header('authorization'))
    if (!token) throw new ApiError(401, 'INVALID_API_TOKEN')
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const principal = await services.authenticatePersonalToken?.(tokenHash)
    if (!principal) throw new ApiError(401, 'INVALID_API_TOKEN')
    if (!personalTokenRateLimiter.allow(tokenHash)) {
      context.header('retry-after', '60')
      return context.json({ error: 'RATE_LIMITED' }, 429)
    }
    const baseId = parseUuidPath(context.req.param('baseId'))
    const tableId = parseUuidPath(context.req.param('tableId'))
    const body = await parseJson(context.req.raw, z.object({ cells: z.record(z.string(), z.unknown()) }).strict())
    if (!services.mutatePublicApiRecord) throw new ApiError(503, 'PUBLIC_API_UNAVAILABLE')
    const recordId = await services.mutatePublicApiRecord({
      tokenHash, baseId, tableId, recordId: null, action: 'create', cells: body.cells,
    })
    return context.json({ id: recordId }, 201)
  })

  app.patch('/api/v1/bases/:baseId/tables/:tableId/records/:recordId', async (context) => {
    const token = getPersonalToken(context.req.header('authorization'))
    if (!token) throw new ApiError(401, 'INVALID_API_TOKEN')
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const principal = await services.authenticatePersonalToken?.(tokenHash)
    if (!principal) throw new ApiError(401, 'INVALID_API_TOKEN')
    if (!personalTokenRateLimiter.allow(tokenHash)) {
      context.header('retry-after', '60')
      return context.json({ error: 'RATE_LIMITED' }, 429)
    }
    const baseId = parseUuidPath(context.req.param('baseId'))
    const tableId = parseUuidPath(context.req.param('tableId'))
    const recordId = parseUuidPath(context.req.param('recordId'))
    const body = await parseJson(context.req.raw, z.object({ cells: z.record(z.string(), z.unknown()) }).strict())
    if (!services.mutatePublicApiRecord) throw new ApiError(503, 'PUBLIC_API_UNAVAILABLE')
    await services.mutatePublicApiRecord({
      tokenHash, baseId, tableId, recordId, action: 'patch', cells: body.cells,
    })
    return context.json({ id: recordId })
  })

  app.delete('/api/v1/bases/:baseId/tables/:tableId/records/:recordId', async (context) => {
    const token = getPersonalToken(context.req.header('authorization'))
    if (!token) throw new ApiError(401, 'INVALID_API_TOKEN')
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const principal = await services.authenticatePersonalToken?.(tokenHash)
    if (!principal) throw new ApiError(401, 'INVALID_API_TOKEN')
    if (!personalTokenRateLimiter.allow(tokenHash)) {
      context.header('retry-after', '60')
      return context.json({ error: 'RATE_LIMITED' }, 429)
    }
    const baseId = parseUuidPath(context.req.param('baseId'))
    const tableId = parseUuidPath(context.req.param('tableId'))
    const recordId = parseUuidPath(context.req.param('recordId'))
    if (!services.mutatePublicApiRecord) throw new ApiError(503, 'PUBLIC_API_UNAVAILABLE')
    await services.mutatePublicApiRecord({
      tokenHash, baseId, tableId, recordId, action: 'delete', cells: {},
    })
    return context.json({ id: recordId, deleted: true })
  })

  app.post('/api/public/forms/:token/submit', async (context) => {
    const key = `public-form:${getRateLimitKey(context.req.raw)}:${context.req.param('token')}`
    if (!rateLimiter.allow(key)) throw new ApiError(429, 'RATE_LIMITED')
    const body = await parseJson(context.req.raw, publicFormSubmitSchema)
    if (body.honeypot?.trim()) throw new ApiError(400, 'SPAM_REJECTED')
    const shareTokenHash = createHash('sha256').update(context.req.param('token')).digest('hex')
    if (!services.submitPublicAirtableForm) throw new ApiError(503, 'SUPABASE_SERVER_CONFIGURATION_REQUIRED')
    const recordId = await services.submitPublicAirtableForm({
      shareTokenHash,
      cells: body.cells,
      honeypot: body.honeypot,
    })
    await services.dispatchAirtableRecordEvent?.({
      organizationId: null,
      recordId,
      eventType: 'form_submitted',
    })
    return context.json({ recordId })
  })

  app.post('/api/airtable/snapshot', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const accessToken = getBearerToken(context.req.header('authorization'))
    if (!accessToken) throw new ApiError(401, 'UNAUTHENTICATED')
    const body = await parseJson(context.req.raw, airtableSnapshotRequestSchema)
    await requireMembership(authorized.userId, body.organizationId, services)
    const snapshot = await services.airtableRpc({
      accessToken,
      organizationId: body.organizationId,
      operation: 'get_at_workspace_snapshot',
      args: {},
    })
    return context.json(snapshot)
  })

  app.post('/api/airtable/rpc', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const accessToken = getBearerToken(context.req.header('authorization'))
    if (!accessToken) throw new ApiError(401, 'UNAUTHENTICATED')
    const body = await parseJson(context.req.raw, airtableRpcRequestSchema)
    const membership = await requireMembership(authorized.userId, body.organizationId, services)
    if (membership.role === 'viewer' && !READ_ONLY_AIRTABLE_OPERATIONS.has(body.operation)) {
      throw new ApiError(403, 'FORBIDDEN')
    }
    const args = airtableRpcArguments[body.operation].safeParse(body.args)
    if (!args.success) throw new ApiError(400, 'INVALID_REQUEST')
    const result = await services.airtableRpc({
      accessToken,
      organizationId: body.organizationId,
      operation: body.operation,
      args: args.data,
    })
    const eventType = getRecordEventType(body.operation)
    if (eventType && typeof result === 'string') {
      await services.dispatchAirtableRecordEvent?.({
        organizationId: body.organizationId,
        recordId: result,
        eventType,
      })
    }
    return context.json({ result })
  })

  app.post('/api/airtable/webhook-deliveries/:deliveryId/retry', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const accessToken = getBearerToken(context.req.header('authorization'))
    if (!accessToken) throw new ApiError(401, 'UNAUTHENTICATED')
    const body = await parseJson(context.req.raw, z.object({ organizationId: z.string().uuid() }).strict())
    const membership = await requireMembership(authorized.userId, body.organizationId, services)
    if (membership.role === 'viewer') throw new ApiError(403, 'FORBIDDEN')
    if (!services.retryAirtableWebhookDelivery) throw new ApiError(503, 'WEBHOOK_RETRY_UNAVAILABLE')
    const deliveryId = parseUuidPath(context.req.param('deliveryId'))
    await services.retryAirtableWebhookDelivery({
      accessToken,
      organizationId: body.organizationId,
      deliveryId,
    })
    return context.json({ retried: true })
  })

  app.post('/api/onboarding/ingest-url', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const accessToken = getBearerToken(context.req.header('authorization'))
    if (!accessToken) throw new ApiError(401, 'UNAUTHENTICATED')
    const body = await parseJson(context.req.raw, onboardingUrlSchema)
    const membership = await requireMembership(authorized.userId, body.organizationId, services)
    if (membership.role === 'viewer') throw new ApiError(403, 'FORBIDDEN')
    try {
      const page = await services.fetchOnboardingPage(body.url, body.sourceType)
      const extracted = await extractKnowledge({
        sourceType: body.sourceType,
        content: [
          page.title,
          page.description,
          page.openGraphTitle,
          page.openGraphDescription,
          page.text,
        ].filter(Boolean).join('\n'),
        mimeType: 'text/html',
      })
      const persisted = await services.persistKnowledgeSource({
        accessToken,
        organizationId: body.organizationId,
        sourceType: body.sourceType,
        title: page.title || page.openGraphTitle || page.url,
        sourceUrl: page.url,
        extractedItems: extracted.items,
        facts: extracted.facts,
        summary: extracted.summary,
      })
      return context.json({
        sourceId: persisted.sourceId,
        sourceUrl: page.url,
        title: page.title || page.openGraphTitle || page.url,
        ...extracted,
      })
    } catch (error) {
      if (error instanceof ApiError) throw error
      const message = error instanceof Error ? error.message : ''
      const code = /^[A-Z0-9_]+$/.test(message) ? message : 'URL_INGEST_FAILED'
      if (['INVALID_URL', 'UNSUPPORTED_URL_SCHEME', 'URL_CREDENTIALS_NOT_ALLOWED',
        'PRIVATE_URL_BLOCKED', 'INSTAGRAM_HOST_REQUIRED', 'PUBLIC_INSTAGRAM_PROFILE_REQUIRED']
        .includes(code)) {
        throw new ApiError(400, code)
      }
      if (code === 'URL_BODY_TOO_LARGE') throw new ApiError(413, code)
      if (code === 'UNSUPPORTED_URL_CONTENT_TYPE') throw new ApiError(415, code)
      if (code === 'URL_FETCH_TIMEOUT') throw new ApiError(504, code)
      console.warn(JSON.stringify({ event: 'onboarding_url_ingest_failed', code: 'URL_INGEST_FAILED' }))
      throw new ApiError(502, 'URL_INGEST_FAILED')
    }
  })

  app.get('/api/webhooks/whatsapp', (context) => {
    const challenge = services.verifyWhatsAppChallenge(new URL(context.req.url))
    return challenge === null
      ? context.text('Forbidden', 403)
      : context.text(challenge, 200)
  })

  app.post('/api/webhooks/whatsapp', async (context) => {
    const rawBody = await readRawBody(context.req.raw)
    const signature = context.req.header('x-hub-signature-256') ?? null
    if (!services.verifyWhatsAppSignature(rawBody, signature)) {
      return context.json({ error: 'INVALID_WEBHOOK_SIGNATURE' }, 401)
    }
    let body: unknown
    try {
      body = JSON.parse(rawBody) as unknown
    } catch {
      return context.json({ error: 'INVALID_JSON' }, 400)
    }
    const payload = metaWebhookSchema.safeParse(body)
    if (!payload.success) return context.json({ error: 'INVALID_WEBHOOK_PAYLOAD' }, 400)
    const events = parseWhatsAppWebhook(payload.data)
    for (const event of events) await services.dispatchWhatsAppEvent(event)
    return context.json({ status: 'EVENT_RECEIVED', eventsAccepted: events.length })
  })

  app.post('/api/webhooks/billing/:provider', async (context) => {
    const provider = context.req.param('provider')
    if (provider !== 'creem' && provider !== 'polar' && provider !== 'whop') {
      return context.json({ error: 'UNSUPPORTED_BILLING_PROVIDER' }, 404)
    }
    const rawBody = await readRawBody(context.req.raw)
    const signature = context.req.header('creem-signature')
      ?? context.req.header('webhook-signature')
      ?? context.req.header('x-webhook-signature')
      ?? null
    const webhookHeaders = {
      id: context.req.header('webhook-id') ?? null,
      timestamp: context.req.header('webhook-timestamp') ?? null,
    }
    if (!services.verifyBillingSignature(provider, rawBody, signature, webhookHeaders)) {
      return context.json({ error: 'INVALID_WEBHOOK_SIGNATURE' }, 401)
    }
    const result = await services.processBillingWebhook(provider, rawBody, signature, webhookHeaders)
    return context.json({ status: 'EVENT_RECEIVED', eventId: result.eventId })
  })

  app.post('/api/webhooks/payments/:provider', async (context) => {
    const provider = context.req.param('provider')
    if (!['moyasar', 'tap', 'stripe', 'paymob'].includes(provider)) {
      return context.json({ error: 'UNSUPPORTED_PAYMENT_PROVIDER' }, 404)
    }
    const rawBody = await readRawBody(context.req.raw)
    const headerNames = [
      'stripe-signature',
      'x-moyasar-signature',
      'x-tap-signature',
      'hashstring',
      'x-paymob-signature',
      'x-paymob-hmac',
      'hash',
      'hmac',
    ]
    const query = new URL(context.req.url).searchParams
    const headers: Record<string, string> = {}
    for (const name of headerNames) {
      const value = context.req.header(name) ?? query.get(name) ?? undefined
      if (value) headers[name] = value
    }
    const result = await services.handleCommercePaymentWebhook(provider, rawBody, headers)
    return context.json({ status: 'EVENT_RECEIVED', ...result })
  })

  app.get('/api/webhooks/triggers/:provider', (context) => {
    const provider = context.req.param('provider')
    if (!isTriggerProvider(provider)) return context.json({ error: 'UNSUPPORTED_TRIGGER_PROVIDER' }, 404)
    const challenge = services.verifyTriggerChallenge(provider, new URL(context.req.url))
    return challenge === null ? context.text('Forbidden', 403) : context.text(challenge, 200)
  })

  app.post('/api/webhooks/triggers/:provider', async (context) => {
    const provider = context.req.param('provider')
    if (!isTriggerProvider(provider)) return context.json({ error: 'UNSUPPORTED_TRIGGER_PROVIDER' }, 404)
    if (!rateLimiter.allow(`trigger:${getRateLimitKey(context.req.raw)}`)) {
      return context.json({ error: 'RATE_LIMITED' }, 429)
    }
    const rawBody = await readRawBody(context.req.raw)
    const headers: Record<string, string | undefined> = {}
    for (const name of TRIGGER_HEADER_NAMES) headers[name] = context.req.header(name)
    const result = await services.handleTriggerWebhook({
      provider,
      webhookKey: new URL(context.req.url).searchParams.get('key')
        ?? context.req.header('x-command-webhook-key')
        ?? null,
      rawBody,
      headers,
    })
    return context.json({ status: 'EVENT_RECEIVED', ...result })
  })

  app.post('/api/watchdog/incidents/:id/auto-fix', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const accessToken = getBearerToken(context.req.header('authorization'))
    if (!accessToken) throw new ApiError(401, 'UNAUTHENTICATED')
    const incidentId = context.req.param('id')
    if (!z.string().uuid().safeParse(incidentId).success) throw new ApiError(400, 'INVALID_REQUEST')
    const body = await parseJson(context.req.raw, z.object({ organizationId: z.string().uuid() }))
    const membership = await requireMembership(authorized.userId, body.organizationId, services)
    if (membership.role !== 'owner' && membership.role !== 'manager') throw new ApiError(403, 'FORBIDDEN')
    return context.json(await services.autoFixWatchdogIncident({
      accessToken, organizationId: body.organizationId, incidentId,
    }))
  })

  app.post('/api/integrations/custom/test', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const body = await parseJson(context.req.raw, customTestSchema)
    const membership = await requireMembership(authorized.userId, body.organizationId, services)
    if (membership.role !== 'owner' && membership.role !== 'manager') throw new ApiError(403, 'FORBIDDEN')
    return context.json(await services.testCustomIntegration(body))
  })

  app.post('/api/commerce/documents', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const accessToken = getBearerToken(context.req.header('authorization'))
    if (!accessToken) throw new ApiError(401, 'UNAUTHENTICATED')
    const body = await parseJson(context.req.raw, commerceDocumentSchema)
    const membership = await requireMembership(authorized.userId, body.organizationId, services)
    if (membership.role === 'viewer') throw new ApiError(403, 'FORBIDDEN')
    return context.json(await services.createCommerceDocument({ accessToken, request: body }))
  })

  app.post('/api/broadcasts/:id/schedule', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const accessToken = getBearerToken(context.req.header('authorization'))
    if (!accessToken) throw new ApiError(401, 'UNAUTHENTICATED')
    const campaignId = context.req.param('id')
    if (!z.string().uuid().safeParse(campaignId).success) throw new ApiError(400, 'INVALID_REQUEST')
    const body = await parseJson(context.req.raw, z.object({ organizationId: z.string().uuid() }))
    const membership = await requireMembership(authorized.userId, body.organizationId, services)
    if (membership.role !== 'owner' && membership.role !== 'manager') throw new ApiError(403, 'FORBIDDEN')
    return context.json(await services.scheduleBroadcast({
      accessToken, organizationId: body.organizationId, campaignId,
    }))
  })
  app.post('/api/webhooks/custom/:endpointKey', async (context) => {
    const rawBody = await readRawBody(context.req.raw)
    const endpoint = await services.resolveCustomWebhook(context.req.param('endpointKey'))
    if (!endpoint) return context.json({ error: 'INVALID_WEBHOOK_ENDPOINT' }, 401)
    const signature = context.req.header('x-command-signature')
      ?? context.req.header('x-webhook-signature')
      ?? null
    if (!verifyCustomSignature(rawBody, signature, endpoint.secret)) {
      return context.json({ error: 'INVALID_WEBHOOK_SIGNATURE' }, 401)
    }
    let body: unknown
    try {
      body = JSON.parse(rawBody) as unknown
    } catch {
      return context.json({ error: 'INVALID_JSON' }, 400)
    }
    const payload = customPayloadSchema.safeParse(body)
    if (!payload.success) return context.json({ error: 'INVALID_WEBHOOK_PAYLOAD' }, 400)
    const eventType = payload.data.type
    if (typeof eventType !== 'string' || !eventType.trim()) {
      return context.json({ error: 'WEBHOOK_EVENT_TYPE_REQUIRED' }, 400)
    }
    const eventId = context.req.header('x-webhook-id')
      ?? context.req.header('webhook-id')
      ?? await sha256(rawBody)
    await services.dispatchCustomWebhook({
      organizationId: endpoint.organizationId,
      eventId,
      eventType,
      payload: payload.data,
    })
    return context.json({ status: 'EVENT_RECEIVED' })
  })

  app.post('/api/inbox/send', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const body = await parseJson(context.req.raw, inboxSendSchema)
    const membership = await requireMembership(authorized.userId, body.organizationId, services)
    const result = await services.sendInboxMessage({
      userId: authorized.userId,
      role: membership.role,
      organizationId: body.organizationId,
      conversationId: body.conversationId,
      ...(body.text === undefined ? {} : { text: body.text }),
      ...(body.draftRunId === undefined ? {} : { draftRunId: body.draftRunId }),
    })
    return context.json(result)
  })

  app.post('/api/analytics/executive-brief/test', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const body = await parseJson(context.req.raw, executiveBriefTestSchema)
    const membership = await requireMembership(authorized.userId, body.organizationId, services)
    if (membership.role !== 'owner' && membership.role !== 'manager') {
      throw new ApiError(403, 'FORBIDDEN')
    }
    return context.json(await services.sendExecutiveBriefTest(body))
  })

  app.post('/api/billing/checkout', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const body = await parseJson(context.req.raw, checkoutSchema)
    const membership = await requireMembership(authorized.userId, body.organizationId, services)
    if (membership.role === 'viewer') throw new ApiError(403, 'FORBIDDEN')
    const successUrl = resolveSuccessUrl(body.successUrl, allowedOrigins)
    const result = await services.createCheckout({
      organizationId: body.organizationId,
      email: authorized.email,
      provider: body.provider,
      productType: body.productType,
      productId: body.productId,
      successUrl,
    })
    return context.json(result)
  })

  app.post('/api/commerce/payment-links', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const body = await parseJson(context.req.raw, commercePaymentLinkSchema)
    const membership = await requireMembership(authorized.userId, body.organizationId, services)
    if (membership.role === 'viewer') throw new ApiError(403, 'FORBIDDEN')
    const result = await services.createCommercePaymentLink({
      organizationId: body.organizationId,
      documentId: body.documentId,
      provider: body.provider,
      successUrl: resolveSuccessUrl(body.successUrl, allowedOrigins),
      ...(body.customerEmail === undefined ? {} : { customerEmail: body.customerEmail }),
    })
    return context.json(result)
  })

  app.post('/api/sandbox/run', async (context) => {
    const authorized = await authorizeOrganization(context.req.raw, services)
    const body = await parseJson(context.req.raw, sandboxSchema)
    const membership = await requireMembership(authorized.userId, body.organizationId, services)
    if (membership.role !== 'owner' && membership.role !== 'manager') {
      throw new ApiError(403, 'FORBIDDEN')
    }
    const result = await services.runSandbox(body)
    return context.json(result)
  })

  return app
}

async function authorizeOrganization(
  request: Request,
  services: ApiServices,
): Promise<ApiIdentity> {
  const token = getBearerToken(request.headers.get('authorization') ?? undefined)
  if (!token) throw new ApiError(401, 'UNAUTHENTICATED')
  const identity = await services.verifyAccessToken(token)
  if (!identity) throw new ApiError(401, 'UNAUTHENTICATED')
  return identity
}

async function requireMembership(
  userId: string,
  organizationId: string,
  services: ApiServices,
): Promise<ApiMembership> {
  const membership = await services.getMembership(userId, organizationId)
  if (!membership) throw new ApiError(403, 'FORBIDDEN')
  return membership
}

async function parseJson<T extends z.ZodType>(
  request: Request,
  schema: T,
): Promise<z.infer<T>> {
  const rawBody = await readRawBody(request)
  let body: unknown
  try {
    body = JSON.parse(rawBody) as unknown
  } catch {
    throw new ApiError(400, 'INVALID_JSON')
  }
  const result = schema.safeParse(body)
  if (!result.success) throw new ApiError(400, 'INVALID_REQUEST')
  return result.data
}

function resolveSuccessUrl(candidate: string | undefined, allowedOrigins: string[]): string {
  if (!candidate) {
    const configured = process.env.PUBLIC_APP_URL
    if (!configured) throw new ApiError(503, 'PUBLIC_APP_URL_REQUIRED')
    return new URL('/billing?checkout=success', configured).toString()
  }
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    throw new ApiError(400, 'INVALID_SUCCESS_URL')
  }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') {
    throw new ApiError(400, 'INVALID_SUCCESS_URL')
  }
  if (!allowedOrigins.includes(url.origin)) throw new ApiError(400, 'SUCCESS_URL_ORIGIN_NOT_ALLOWED')
  return url.toString()
}

function verifyCustomSignature(rawBody: string, signature: string | null, secret: string): boolean {
  if (!signature) return false
  return verifyWhatsAppSignature(
    rawBody,
    signature.startsWith('sha256=') ? signature : `sha256=${signature}`,
    secret,
  )
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Buffer.from(digest).toString('hex')
}

const apiCursorSchema = z.object({ value: z.string().max(2048), id: z.string().uuid() }).strict()

function getPersonalToken(header: string | undefined): string | null {
  const token = getBearerToken(header)
  return token && /^cs_pat_[A-Za-z0-9_-]{32,100}$/.test(token) ? token : null
}

function parseUuidPath(value: string): string {
  if (!isUuid(value)) throw new ApiError(400, 'INVALID_REQUEST')
  return value
}

function isUuid(value: string): boolean {
  return z.string().uuid().safeParse(value).success
}

function decodeApiCursor(value: string | null): { value: string; id: string } | null {
  if (value === null) return null
  if (value.length > 4096) throw new ApiError(400, 'INVALID_CURSOR')
  let decoded: unknown
  try {
    decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown
  } catch {
    throw new ApiError(400, 'INVALID_CURSOR')
  }
  const parsed = apiCursorSchema.safeParse(decoded)
  if (!parsed.success) throw new ApiError(400, 'INVALID_CURSOR')
  return parsed.data
}

function encodeApiCursor(cursor: { value: string; id: string }): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url')
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function getRecordEventType(
  operation: AirtableRpcOperation,
): 'record_created'|'record_updated'|'record_deleted'|null {
  if (operation === 'create_at_record') return 'record_created'
  if (operation === 'patch_at_record_cells') return 'record_updated'
  if (operation === 'delete_at_record') return 'record_deleted'
  return null
}

function mapOmniError(error: unknown): ApiError {
  const message = error instanceof Error ? error.message : ''
  if (message === 'QUOTA_EXCEEDED') return new ApiError(429, 'QUOTA_EXCEEDED')
  if (message === 'OMNI_AI_NOT_CONFIGURED') return new ApiError(503, 'OMNI_AI_NOT_CONFIGURED')
  if (message === 'OMNI_SEARCH_NOT_CONFIGURED' || message === 'OMNI_SEARCH_TOOL_UNAVAILABLE') {
    return new ApiError(503, message)
  }
  if (message.includes('INVALID') || message.includes('OMNI_REQUEST')) return new ApiError(400, 'INVALID_REQUEST')
  if (message === 'FORBIDDEN') return new ApiError(403, 'FORBIDDEN')
  console.warn(JSON.stringify({ event: 'omni_plan_failed', code: 'OMNI_PLAN_UNAVAILABLE' }))
  return new ApiError(503, 'OMNI_PLAN_UNAVAILABLE')
}
