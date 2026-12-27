import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { createWhatsAppCloudClient } from '../whatsapp/cloudClient'
import type {
  ConversationSnapshot,
  WorkflowStore,
} from './workflowHandlers'
import type { AgentName } from '../../lib/agents/squad'

type JsonObject = Record<string, unknown>

function isAgentName(value: unknown): value is AgentName {
  return value === 'sales' || value === 'support' || value === 'booking' || value === 'followup'
}

function createServiceClient(): SupabaseClient {
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('SUPABASE_SERVICE_CONFIGURATION_REQUIRED')
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
}

export async function updateWhatsAppDeliveryStatus(input: {
  phoneNumberId: string
  messageId: string
  status: 'sent' | 'delivered' | 'read' | 'failed'
  timestamp: string
}): Promise<void> {
  const timestamp = Number(input.timestamp)
  if (!Number.isFinite(timestamp) || timestamp < 0) {
    throw new Error('INVALID_WHATSAPP_STATUS_TIMESTAMP')
  }
  const channel = await resolveWhatsAppChannel(input.phoneNumberId)
  await rpc(createServiceClient(), 'update_whatsapp_delivery_status', {
    p_org_id: channel.organizationId,
    p_external_message_id: input.messageId,
    p_status: input.status,
    p_status_timestamp: new Date(timestamp * 1_000).toISOString(),
  })
}

async function rpc<T>(
  client: SupabaseClient,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await client.rpc(name, args)
  if (error) throw new Error(`${name}:${error.message}`)
  return data as T
}

