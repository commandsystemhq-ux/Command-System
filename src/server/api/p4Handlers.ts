import { createHash } from 'node:crypto'
import { z } from 'zod'
import { calculateTotals, type SupportedCurrency } from '../../lib/commerce/moneyAndVat'
import { renderInvoiceHtml } from '../../lib/commerce/invoicePdf'
import {
  createCustomApiClient,
  type CustomApiClientOptions,
  type CustomApiResponse,
} from '../automation/customApiClient'
import { ApiError } from './errors'

type RpcResult = PromiseLike<{ data: unknown; error: { message: string } | null }>

/** Minimal Supabase surface used by the handlers (a user-JWT client, so RLS and audit actors apply). */
export interface P4RpcClient {
  rpc(name: string, args: Record<string, unknown>): RpcResult
}

// ---------- Watchdog auto-fix ----------

export async function autoFixWatchdogIncident(
  client: P4RpcClient,
  input: { organizationId: string; incidentId: string },
): Promise<{ incidentId: string; status: 'auto_fixed'; patchKind: string }> {
  const { data, error } = await client.rpc('apply_watchdog_incident_patch', {
    p_org_id: input.organizationId,
    p_incident_id: input.incidentId,
  })
  if (error) {
    if (/OPEN_DRIFT_INCIDENT_NOT_FOUND/.test(error.message)) throw new ApiError(409, 'INCIDENT_NOT_OPEN')
    if (/FORBIDDEN/.test(error.message)) throw new ApiError(403, 'FORBIDDEN')
    if (/INVALID_WATCHDOG_PATCH|INCIDENT_CONNECTION_REQUIRED/.test(error.message)) {
      throw new ApiError(422, 'PATCH_NOT_APPLICABLE')
    }
    throw new ApiError(503, 'WATCHDOG_PATCH_FAILED')
  }
  return {
    incidentId: input.incidentId,
    status: 'auto_fixed',
    patchKind: typeof data === 'string' ? data : 'unknown',
  }
}

// ---------- Custom REST / GraphQL connector test ----------

export const customTestSchema = z.object({
  organizationId: z.string().uuid(),
  connectionId: z.string().uuid(),
  kind: z.enum(['rest', 'graphql']),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH']).optional(),
  path: z.string().max(500).optional(),
  body: z.unknown().optional(),
  query: z.string().max(20_000).optional(),
  variables: z.record(z.string(), z.unknown()).optional(),
})

export interface CustomTestDeps {
  loadConnection(organizationId: string, connectionId: string): Promise<{
    provider: string
    config: Record<string, unknown>
    secret: string | null
  } | null>
  createClient?: (options: CustomApiClientOptions) => ReturnType<typeof createCustomApiClient>
}

const PREVIEW_LIMIT = 4_000
const BLOCKED_TARGET = /PRIVATE_URL_BLOCKED|UNSUPPORTED_URL_SCHEME|URL_CREDENTIALS_NOT_ALLOWED|INVALID_URL|CROSS_ORIGIN_REDIRECT_BLOCKED|CUSTOM_API_PATH_INVALID/

