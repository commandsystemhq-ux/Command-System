import { createHmac, randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { TOKEN_TOPUP_PACKS } from '../../lib/billing/plans'
import { createSandboxRunner } from '../sandbox/createRunner'
import { decryptSecret, type EncryptedSecret } from '../crypto/vault'
import { ApiError } from './errors'
import type { ApiIdentity, ApiMembership, ApiReadiness, ApiServices } from './app'
import { getBillingProvider } from '../billing/providers'
import { createWhatsAppCloudClient } from '../whatsapp/cloudClient'
import { verifyHubChallenge, verifyWhatsAppSignature } from '../whatsapp/webhookHandler'
import { routeWebhookEvent, dispatchIncomingWebhook } from '../automation/triggerClient'
import { updateWhatsAppDeliveryStatus } from '../automation/supabaseStore'
import { fetchOnboardingUrl, postSafeWebhook } from '../onboarding/urlFetcher'
import { generateExecutiveBrief } from '../../lib/analytics/executiveBrief'
import { aggregateRoiMetrics } from '../../lib/analytics/roiTracker'
import { synthesizeExecutiveBrief } from '../analytics/briefTts'
import { SUBSCRIPTION_PLANS } from '../../lib/billing/plans'
import { getPaymentProvider } from '../commerce/paymentProviders'
import { dispatchSmartBroadcast } from '../automation/triggerClient'
import {
  autoFixWatchdogIncident,
  createCommerceDocument,
  testCustomIntegration,
} from './p4Handlers'
import { createTriggerWebhookHandler } from './triggerWebhooks'
import { scheduleBroadcastCampaign } from '../commerce/broadcastScheduler'
import { loadAudienceContacts, loadBroadcastCampaign } from '../commerce/broadcastSupabaseStore'
import type { SchemaSnapshot } from '../../lib/automation/watchdog'
import type { AirtableRpcOperation } from '../../lib/airtable/schemas'

let serviceClient: SupabaseClient | undefined

function getServiceClient(): SupabaseClient {
  if (serviceClient) return serviceClient
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new ApiError(503, 'SUPABASE_SERVER_CONFIGURATION_REQUIRED')
  serviceClient = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  return serviceClient
}

function getUserClient(accessToken: string): SupabaseClient {
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY
  if (!url || !anonKey) throw new ApiError(503, 'SUPABASE_SERVER_CONFIGURATION_REQUIRED')
  return createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { autoRefreshToken: false, persistSession: false },
  })
}

function mapPublicApiError(message: string): ApiError {
  if (message.includes('API_TOKEN_SCOPE_DENIED') || message.includes('FORBIDDEN')
    || message.includes('FIELD_EDIT_FORBIDDEN')) return new ApiError(403, 'FORBIDDEN')
  if (message.includes('INVALID_API_TOKEN')) return new ApiError(401, 'INVALID_API_TOKEN')
  if (message.includes('NOT_FOUND') || message.includes('API_BASE_NOT_FOUND')) return new ApiError(404, 'NOT_FOUND')
  if (message.includes('INVALID_') || message.includes('UNKNOWN_FIELD_ID')) return new ApiError(400, 'INVALID_REQUEST')
  return new ApiError(503, 'PUBLIC_API_OPERATION_FAILED')
}

type AirtableWebhookEvent = 'record_created'|'record_updated'|'record_deleted'|'form_submitted'

async function dispatchAirtableEvent(input: {
  organizationId: string | null
  recordId: string
  eventType: AirtableWebhookEvent
}): Promise<void> {
  const client = getServiceClient()
  const recordResult = await client.from('at_records')
    .select('id,organization_id,table_id,cells,created_at,updated_at,deleted_at')
    .eq('id', input.recordId)
    .maybeSingle()
  if (recordResult.error || !recordResult.data) {
    console.warn(JSON.stringify({ event: 'airtable_webhook_record_load_failed', code: 'RECORD_UNAVAILABLE' }))
    return
  }
  const record = recordResult.data
  const organizationId = input.organizationId ?? record.organization_id
  if (record.organization_id !== organizationId) {
    console.warn(JSON.stringify({ event: 'airtable_webhook_tenant_mismatch', code: 'TENANT_MISMATCH' }))
    return
  }
  const tableResult = await client.from('at_tables').select('base_id')
    .eq('organization_id', organizationId).eq('id', record.table_id).maybeSingle()
  if (tableResult.error || !tableResult.data) {
    console.warn(JSON.stringify({ event: 'airtable_webhook_table_load_failed', code: 'TABLE_UNAVAILABLE' }))
    return
  }
  const webhooksResult = await client.from('at_webhooks')
    .select('id,organization_id,base_id,table_id,name,target_url,events,signing_secret_id,is_active')
    .eq('organization_id', organizationId)
    .eq('base_id', tableResult.data.base_id)
    .eq('is_active', true)
  if (webhooksResult.error) {
    console.warn(JSON.stringify({ event: 'airtable_webhook_list_failed', code: 'WEBHOOK_LIST_UNAVAILABLE' }))
    return
  }
  const payload = {
    event: input.eventType,
    occurredAt: new Date().toISOString(),
    record: {
      id: record.id,
      tableId: record.table_id,
      cells: record.cells,
      createdAt: record.created_at,
      updatedAt: record.updated_at,
      deletedAt: record.deleted_at,
    },
  }
  for (const webhook of webhooksResult.data ?? []) {
    if (!Array.isArray(webhook.events) || !webhook.events.includes(input.eventType)
      || (webhook.table_id && webhook.table_id !== record.table_id)) continue
    await deliverWebhook({
      organizationId,
      webhook,
      eventType: input.eventType,
      payload,
      attempt: 1,
    })
  }
}

