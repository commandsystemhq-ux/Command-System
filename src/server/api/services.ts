import { createClient, type SupabaseClient } from '@supabase/supabase-js'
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
import { fetchOnboardingUrl } from '../onboarding/urlFetcher'
import { generateExecutiveBrief } from '../../lib/analytics/executiveBrief'
import { aggregateRoiMetrics } from '../../lib/analytics/roiTracker'
import { synthesizeExecutiveBrief } from '../analytics/briefTts'
import { SUBSCRIPTION_PLANS } from '../../lib/billing/plans'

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