export async function testCustomIntegration(
  deps: CustomTestDeps,
  input: z.infer<typeof customTestSchema>,
): Promise<{ status: number; ok: boolean; bodyPreview: string; truncated: boolean }> {
  const connection = await deps.loadConnection(input.organizationId, input.connectionId)
  if (!connection) throw new ApiError(404, 'INTEGRATION_NOT_FOUND')
  const expectedProvider = input.kind === 'graphql' ? 'custom_graphql' : 'custom_rest'
  if (connection.provider !== expectedProvider) throw new ApiError(409, 'INTEGRATION_KIND_MISMATCH')
  const baseUrl = connection.config.baseUrl
  if (typeof baseUrl !== 'string' || baseUrl === '') throw new ApiError(422, 'INTEGRATION_BASE_URL_REQUIRED')

  const headers: Record<string, string> = {}
  if (connection.config.headers && typeof connection.config.headers === 'object') {
    for (const [name, value] of Object.entries(connection.config.headers as Record<string, unknown>)) {
      if (typeof value === 'string') headers[name] = value
    }
  }
  const secretHeader = typeof connection.config.secretHeader === 'string'
    ? connection.config.secretHeader : undefined
  const secretPrefix = typeof connection.config.secretPrefix === 'string'
    ? connection.config.secretPrefix : undefined
  const factory = deps.createClient ?? createCustomApiClient
  let response: CustomApiResponse
  try {
    const client = factory({
      endpoint: baseUrl,
      headers,
      ...(connection.secret ? { secret: connection.secret } : {}),
      ...(secretHeader ? { secretHeader } : {}),
      ...(secretPrefix !== undefined ? { secretPrefix } : {}),
    })
    response = input.kind === 'graphql'
      ? await client.graphql({
        query: input.query ?? '',
        ...(input.variables ? { variables: input.variables } : {}),
        ...(input.path ? { path: input.path } : {}),
      })
      : await client.request({
        method: input.method ?? 'GET',
        ...(input.path ? { path: input.path } : {}),
        ...(input.body !== undefined ? { body: input.body } : {}),
      })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (BLOCKED_TARGET.test(message)) throw new ApiError(400, 'CUSTOM_API_TARGET_BLOCKED')
    if (/TIMEOUT/.test(message)) throw new ApiError(504, 'CUSTOM_API_TIMEOUT')
    if (/CUSTOM_API_(BODY_TOO_LARGE|METHOD_NOT_ALLOWED|GET_BODY_NOT_ALLOWED|GRAPHQL_INPUT_INVALID|HEADERS_INVALID|LIMITS_INVALID)/.test(message)) {
      throw new ApiError(400, 'CUSTOM_API_REQUEST_INVALID')
    }
    throw new ApiError(502, 'CUSTOM_API_REQUEST_FAILED')
  }
  let preview = response.body
  // Never echo the stored secret back to the browser, even if the remote API reflects it.
  if (connection.secret && connection.secret.length >= 4) {
    preview = preview.split(connection.secret).join('[REDACTED]')
  }
  const truncated = preview.length > PREVIEW_LIMIT
  return {
    status: response.status,
    ok: response.status >= 200 && response.status < 300,
    bodyPreview: truncated ? preview.slice(0, PREVIEW_LIMIT) : preview,
    truncated,
  }
}

// ---------- Quote / invoice creation ----------

export const commerceDocumentSchema = z.object({
  organizationId: z.string().uuid(),
  docType: z.enum(['quote', 'invoice']),
  branchId: z.string().uuid().optional(),
  recordId: z.string().uuid().optional(),
  conversationId: z.string().uuid().optional(),
  currency: z.enum(['SAR', 'AED', 'KWD', 'EGP', 'USD', 'EUR']),
  taxRateBps: z.number().int().min(0).max(10_000),
  taxInclusive: z.boolean(),
  lineItems: z.array(z.object({
    name: z.string().trim().min(1).max(200),
    quantity: z.number().positive().max(1_000_000),
    unitPriceMinor: z.number().int().min(0).max(9_007_199_254_740_991),
  })).min(1).max(100),
  dueAt: z.string().datetime().optional(),
  idempotencyKey: z.string().trim().min(8).max(120),
})

export interface CommerceDocumentDeps {
  loadBranding(organizationId: string, branchId: string | null): Promise<{
    organizationName: string
    branchName: string | null
    taxNumber: string | null
  }>
  client: P4RpcClient
}