export function createSupabaseWorkflowStore(
  client: SupabaseClient = createServiceClient(),
): WorkflowStore {
  const cloud = createWhatsAppCloudClient()
  return {
    async ingestInbound(input): Promise<ConversationSnapshot> {
      const messageId = await rpc<string>(client, 'ingest_inbound_message', {
        p_org_id: input.organizationId,
        p_channel_id: input.channelId,
        p_external_contact_id: input.externalContactId,
        p_content: input.content,
        p_external_message_id: input.externalMessageId,
        p_contact_name: input.contactName ?? null,
      })
      const { data: message, error: messageError } = await client
        .from('messages')
        .select('conversation_id, created_at')
        .eq('id', messageId)
        .eq('organization_id', input.organizationId)
        .single()
      if (messageError) throw new Error(`message.lookup:${messageError.message}`)
      const { data: conversation, error: conversationError } = await client
        .from('conversations')
        .select('control_mode, human_takeover_until')
        .eq('id', message.conversation_id)
        .eq('organization_id', input.organizationId)
        .single()
      if (conversationError) throw new Error(`conversation.lookup:${conversationError.message}`)
      return {
        conversationId: message.conversation_id,
        messageId,
        controlMode: conversation.control_mode,
        humanTakeoverUntil: conversation.human_takeover_until,
        startedAt: message.created_at,
      }
    },
    async updateLeadScore(input) {
      await rpc(client, 'update_conversation_lead_score', {
        p_org_id: input.organizationId,
        p_conversation_id: input.conversationId,
        p_score: input.score,
        p_temperature: input.temperature,
        p_reasons: input.reasons,
      })
    },
    async setControlMode(input) {
      await rpc(client, 'switch_conversation_control_mode', {
        p_org_id: input.organizationId,
        p_conversation_id: input.conversationId,
        p_mode: input.mode,
        p_human_takeover_until: input.until,
      })
    },
    async ensureRule(organizationId, triggerType) {
      const { data, error } = await client
        .from('automation_rules')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('trigger_type', triggerType)
        .eq('enabled', true)
        .limit(1)
        .maybeSingle()
      if (error) throw new Error(`automation_rules.lookup:${error.message}`)
      if (data?.id) return data.id
      return rpc<string>(client, 'upsert_automation_rule', {
        p_org_id: organizationId,
        p_name: triggerType === 'no_reply' ? 'متابعة عدم الرد' : 'رسالة WhatsApp واردة',
        p_trigger_type: triggerType,
        p_action_type: triggerType === 'no_reply' ? 'send_whatsapp' : 'agent_reply',
        p_config: {},
        p_rule_id: null,
        p_enabled: true,
      })
    },
    createRun(input) {
      return rpc<string>(client, 'create_automation_run', {
        p_org_id: input.organizationId,
        p_rule_id: input.ruleId,
        p_trigger_event_id: input.triggerEventId,
        p_conversation_id: input.conversationId ?? null,
        p_status: input.status,
        p_result: input.result ?? {},
      })
    },
    async transitionRun(input) {
      await rpc(client, 'transition_automation_run', {
        p_org_id: input.organizationId,
        p_run_id: input.runId,
        p_status: input.status,
        p_result: input.result ?? {},
      })
    },
    async getFollowupState(input) {
      const [{ data: conversation, error: conversationError }, { data: run, error: runError }, { count, error: messageError }] =
        await Promise.all([
          client.from('conversations').select('control_mode')
            .eq('id', input.conversationId).eq('organization_id', input.organizationId).single(),
          client.from('automation_runs').select('status')
            .eq('id', input.runId).eq('organization_id', input.organizationId).single(),
          client.from('messages').select('id', { count: 'exact', head: true })
            .eq('conversation_id', input.conversationId).eq('organization_id', input.organizationId)
            .eq('direction', 'inbound').gt('created_at', input.since),
        ])
      if (conversationError) throw new Error(`conversation.lookup:${conversationError.message}`)
      if (runError) throw new Error(`automation_run.lookup:${runError.message}`)
      if (messageError) throw new Error(`message.lookup:${messageError.message}`)
      return {
        hasReplied: (count ?? 0) > 0,
        controlMode: conversation.control_mode,
        runPending: run.status === 'pending',
      }
    },
    async appendOutbound(input) {
      await rpc(client, 'append_outbound_message', {
        p_org_id: input.organizationId,
        p_conversation_id: input.conversationId,
        p_content: input.text,
        p_external_message_id: input.externalMessageId,
        p_metadata: {},
      })
    },
    async listOrganizationIds() {
      const { data, error } = await client.from('organizations').select('id')
      if (error) throw new Error(`organizations.list:${error.message}`)
      return data.map((organization) => organization.id)
    },
    expireHumanTakeovers(organizationId) {
      return rpc(client, 'expire_human_takeovers', { p_org_id: organizationId })
    },
    async getRules(organizationId, triggerType) {
      const { data, error } = await client
        .from('automation_rules')
        .select('id, action_type, config')
        .eq('organization_id', organizationId)
        .eq('trigger_type', triggerType)
        .eq('enabled', true)
      if (error) throw new Error(`automation_rules.list:${error.message}`)
      return data.map((rule) => ({
        id: rule.id,
        actionType: rule.action_type,
        config: rule.config as JsonObject,
      }))
    },
    async getEnabledAgents(organizationId) {
      const { data, error } = await client
        .from('automation_rules')
        .select('config')
        .eq('organization_id', organizationId)
        .eq('trigger_type', 'agent_config')
        .eq('enabled', true)
      if (error) throw new Error(`automation_rules.agents:${error.message}`)
      const disabled = new Set<AgentName>()
      const known: AgentName[] = ['sales', 'support', 'booking', 'followup']
      for (const row of data) {
        const config = row.config as JsonObject
        const agentId = config.agentId
        if (isAgentName(agentId) && config.enabled === false) {
          disabled.add(agentId)
        }
      }
      return known.filter((agent) => !disabled.has(agent))
    },
    async executeStageAction(input) {
      if (input.rule.actionType === 'append_crm_activity') {
        const body = typeof input.rule.config.body === 'string'
          ? input.rule.config.body
          : `تم تغيير مرحلة الفرصة عبر الأتمتة: ${input.recordId}`
        const activityId = await rpc<string>(client, 'append_crm_activity', {
          p_org_id: input.organizationId,
          p_record_id: input.recordId,
          p_body: body,
          p_metadata: { source: 'stage_change_automation' },
        })
        return { activityId }
      }
      if (input.rule.actionType === 'send_whatsapp') {
        const { data, error } = await client.from('crm_records')
          .select('data').eq('organization_id', input.organizationId).eq('id', input.recordId).single()
        if (error) throw new Error(`crm_record.lookup:${error.message}`)
        const recordData = data.data as JsonObject
        const phone = typeof recordData.phone === 'string' ? recordData.phone : null
        if (!phone) throw new Error('CRM_RECORD_PHONE_REQUIRED')
        const text = typeof input.rule.config.message === 'string'
          ? input.rule.config.message
          : 'مرحبًا، لدينا تحديث بخصوص طلبك.'
        const result = await cloud.sendText(phone, text)
        return { messageId: result.messageId }
      }
      throw new Error(`UNSUPPORTED_STAGE_ACTION:${input.rule.actionType}`)
    },
    async executeWebhookAction(input) {
      if (input.rule.actionType === 'record_billing_event') {
        const eventId = await rpc<string>(client, 'record_billing_event', {
          p_org_id: input.organizationId,
          p_provider: 'external_webhook',
          p_external_event_id: input.eventId,
          p_event_type: input.eventType,
          p_payload: input.payload,
        })
        return { billingEventId: eventId }
      }
      if (input.rule.actionType === 'append_crm_activity') {
        const recordId = input.payload.record_id
        if (typeof recordId !== 'string') throw new Error('WEBHOOK_RECORD_ID_REQUIRED')
        const activityId = await rpc<string>(client, 'append_crm_activity', {
          p_org_id: input.organizationId,
          p_record_id: recordId,
          p_body: `Webhook: ${input.eventType}`,
          p_metadata: { event_id: input.eventId },
        })
        return { activityId }
      }
      throw new Error(`UNSUPPORTED_WEBHOOK_ACTION:${input.rule.actionType}`)
    },
    async getRenewalReminders(organizationId, now) {
      const nextWeek = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString()
      const paymentReminderDate = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString()
      const [subscriptionResult, paymentResult] = await Promise.all([
        client.from('billing_subscriptions')
          .select('id, plan_code, period_end')
          .eq('organization_id', organizationId)
          .eq('status', 'active')
          .gte('period_end', now.toISOString())
          .lte('period_end', nextWeek),
        client.from('manual_payment_requests')
          .select('id, amount_usd, created_at')
          .eq('organization_id', organizationId)
          .eq('status', 'pending')
          .lte('created_at', paymentReminderDate),
      ])
      if (subscriptionResult.error) {
        throw new Error(`billing_subscriptions.reminders:${subscriptionResult.error.message}`)
      }
      if (paymentResult.error) {
        throw new Error(`manual_payment_requests.reminders:${paymentResult.error.message}`)
      }
      const reminders: Array<Record<string, unknown>> = []
      if (subscriptionResult.data.length === 0 && paymentResult.data.length === 0) return reminders
      const ruleId = await this.ensureRule(organizationId, 'cron')
      for (const subscription of subscriptionResult.data) {
        const runId = await this.createRun({
          organizationId,
          ruleId,
          triggerEventId: `renewal:${subscription.id}:${subscription.period_end}`,
          status: 'draft',
          result: {
            message: `تذكير: يتجدد اشتراك ${subscription.plan_code} في ${subscription.period_end}.`,
            subscriptionId: subscription.id,
            type: 'renewal_reminder',
          },
        })
        reminders.push({ runId, subscriptionId: subscription.id })
      }
      for (const payment of paymentResult.data) {
        const runId = await this.createRun({
          organizationId,
          ruleId,
          triggerEventId: `payment-reminder:${payment.id}:${now.toISOString().slice(0, 10)}`,
          status: 'draft',
          result: {
            message: `تذكير: طلب الدفع بمبلغ ${payment.amount_usd} USD ما زال بانتظار المراجعة.`,
            paymentRequestId: payment.id,
            type: 'payment_reminder',
          },
        })
        reminders.push({ runId, paymentRequestId: payment.id })
      }
      return reminders
    },
  }
}

export async function resolveWhatsAppChannel(phoneNumberId: string) {
  const client = createServiceClient()
  const { data, error } = await client.from('whatsapp_channels')
    .select('id, organization_id, config')
    .contains('config', { phone_number_id: phoneNumberId })
    .eq('enabled', true)
    .maybeSingle()
  if (error) throw new Error(`whatsapp_channel.lookup:${error.message}`)
  if (!data) throw new Error('WHATSAPP_CHANNEL_NOT_FOUND')
  return { channelId: data.id, organizationId: data.organization_id }
}

export function hasSupabaseServiceConfiguration(): boolean {
  return Boolean(
    (process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL)
    && process.env.SUPABASE_SERVICE_ROLE_KEY,
  )
}