async function deliverWebhook(input: {
  organizationId: string
  webhook: {
    id: string
    target_url: string
    signing_secret_id: string | null
  }
  eventType: string
  payload: unknown
  attempt: number
}): Promise<void> {
  const client = getServiceClient()
  const body = JSON.stringify(input.payload)
  let statusCode: number | null = null
  let status: 'delivered'|'failed' = 'failed'
  let failure: string | null = null
  const secret = await loadVaultSecret(client, input.organizationId, input.webhook.signing_secret_id)
  if (!secret) {
    failure = 'SIGNING_SECRET_UNAVAILABLE'
  } else {
    try {
      const signature = createHmac('sha256', secret).update(body).digest('hex')
      const response = await postSafeWebhook(input.webhook.target_url, body, {
        'X-Command-Signature': `sha256=${signature}`,
      })
      statusCode = response.statusCode
      status = response.statusCode >= 200 && response.statusCode < 300 && !response.redirected
        ? 'delivered'
        : 'failed'
      if (response.redirected) failure = 'REDIRECT_BLOCKED'
      else if (status === 'failed') failure = 'WEBHOOK_HTTP_ERROR'
    } catch (error) {
      failure = safeWebhookFailure(error)
    }
  }
  const { error } = await client.rpc('record_at_webhook_delivery', {
    p_org_id: input.organizationId,
    p_webhook_id: input.webhook.id,
    p_event_type: input.eventType,
    p_status_code: statusCode,
    p_status: status,
    p_error: failure,
    p_payload: input.payload,
    p_attempt: input.attempt,
  })
  if (error) {
    console.warn(JSON.stringify({ event: 'airtable_webhook_delivery_log_failed', code: 'DELIVERY_LOG_UNAVAILABLE' }))
    return
  }
  if (status === 'failed') {
    console.warn(JSON.stringify({ event: 'airtable_webhook_delivery_failed', code: failure ?? 'WEBHOOK_DELIVERY_FAILED' }))
  }
}

function safeWebhookFailure(error: unknown): string {
  const code = error instanceof Error ? error.message : ''
  const allowed = new Set([
    'INVALID_URL','UNSUPPORTED_URL_SCHEME','URL_CREDENTIALS_NOT_ALLOWED','PRIVATE_URL_BLOCKED',
    'URL_DNS_LOOKUP_FAILED','URL_FETCH_TIMEOUT','WEBHOOK_RESPONSE_TOO_LARGE','WEBHOOK_DELIVERY_TIMEOUT',
  ])
  return allowed.has(code) ? code : 'WEBHOOK_DELIVERY_FAILED'
}