export async function createCommerceDocument(
  deps: CommerceDocumentDeps,
  input: z.infer<typeof commerceDocumentSchema>,
): Promise<{
  documentId: string
  docNumber: string
  totals: { subtotalMinor: number; taxMinor: number; totalMinor: number; netMinor: number }
  invoiceHtml: string
}> {
  let totals
  try {
    totals = calculateTotals({
      lineItems: input.lineItems.map((item) => ({
        name: item.name, quantity: item.quantity, unitPriceMinor: item.unitPriceMinor,
      })),
      taxRateBps: input.taxRateBps,
      taxInclusive: input.taxInclusive,
      currency: input.currency,
    })
  } catch {
    throw new ApiError(400, 'INVALID_DOCUMENT_AMOUNTS')
  }
  const branding = await deps.loadBranding(input.organizationId, input.branchId ?? null)
  const digest = createHash('sha256').update(`${input.organizationId}:${input.idempotencyKey}`).digest('hex')
  const prefix = input.docType === 'quote' ? 'QUO' : 'INV'
  const docNumber = `${prefix}-${new Date().getUTCFullYear()}-${digest.slice(0, 8).toUpperCase()}`
  const lineItems = totals.lines.map((line) => ({
    name: line.name ?? '',
    quantity: line.quantity,
    unit_price_minor: line.unitPriceMinor,
    total_minor: line.lineTotalMinor,
  }))
  const { data, error } = await deps.client.rpc('create_commerce_document', {
    p_org_id: input.organizationId,
    p_id: null,
    p_branch_id: input.branchId ?? null,
    p_record_id: input.recordId ?? null,
    p_conversation_id: input.conversationId ?? null,
    p_doc_type: input.docType,
    p_doc_number: docNumber,
    p_currency: input.currency,
    p_subtotal_minor: totals.subtotalMinor,
    p_tax_minor: totals.taxMinor,
    p_total_minor: totals.totalMinor,
    p_tax_rate_bps: input.taxRateBps,
    p_tax_inclusive: input.taxInclusive,
    p_line_items: lineItems,
    p_branding: {
      organization_name: branding.organizationName,
      branch_name: branding.branchName,
      tax_number: branding.taxNumber,
    },
    p_status: 'draft',
    p_due_at: input.dueAt ?? null,
    p_idempotency_key: input.idempotencyKey,
  })
  if (error) {
    if (/FORBIDDEN/.test(error.message)) throw new ApiError(403, 'FORBIDDEN')
    if (/IDEMPOTENCY_CONFLICT/.test(error.message)) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT')
    if (/BRANCH_NOT_FOUND|CRM_RECORD_NOT_FOUND|CONVERSATION_NOT_FOUND/.test(error.message)) {
      throw new ApiError(404, 'REFERENCE_NOT_FOUND')
    }
    if (/INVALID_COMMERCE_DOCUMENT/.test(error.message)) throw new ApiError(400, 'INVALID_DOCUMENT_AMOUNTS')
    throw new ApiError(503, 'COMMERCE_DOCUMENT_PERSIST_FAILED')
  }
  if (typeof data !== 'string') throw new ApiError(503, 'COMMERCE_DOCUMENT_PERSIST_FAILED')
  const currency: SupportedCurrency = totals.currency
  const invoiceHtml = renderInvoiceHtml({
    docType: input.docType,
    invoiceNumber: docNumber,
    brandingName: branding.organizationName,
    ...(branding.branchName ? { branch: branding.branchName } : {}),
    ...(branding.taxNumber ? { taxNumber: branding.taxNumber } : {}),
    currency,
    locale: 'ar',
    taxRateBps: input.taxRateBps,
    taxInclusive: input.taxInclusive,
    lineItems: totals.lines.map((line) => ({
      name: line.name ?? '',
      quantity: line.quantity,
      unitMinor: line.unitPriceMinor,
      totalMinor: line.lineTotalMinor,
    })),
    subtotalMinor: totals.taxInclusive ? totals.netMinor : totals.subtotalMinor,
    taxMinor: totals.taxMinor,
    totalMinor: totals.totalMinor,
  })
  return {
    documentId: data,
    docNumber,
    totals: {
      subtotalMinor: totals.subtotalMinor,
      taxMinor: totals.taxMinor,
      totalMinor: totals.totalMinor,
      netMinor: totals.netMinor,
    },
    invoiceHtml,
  }
}