async function loadVaultSecret(
  client: SupabaseClient,
  organizationId: string,
  secretId: string | null,
): Promise<string | null> {
  if (!secretId) return null
  const { data, error } = await client
    .from('organization_secrets')
    .select('ciphertext, iv, auth_tag, key_version')
    .eq('id', secretId)
    .eq('organization_id', organizationId)
    .maybeSingle()
  if (error || !data) return null
  try {
    return decryptSecret({
      ciphertext: data.ciphertext,
      iv: data.iv,
      authTag: data.auth_tag,
      keyVersion: data.key_version,
      maskedPreview: '',
    } satisfies EncryptedSecret)
  } catch {
    return null
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function readiness(): ApiReadiness {
  const hasSupabase = Boolean(
    (process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL)
    && process.env.SUPABASE_SERVICE_ROLE_KEY
    && process.env.VITE_SUPABASE_ANON_KEY,
  )
  return {
    supabase: hasSupabase,
    ai: Boolean(process.env.AI_API_KEY && process.env.AI_BASE_URL),
    stt: Boolean(process.env.STT_API_KEY && process.env.STT_BASE_URL && process.env.STT_MODEL),
    e2b: Boolean(process.env.E2B_API_KEY),
    trigger: Boolean(process.env.TRIGGER_SECRET_KEY),
    whatsapp: Boolean(
      process.env.WHATSAPP_APP_SECRET
      && process.env.WHATSAPP_VERIFY_TOKEN
      && process.env.WHATSAPP_ACCESS_TOKEN
      && process.env.WHATSAPP_PHONE_NUMBER_ID,
    ),
    creem: Boolean(process.env.CREEM_API_KEY && process.env.CREEM_WEBHOOK_SECRET),
    polar: Boolean(process.env.POLAR_ACCESS_TOKEN && process.env.POLAR_WEBHOOK_SECRET),
    whop: Boolean(process.env.WHOP_API_KEY && process.env.WHOP_ACCOUNT_ID && process.env.WHOP_WEBHOOK_SECRET),
  }
}

export function createDefaultApiServices(): ApiServices {
  return {
    readiness,
    async submitPublicAirtableForm(input) {
      const { data, error } = await getServiceClient().rpc('submit_at_public_form', {
        p_share_token_hash: input.shareTokenHash,
        p_cells: input.cells,
        p_honeypot: input.honeypot ?? null,
      })
      if (error) {
        if (error.code === '42501') throw new ApiError(400, 'SPAM_REJECTED')
        throw new ApiError(404, 'FORM_NOT_FOUND')
      }
      if (typeof data !== 'string') throw new ApiError(500, 'FORM_SUBMISSION_FAILED')
      return data
    },
    async verifyAccessToken(token): Promise<ApiIdentity | null> {
      const { data, error } = await getServiceClient().auth.getUser(token)
      if (error || !data.user) return null
      return { userId: data.user.id, email: data.user.email ?? null }
    },
    async getMembership(userId, organizationId): Promise<ApiMembership | null> {
      const { data, error } = await getServiceClient()
        .from('organization_members')
        .select('role')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .maybeSingle()
      if (error) throw new ApiError(503, 'MEMBERSHIP_LOOKUP_FAILED')
      if (!data || !['owner', 'manager', 'agent', 'viewer'].includes(data.role)) return null
      return { role: data.role as ApiMembership['role'] }
    },
    async airtableRpc(input: {
      accessToken: string
      organizationId: string
      operation: AirtableRpcOperation | 'get_at_workspace_snapshot'
      args: Record<string, unknown>
    }): Promise<unknown> {
      const { data, error } = await getUserClient(input.accessToken).rpc(input.operation, {
        p_org_id: input.organizationId,
        ...input.args,
      })
      if (error) {
        if (['PGRST202', 'PGRST205', '42P01', '42883'].includes(error.code ?? '')) {
          throw new ApiError(503, 'AIRTABLE_SCHEMA_NOT_DEPLOYED')
        }
        if (error.code === '42501') throw new ApiError(403, 'FORBIDDEN')
        if (error.code === 'P0002') throw new ApiError(404, 'AIRTABLE_ITEM_NOT_FOUND')
        if (error.code === '55000') throw new ApiError(409, 'AIRTABLE_OPERATION_CONFLICT')
        console.warn(JSON.stringify({ event: 'airtable_rpc_failed', code: 'AIRTABLE_RPC_FAILED' }))
        throw new ApiError(400, 'AIRTABLE_RPC_FAILED')
      }
      return data
    },
    async authenticatePersonalToken(tokenHash) {
      const { data, error } = await getServiceClient().rpc('authenticate_at_api_token', { p_hash: tokenHash })
      if (error) throw new ApiError(503, 'PUBLIC_API_AUTH_UNAVAILABLE')
      const row = Array.isArray(data) ? data[0] : null
      if (!row || typeof row !== 'object') return null
      const parsed = z.object({
        token_id: z.string().uuid(),
        organization_id: z.string().uuid(),
        base_id: z.string().uuid(),
        scopes: z.array(z.string()),
        created_by: z.string().uuid().nullable(),
      }).safeParse(row)
      if (!parsed.success) throw new ApiError(503, 'PUBLIC_API_AUTH_RESPONSE_INVALID')
      return {
        tokenId: parsed.data.token_id,
        organizationId: parsed.data.organization_id,
        baseId: parsed.data.base_id,
        scopes: parsed.data.scopes,
        createdBy: parsed.data.created_by,
      }
    },
    async getPublicApiRecords(input) {
      const { data, error } = await getServiceClient().rpc('api_get_at_records', {
        p_token_hash: input.tokenHash,
        p_base_id: input.baseId,
        p_table_id: input.tableId,
        p_limit: input.limit,
        p_filter_field_id: input.filterFieldId,
        p_filter_value: input.filterValue,
        p_sort_field_id: input.sortFieldId,
        p_sort_direction: input.sortDirection,
        p_after_value: input.afterValue,
        p_after_id: input.afterId,
      })
      if (error) throw mapPublicApiError(error.message)
      return data
    },
    async mutatePublicApiRecord(input) {
      const { data, error } = await getServiceClient().rpc('api_mutate_at_record', {
        p_token_hash: input.tokenHash,
        p_base_id: input.baseId,
        p_table_id: input.tableId,
        p_record_id: input.recordId,
        p_action: input.action,
        p_cells: input.cells,
      })
      if (error) throw mapPublicApiError(error.message)
      if (typeof data !== 'string') throw new ApiError(503, 'PUBLIC_API_MUTATION_RESPONSE_INVALID')
      const eventType = input.action === 'create' ? 'record_created'
        : input.action === 'patch' ? 'record_updated' : 'record_deleted'
      await dispatchAirtableEvent({
        organizationId: null,
        recordId: data,
        eventType,
      })
      return data
    },
    async dispatchAirtableRecordEvent(input) {
      await dispatchAirtableEvent(input)
    },
    async retryAirtableWebhookDelivery(input) {
      const client = getServiceClient()
      const deliveryResult = await client.from('at_webhook_deliveries')
        .select('webhook_id,event_type,attempt,payload')
        .eq('organization_id', input.organizationId)
        .eq('id', input.deliveryId)
        .maybeSingle()
      if (deliveryResult.error) throw new ApiError(503, 'WEBHOOK_DELIVERY_LOAD_FAILED')
      if (!deliveryResult.data) throw new ApiError(404, 'WEBHOOK_DELIVERY_NOT_FOUND')
      const webhookId = deliveryResult.data.webhook_id
      const accessCheck = await getUserClient(input.accessToken).rpc('list_at_webhook_deliveries', {
        p_org_id: input.organizationId,
        p_webhook_id: webhookId,
      })
      if (accessCheck.error) throw new ApiError(403, 'FORBIDDEN')
      const webhookResult = await client.from('at_webhooks')
        .select('id,organization_id,base_id,table_id,target_url,events,signing_secret_id,is_active')
        .eq('organization_id', input.organizationId)
        .eq('id', webhookId)
        .maybeSingle()
      if (webhookResult.error) throw new ApiError(503, 'WEBHOOK_LOAD_FAILED')
      if (!webhookResult.data) throw new ApiError(404, 'WEBHOOK_NOT_FOUND')
      await deliverWebhook({
        organizationId: input.organizationId,
        webhook: webhookResult.data,
        eventType: deliveryResult.data.event_type,
        payload: deliveryResult.data.payload,
        attempt: deliveryResult.data.attempt + 1,
      })
    },
    verifyWhatsAppSignature(rawBody, signature) {
      return verifyWhatsAppSignature(rawBody, signature, process.env.WHATSAPP_APP_SECRET)
    },
    verifyWhatsAppChallenge(url) {
      return verifyHubChallenge(url, process.env.WHATSAPP_VERIFY_TOKEN)
    },
    async dispatchWhatsAppEvent(event) {
      if (event.type === 'status') {
        await updateWhatsAppDeliveryStatus(event)
        return
      }
      await routeWebhookEvent(event)
    },
    verifyBillingSignature(provider, rawBody, signature, headers) {
      if (provider !== 'creem' && provider !== 'polar' && provider !== 'whop') return false
      return getBillingProvider(provider).verifyWebhook(rawBody, signature, headers)
    },
    async processBillingWebhook(provider, rawBody, signature, headers) {
      if (provider !== 'creem' && provider !== 'polar' && provider !== 'whop') {
        throw new ApiError(503, 'BILLING_PROVIDER_NOT_CONFIGURED')
      }
      const adapter = getBillingProvider(provider)
      if (!adapter.verifyWebhook(rawBody, signature, headers)) {
        throw new ApiError(401, 'INVALID_WEBHOOK_SIGNATURE')
      }
      let payload: unknown
      try {
        payload = JSON.parse(rawBody) as unknown
      } catch {
        throw new ApiError(400, 'INVALID_WEBHOOK_PAYLOAD')
      }
      let event
      try {
        event = adapter.normalizeWebhook(payload)
      } catch {
        throw new ApiError(400, 'INVALID_BILLING_WEBHOOK')
      }
      const client = getServiceClient()
      const recorded = await client.rpc('record_billing_event', {
        p_org_id: event.organizationId,
        p_provider: event.provider,
        p_external_event_id: event.externalEventId,
        p_event_type: event.eventType,
        p_payload: event.payload,
      })
      if (recorded.error) throw new ApiError(503, 'BILLING_EVENT_PERSIST_FAILED')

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
        if (subscription.error) throw new ApiError(503, 'BILLING_SUBSCRIPTION_PERSIST_FAILED')
      }

      const metadata = getCreemMetadata(event.payload)
      if (metadata.product_type === 'token_topup') {
        const packId = metadata.product_id
        const pack = TOKEN_TOPUP_PACKS.find((item) => item.id === packId)
        if (!pack) throw new ApiError(400, 'INVALID_TOKEN_TOPUP_PRODUCT')
        const topup = await client.rpc('apply_token_topup', {
          p_org_id: event.organizationId,
          p_idempotency_key: `${event.provider}:${event.externalEventId}`,
          p_token_amount: pack.tokens,
          p_source: 'creem',
          p_budget_credit_usd: pack.budgetCreditUsd,
        })
        if (topup.error) throw new ApiError(503, 'TOKEN_TOPUP_APPLY_FAILED')
      }
      return { eventId: event.externalEventId }
    },
    async resolveCustomWebhook(endpointKey) {
      if (!isUuid(endpointKey)) return null
      const client = getServiceClient()
      const { data: endpoint, error: endpointError } = await client
        .from('webhook_endpoints')
        .select('organization_id, secret_ref')
        .eq('id', endpointKey)
        .eq('enabled', true)
        .maybeSingle()
      if (endpointError) throw new ApiError(503, 'WEBHOOK_ENDPOINT_LOOKUP_FAILED')
      if (!endpoint?.secret_ref) return null
      const { data: secret, error: secretError } = await client
        .from('organization_secrets')
        .select('ciphertext, iv, auth_tag, key_version')
        .eq('id', endpoint.secret_ref)
        .eq('organization_id', endpoint.organization_id)
        .maybeSingle()
      if (secretError || !secret) return null
      try {
        const plain = decryptSecret({
          ciphertext: secret.ciphertext,
          iv: secret.iv,
          authTag: secret.auth_tag,
          keyVersion: secret.key_version,
          maskedPreview: '',
        } satisfies EncryptedSecret)
        return { organizationId: endpoint.organization_id, secret: plain }
      } catch {
        throw new ApiError(503, 'WEBHOOK_SECRET_DECRYPTION_FAILED')
      }
    },
    async dispatchCustomWebhook(input) {
      await dispatchIncomingWebhook(input)
    },
    async sendInboxMessage(input) {
      if (input.role === 'viewer') throw new ApiError(403, 'FORBIDDEN')
      const client = getServiceClient()
      const { data: conversation, error: conversationError } = await client
        .from('conversations')
        .select('channel_id, external_contact_id, control_mode, human_takeover_until')
        .eq('organization_id', input.organizationId)
        .eq('id', input.conversationId)
        .maybeSingle()
      if (conversationError || !conversation) throw new ApiError(404, 'CONVERSATION_NOT_FOUND')
      const { data: channel, error: channelError } = await client
        .from('whatsapp_channels')
        .select('enabled')
        .eq('organization_id', input.organizationId)
        .eq('id', conversation.channel_id)
        .maybeSingle()
      if (channelError || !channel?.enabled) throw new ApiError(409, 'WHATSAPP_CHANNEL_UNAVAILABLE')

      let content = input.text
      let runId: string | undefined
      if (input.draftRunId) {
        const takeoverActive = conversation.control_mode === 'human_takeover'
          && conversation.human_takeover_until !== null
          && new Date(conversation.human_takeover_until).getTime() > Date.now()
        if (conversation.control_mode !== 'shadow' || takeoverActive) {
          throw new ApiError(409, 'DRAFT_NOT_ALLOWED_IN_CURRENT_MODE')
        }
        const { data: run, error: runError } = await client
          .from('automation_runs')
          .select('status, result, conversation_id')
          .eq('organization_id', input.organizationId)
          .eq('id', input.draftRunId)
          .maybeSingle()
        if (runError || !run || run.status !== 'draft'
          || run.conversation_id !== input.conversationId) {
          throw new ApiError(409, 'DRAFT_NOT_FOUND')
        }
        const result = run.result as Record<string, unknown>
        if (typeof result.draft !== 'string' || !result.draft.trim()) {
          throw new ApiError(409, 'DRAFT_CONTENT_MISSING')
        }
        content = input.text ?? result.draft
        runId = input.draftRunId
      }
      if (!content) throw new ApiError(400, 'MESSAGE_CONTENT_REQUIRED')

      await assertWithinQuota(client, input.organizationId)
      if (runId) {
        const approval = await client.rpc('approve_shadow_draft', {
          p_org_id: input.organizationId,
          p_run_id: runId,
        })
        if (approval.error) throw new ApiError(409, 'DRAFT_APPROVAL_FAILED')
        await client.rpc('transition_automation_run', {
          p_org_id: input.organizationId,
          p_run_id: runId,
          p_status: 'running',
          p_result: {},
        })
      }

      try {
        const sent = await createWhatsAppCloudClient().sendText(
          conversation.external_contact_id,
          content,
        )
        const appended = await client.rpc('append_outbound_message', {
          p_org_id: input.organizationId,
          p_conversation_id: input.conversationId,
          p_content: content,
          p_external_message_id: sent.messageId,
          p_metadata: { delivery_status: sent.mode === 'live' ? 'sent' : 'mock' },
        })
        if (appended.error) throw new ApiError(503, 'OUTBOUND_MESSAGE_PERSIST_FAILED')
        if (runId) {
          const completed = await client.rpc('transition_automation_run', {
            p_org_id: input.organizationId,
            p_run_id: runId,
            p_status: 'completed',
            p_result: { externalMessageId: sent.messageId },
          })
          if (completed.error) throw new ApiError(503, 'DRAFT_COMPLETION_FAILED')
        }
        return sent
      } catch (error) {
        if (runId) {
          await client.rpc('transition_automation_run', {
            p_org_id: input.organizationId,
            p_run_id: runId,
            p_status: 'failed',
            p_result: { error: 'OUTBOUND_SEND_FAILED' },
          })
        }
        if (error instanceof ApiError) throw error
        throw new ApiError(503, 'WHATSAPP_SEND_FAILED')
      }
    },
    async sendExecutiveBriefTest(input) {
      const client = getServiceClient()
      const { data: config, error: configError } = await client
        .from('executive_brief_configs')
        .select('owner_phone, format, dialect')
        .eq('organization_id', input.organizationId)
        .eq('is_active', true)
        .maybeSingle()
      if (configError) throw new ApiError(503, 'EXECUTIVE_BRIEF_CONFIG_LOAD_FAILED')
      if (!config) throw new ApiError(404, 'EXECUTIVE_BRIEF_CONFIG_NOT_FOUND')
      const date = new Date().toISOString().slice(0, 10)
      const [{ data: metricRows, error: metricError }, { data: subscription, error: planError },
        { data: organization, error: organizationError }] = await Promise.all([
        client.from('roi_metrics_daily')
          .select('metric_date, hours_saved, carts_recovered, appointments_booked, deals_won, estimated_revenue_usd')
          .eq('organization_id', input.organizationId).eq('metric_date', date),
        client.from('billing_subscriptions').select('plan_code')
          .eq('organization_id', input.organizationId).eq('status', 'active')
          .order('updated_at', { ascending: false }).limit(1).maybeSingle(),
        client.from('organizations').select('name').eq('id', input.organizationId).single(),
      ])
      if (metricError || planError || organizationError) {
        throw new ApiError(503, 'EXECUTIVE_BRIEF_DATA_LOAD_FAILED')
      }
      const plan = SUBSCRIPTION_PLANS.find((item) => item.id === subscription?.plan_code)
      if (!plan) throw new ApiError(409, 'EXECUTIVE_BRIEF_PLAN_PRICE_UNAVAILABLE')
      const metrics = aggregateRoiMetrics({
        metrics: (metricRows ?? []).map((row) => ({
          metricDate: row.metric_date,
          hoursSaved: Number(row.hours_saved),
          cartsRecovered: Number(row.carts_recovered),
          appointmentsBooked: Number(row.appointments_booked),
          dealsWon: Number(row.deals_won),
          estimatedRevenueUsd: Number(row.estimated_revenue_usd),
        })),
        range: 'today',
        planPriceUsd: plan.monthlyUsd,
      })
      const brief = generateExecutiveBrief({
        organizationName: organization.name,
        dialect: config.dialect ?? 'msa',
        metrics,
        date,
      })
      const audio = config.format === 'voice'
        ? await synthesizeExecutiveBrief(brief.voiceScript, config.dialect ?? 'msa')
        : null
      const result = audio?.mode === 'live' && audio.audio
        ? await createWhatsAppCloudClient().sendAudio(config.owner_phone, audio.audio, audio.mimeType)
        : await createWhatsAppCloudClient().sendText(config.owner_phone, brief.summaryText)
      const { error: logError } = await client.rpc('record_executive_brief', {
        p_org_id: input.organizationId,
        p_brief_date: date,
        p_format: config.format,
        p_summary: brief.summaryText,
        p_audio_meta: audio
          ? { mode: audio.mode, provider: audio.provider, mimeType: audio.mimeType, test: true }
          : { test: true },
        p_delivery_status: result.mode === 'live' ? 'test_live' : 'test_mock',
      })
      if (logError) throw new ApiError(503, 'EXECUTIVE_BRIEF_LOG_FAILED')
      return { mode: result.mode, format: config.format }
    },
    async createCheckout(input) {
      if (!input.email) throw new ApiError(400, 'ACCOUNT_EMAIL_REQUIRED')
      const adapter = getBillingProvider(input.provider)
      try {
        return await adapter.createCheckout({
          organizationId: input.organizationId,
          planCode: input.productType === 'subscription'
            ? input.productId
            : input.productId,
          customerEmail: input.email,
          successUrl: input.successUrl,
          productType: input.productType,
          productId: input.productId,
        })
      } catch {
        throw new ApiError(503, 'CHECKOUT_PROVIDER_UNAVAILABLE')
      }
    },
    async createCommercePaymentLink(input) {
      const client = getServiceClient()
      const { data: document, error: documentError } = await client
        .from('commerce_documents')
        .select('id, organization_id, doc_type, doc_number, currency, total_minor, status, due_at')
        .eq('organization_id', input.organizationId)
        .eq('id', input.documentId)
        .maybeSingle()
      if (documentError) throw new ApiError(503, 'COMMERCE_DOCUMENT_LOAD_FAILED')
      if (!document) throw new ApiError(404, 'COMMERCE_DOCUMENT_NOT_FOUND')
      if (document.status !== 'draft' && document.status !== 'sent') {
        throw new ApiError(409, 'COMMERCE_DOCUMENT_NOT_PAYABLE')
      }
      const amountMinor = Number(document.total_minor)
      if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0
        || typeof document.currency !== 'string' || !document.currency.trim()) {
        throw new ApiError(409, 'COMMERCE_DOCUMENT_TOTAL_INVALID')
      }
      if (document.due_at && new Date(document.due_at).getTime() <= Date.now()) {
        throw new ApiError(409, 'COMMERCE_DOCUMENT_EXPIRED')
      }

      const paymentLinkId = randomUUID()
      let payment
      try {
        payment = await getPaymentProvider(input.provider).createPaymentLink({
          amountMinor,
          currency: document.currency,
          description: `${document.doc_type} ${document.doc_number}`.slice(0, 240),
          successUrl: input.successUrl,
          ...(input.customerEmail === undefined ? {} : { customerEmail: input.customerEmail }),
          metadata: {
            organization_id: input.organizationId,
            document_id: document.id,
            payment_link_id: paymentLinkId,
          },
        })
      } catch {
        throw new ApiError(503, 'PAYMENT_PROVIDER_UNAVAILABLE')
      }
      const { error: persistError } = await client.rpc('create_payment_link', {
        p_org_id: input.organizationId,
        p_id: paymentLinkId,
        p_commerce_document_id: document.id,
        p_provider: input.provider,
        p_external_payment_id: payment.paymentId,
        p_checkout_url: payment.url,
        p_amount_minor: amountMinor,
        p_currency: document.currency,
        p_status: 'pending',
        p_idempotency_key: paymentLinkId,
        p_expires_at: document.due_at,
      })
      if (persistError) throw new ApiError(503, 'PAYMENT_LINK_PERSIST_FAILED')
      return {
        paymentLinkId,
        checkoutUrl: payment.url,
        mode: payment.mode,
      }
    },
    async handleCommercePaymentWebhook(provider, rawBody, headers) {
      if (!isPaymentProvider(provider)) throw new ApiError(404, 'UNSUPPORTED_PAYMENT_PROVIDER')
      const adapter = getPaymentProvider(provider)
      if (!adapter.verifyWebhook(rawBody, headers)) {
        throw new ApiError(401, 'INVALID_PAYMENT_WEBHOOK_SIGNATURE')
      }
      let payload: unknown
      try {
        payload = JSON.parse(rawBody) as unknown
      } catch {
        throw new ApiError(400, 'INVALID_PAYMENT_WEBHOOK_PAYLOAD')
      }
      let event
      try {
        event = adapter.normalizeWebhook(payload)
      } catch {
        throw new ApiError(400, 'INVALID_PAYMENT_WEBHOOK_EVENT')
      }
      if (event.provider !== provider || !event.eventId.trim() || !event.externalPaymentId.trim()) {
        throw new ApiError(400, 'INVALID_PAYMENT_WEBHOOK_EVENT')
      }

      const client = getServiceClient()
      let linkQuery = client.from('payment_links')
        .select('id, organization_id, document_id, provider, external_payment_id, amount_minor, currency, status')
        .eq('provider', provider)
      if (event.paymentLinkId) {
        // The provider-signed metadata ID is authoritative; Stripe reports a payment_intent ID
        // that differs from the checkout-session ID stored at creation time.
        if (!isUuid(event.paymentLinkId)) throw new ApiError(400, 'INVALID_PAYMENT_LINK_REFERENCE')
        linkQuery = linkQuery.eq('id', event.paymentLinkId)
      } else {
        linkQuery = linkQuery.eq('external_payment_id', event.externalPaymentId)
      }
      if (event.documentId) {
        if (!isUuid(event.documentId)) throw new ApiError(400, 'INVALID_COMMERCE_DOCUMENT_REFERENCE')
        linkQuery = linkQuery.eq('document_id', event.documentId)
      }
      const { data: link, error: linkError } = await linkQuery.maybeSingle()
      if (linkError) throw new ApiError(503, 'PAYMENT_LINK_LOOKUP_FAILED')
      if (!link) throw new ApiError(404, 'PAYMENT_LINK_NOT_FOUND')
      if ((event.amountMinor !== null && event.amountMinor !== Number(link.amount_minor))
        || (event.currency !== null && event.currency.toUpperCase() !== link.currency.toUpperCase())) {
        throw new ApiError(409, 'PAYMENT_AMOUNT_CURRENCY_MISMATCH')
      }

      const { data: existingEvent, error: existingError } = await client
        .from('payment_webhook_events').select('id, organization_id, payment_link_id')
        .eq('provider', provider).eq('external_event_id', event.eventId).maybeSingle()
      if (existingError) throw new ApiError(503, 'PAYMENT_EVENT_LOOKUP_FAILED')
      if (existingEvent) {
        if (existingEvent.organization_id !== link.organization_id
          || existingEvent.payment_link_id !== link.id) {
          throw new ApiError(409, 'PAYMENT_EVENT_IDEMPOTENCY_CONFLICT')
        }
        return { eventId: event.eventId, duplicate: true }
      }

      const eventPayload = event.originalPayload
      const rpcName = event.status === 'succeeded'
        ? 'mark_payment_link_paid_and_win_deal'
        : 'record_payment_webhook_event'
      const rpcArgs = event.status === 'succeeded'
        ? {
          p_org_id: link.organization_id,
          p_payment_link_id: link.id,
          p_provider: provider,
          p_external_event_id: event.eventId,
          p_payload: eventPayload,
        }
        : {
          p_org_id: link.organization_id,
          p_payment_link_id: link.id,
          p_provider: provider,
          p_external_event_id: event.eventId,
          p_event_type: event.status,
          p_payload: eventPayload,
        }
      const { error: persistError } = await client.rpc(rpcName, rpcArgs)
      if (persistError) {
        if (/IDEMPOTENCY_CONFLICT/i.test(persistError.message)) {
          throw new ApiError(409, 'PAYMENT_EVENT_IDEMPOTENCY_CONFLICT')
        }
        throw new ApiError(503, 'PAYMENT_EVENT_PERSIST_FAILED')
      }
      return { eventId: event.eventId, duplicate: false }
    },
    verifyTriggerChallenge(provider, url) {
      if (provider !== 'instagram' && provider !== 'meta_leads') return null
      return verifyHubChallenge(url, process.env.META_WEBHOOK_VERIFY_TOKEN)
    },
    async handleTriggerWebhook(input) {
      const client = getServiceClient()
      const handler = createTriggerWebhookHandler({
        async findConnection(provider, webhookKey) {
          const { data, error } = await client
            .from('integration_connections')
            .select('id, organization_id, status, secret_id, last_schema_snapshot, config')
            .eq('provider', provider)
            .eq('webhook_key', webhookKey)
            .maybeSingle()
          if (error) throw new ApiError(503, 'INTEGRATION_LOOKUP_FAILED')
          if (!data) return null
          const status = data.status === 'paused' || data.status === 'error' ? data.status : 'active'
          return {
            id: data.id as string,
            organizationId: data.organization_id as string,
            status,
            secret: await loadVaultSecret(client, data.organization_id as string, data.secret_id as string | null),
            lastSchemaSnapshot: asRecord(data.last_schema_snapshot) as SchemaSnapshot,
            config: asRecord(data.config),
          }
        },
        async recordSnapshot(organizationId, connectionId, snapshot) {
          const { error } = await client.rpc('record_connection_schema_snapshot', {
            p_org_id: organizationId, p_connection_id: connectionId, p_snapshot: snapshot,
          })
          if (error) throw new ApiError(503, 'SCHEMA_SNAPSHOT_PERSIST_FAILED')
        },
        async logIncident({ organizationId, connectionId, eventKey, incident }) {
          const { error } = await client.rpc('log_webhook_drift_incident', {
            p_org_id: organizationId,
            p_connection_id: connectionId,
            p_event_key: eventKey,
            p_incident_type: incident.incidentType,
            p_status_code: incident.statusCode,
            p_diagnosis_ar: incident.diagnosisAr,
            p_original_payload_sample: incident.originalPayloadSample,
            p_proposed_patch: incident.proposedPatch,
            p_retry_count: incident.retryCount,
            p_status: incident.status,
          })
          if (error) throw new ApiError(503, 'WATCHDOG_INCIDENT_PERSIST_FAILED')
        },
        dispatch: (event) => dispatchIncomingWebhook(event).then(() => undefined),
      })
      return handler(input)
    },
    autoFixWatchdogIncident(input) {
      return autoFixWatchdogIncident(getUserClient(input.accessToken), input)
    },
    async testCustomIntegration(input) {
      const client = getServiceClient()
      return testCustomIntegration({
        async loadConnection(organizationId, connectionId) {
          const { data, error } = await client
            .from('integration_connections')
            .select('provider, config, secret_id')
            .eq('organization_id', organizationId)
            .eq('id', connectionId)
            .maybeSingle()
          if (error) throw new ApiError(503, 'INTEGRATION_LOOKUP_FAILED')
          if (!data) return null
          return {
            provider: data.provider as string,
            config: asRecord(data.config),
            secret: await loadVaultSecret(client, organizationId, data.secret_id as string | null),
          }
        },
      }, input)
    },
    async createCommerceDocument({ accessToken, request }) {
      const client = getUserClient(accessToken)
      return createCommerceDocument({
        client,
        async loadBranding(organizationId, branchId) {
          const [organization, branch] = await Promise.all([
            client.from('organizations').select('name').eq('id', organizationId).maybeSingle(),
            branchId
              ? client.from('branches').select('name, tax_number')
                .eq('organization_id', organizationId).eq('id', branchId).maybeSingle()
              : Promise.resolve({ data: null, error: null }),
          ])
          if (organization.error || branch.error) throw new ApiError(503, 'COMMERCE_BRANDING_LOAD_FAILED')
          if (branchId && !branch.data) throw new ApiError(404, 'REFERENCE_NOT_FOUND')
          return {
            organizationName: (organization.data?.name as string | undefined) ?? 'Command System',
            branchName: (branch.data?.name as string | undefined) ?? null,
            taxNumber: (branch.data?.tax_number as string | null | undefined) ?? null,
          }
        },
      }, request)
    },
    async scheduleBroadcast({ accessToken, organizationId, campaignId }) {
      const client = getUserClient(accessToken)
      return scheduleBroadcastCampaign({
        loadCampaign: (orgId, id) => loadBroadcastCampaign(client, orgId, id),
        loadContacts: (orgId) => loadAudienceContacts(client, orgId),
        async stageRecipients(orgId, id, items) {
          const { data, error } = await client.rpc('stage_broadcast_recipients', {
            p_org_id: orgId, p_campaign_id: id, p_recipients: items,
          })
          if (error) throw new ApiError(503, 'BROADCAST_STAGING_FAILED')
          return typeof data === 'number' ? data : 0
        },
        async markScheduled(orgId, id, stats) {
          const { error } = await client.rpc('set_broadcast_campaign_status', {
            p_org_id: orgId, p_campaign_id: id, p_status: 'scheduled', p_stats: stats,
          })
          if (error) throw new ApiError(503, 'BROADCAST_STATUS_UPDATE_FAILED')
        },
        dispatch: (orgId, id) => dispatchSmartBroadcast({ organizationId: orgId, campaignId: id }),
        now: () => new Date(),
      }, { organizationId, campaignId })
    },
    async runSandbox(input) {
      try {
        return await createSandboxRunner().run({
          source: input.source,
          language: input.language,
          ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
        })
      } catch {
        throw new ApiError(503, 'SANDBOX_RUN_FAILED')
      }
    },
    async persistKnowledgeSource(input) {
      const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL
      const anonKey = process.env.VITE_SUPABASE_ANON_KEY
      if (!url || !anonKey) throw new ApiError(503, 'SUPABASE_SERVER_CONFIGURATION_REQUIRED')
      const client = createClient(url, anonKey, {
        global: { headers: { Authorization: `Bearer ${input.accessToken}` } },
        auth: { autoRefreshToken: false, persistSession: false },
      })
      const storedUrl = new URL(input.sourceUrl)
      storedUrl.search = ''
      storedUrl.hash = ''
      const registered = await client.rpc('register_knowledge_source', {
        p_org_id: input.organizationId,
        p_source_type: input.sourceType,
        p_title: input.title.slice(0, 240),
        p_source_url: storedUrl.toString(),
        p_file_meta: { facts: input.facts },
      })
      if (registered.error || typeof registered.data !== 'string') {
        throw new ApiError(503, 'KNOWLEDGE_SOURCE_REGISTER_FAILED')
      }
      const completed = await client.rpc('complete_knowledge_source', {
        p_org_id: input.organizationId,
        p_source_id: registered.data,
        p_status: 'ready',
        p_items: input.extractedItems,
        p_summary: JSON.stringify({ summary: input.summary, facts: input.facts }),
      })
      if (completed.error) throw new ApiError(503, 'KNOWLEDGE_SOURCE_COMPLETE_FAILED')
      return { sourceId: registered.data }
    },
    fetchOnboardingPage(url, sourceType) {
      return fetchOnboardingUrl(url, sourceType)
    },
  }
}

function getCreemMetadata(payload: Record<string, unknown>): Record<string, unknown> {
  const data = payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
    ? payload.data as Record<string, unknown>
    : payload
  const metadata = data.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata)
    ? data.metadata
    : {}
  return metadata as Record<string, unknown>
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function isPaymentProvider(
  value: string,
): value is 'moyasar' | 'tap' | 'stripe' | 'paymob' {
  return value === 'moyasar' || value === 'tap' || value === 'stripe' || value === 'paymob'
}

async function assertWithinQuota(client: SupabaseClient, organizationId: string): Promise<void> {
  const { data, error } = await client
    .from('organization_usage_limits')
    .select('monthly_token_limit, monthly_budget_usd, current_period_tokens, current_period_cost_usd, hard_stop_enabled')
    .eq('organization_id', organizationId)
    .maybeSingle()
  if (error || !data) throw new ApiError(503, 'USAGE_LIMITS_UNAVAILABLE')
  if (data.hard_stop_enabled && (
    Number(data.current_period_tokens) >= Number(data.monthly_token_limit)
    || Number(data.current_period_cost_usd) >= Number(data.monthly_budget_usd)
  )) throw new ApiError(402, 'QUOTA_EXCEEDED')
}
