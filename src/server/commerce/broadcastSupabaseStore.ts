import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { createWhatsAppCloudClient } from '../whatsapp/cloudClient'
import type { AudienceContact, LeadTemperature } from '../../lib/commerce/smartBroadcasts'
import type { BroadcastCampaignRow } from './broadcastScheduler'
import type { BroadcastRunnerDeps, RunnerCampaign, RunnerRecipient } from './broadcastRunner'

const MAX_CONTACTS = 5_000

const crmRowSchema = z.object({
  id: z.string().uuid(),
  stage: z.string().nullable(),
  data: z.record(z.string(), z.unknown()).nullable(),
})

const conversationRowSchema = z.object({
  crm_record_id: z.string().uuid().nullable(),
  lead_temperature: z.enum(['hot', 'warm', 'cold']).nullable(),
})

function text(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

function tagsOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(text).filter((tag): tag is string => tag !== null)
  const single = text(value)
  return single ? single.split(/[,،]/).map((tag) => tag.trim()).filter(Boolean) : []
}

/** Opt-out is explicit in the CRM record: `opted_out: true` or `marketing_opt_in: false`. */
export function isRecordOptedOut(data: Record<string, unknown> | null): boolean {
  if (!data) return false
  return data.opted_out === true || data.marketing_opt_in === false
}

export function mapCrmRecordToContact(
  row: z.infer<typeof crmRowSchema>,
  leadTemperature: LeadTemperature | null,
): AudienceContact {
  const data = row.data ?? {}
  const fields: Record<string, string> = {}
  for (const [key, value] of Object.entries(data)) {
    const asText = text(value)
    if (asText && key !== 'phone' && key !== 'email') fields[key] = asText
  }
  return {
    recordId: row.id,
    name: text(data.name) ?? text(data.title) ?? text(data.contactName),
    phone: text(data.phone),
    stage: row.stage,
    leadTemperature,
    dialect: text(data.dialect),
    branchCode: text(data.branch) ?? text(data.branch_code),
    tags: tagsOf(data.tags),
    optedOut: isRecordOptedOut(data),
    fields,
  }
}

/** Reads through the caller's client so RLS limits the audience to the caller's organization. */
export async function loadAudienceContacts(
  client: SupabaseClient,
  organizationId: string,
): Promise<AudienceContact[]> {
  const [records, conversations] = await Promise.all([
    client.from('crm_records').select('id, stage, data')
      .eq('organization_id', organizationId).limit(MAX_CONTACTS),
    client.from('conversations').select('crm_record_id, lead_temperature')
      .eq('organization_id', organizationId).not('crm_record_id', 'is', null).limit(MAX_CONTACTS),
  ])
  if (records.error || conversations.error) throw new Error('BROADCAST_AUDIENCE_LOAD_FAILED')
  const temperatures = new Map<string, LeadTemperature>()
  for (const row of conversationRowSchema.array().parse(conversations.data)) {
    if (row.crm_record_id && row.lead_temperature) temperatures.set(row.crm_record_id, row.lead_temperature)
  }
  return crmRowSchema.array().parse(records.data)
    .map((row) => mapCrmRecordToContact(row, temperatures.get(row.id) ?? null))
}

const campaignRowSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  segment_filter: z.unknown(),
  template_body: z.string(),
  quiet_hours_start: z.string().nullable(),
  quiet_hours_end: z.string().nullable(),
  timezone: z.string(),
  max_per_minute: z.number(),
  status: z.string(),
  scheduled_for: z.string().nullable(),
})

export async function loadBroadcastCampaign(
  client: SupabaseClient,
  organizationId: string,
  campaignId: string,
): Promise<BroadcastCampaignRow | null> {
  const { data, error } = await client.from('broadcast_campaigns')
    .select('id, name, segment_filter, template_body, quiet_hours_start, quiet_hours_end, timezone, max_per_minute, status, scheduled_for')
    .eq('organization_id', organizationId).eq('id', campaignId).maybeSingle()
  if (error) throw new Error('BROADCAST_CAMPAIGN_LOAD_FAILED')
  if (!data) return null
  const row = campaignRowSchema.parse(data)
  return {
    id: row.id,
    name: row.name,
    segmentFilter: row.segment_filter,
    templateBody: row.template_body,
    quietHoursStart: row.quiet_hours_start,
    quietHoursEnd: row.quiet_hours_end,
    timezone: row.timezone,
    maxPerMinute: row.max_per_minute,
    status: row.status,
    scheduledFor: row.scheduled_for,
  }
}

const activeCampaignSchema = campaignRowSchema.extend({
  organization_id: z.string().uuid(),
  status: z.enum(['scheduled', 'running']),
})

const recipientSchema = z.object({
  id: z.string().uuid(),
  record_id: z.string().uuid(),
  phone: z.string(),
  rendered_body: z.string(),
  scheduled_for: z.string().nullable(),
  status: z.enum(['pending', 'deferred_quiet_hours']),
})

/** Worker-side store; `client` must be a service-role client (RPCs allow service_role). */
export function createBroadcastRunnerDeps(client: SupabaseClient): BroadcastRunnerDeps {
  const whatsapp = createWhatsAppCloudClient()
  const templateName = process.env.BROADCAST_TEMPLATE_NAME
  return {
    async loadActiveCampaigns(scope) {
      let query = client.from('broadcast_campaigns')
        .select('id, organization_id, name, segment_filter, template_body, quiet_hours_start, quiet_hours_end, timezone, max_per_minute, status, scheduled_for')
        .in('status', ['scheduled', 'running'])
      if (scope.organizationId) query = query.eq('organization_id', scope.organizationId)
      if (scope.campaignId) query = query.eq('id', scope.campaignId)
      const { data, error } = await query.limit(50)
      if (error) throw new Error('BROADCAST_ACTIVE_CAMPAIGNS_LOAD_FAILED')
      return activeCampaignSchema.array().parse(data).map((row): RunnerCampaign => ({
        id: row.id,
        organizationId: row.organization_id,
        status: row.status,
        timezone: row.timezone,
        quietHoursStart: row.quiet_hours_start,
        quietHoursEnd: row.quiet_hours_end,
        maxPerMinute: row.max_per_minute,
      }))
    },
    async loadDueRecipients(campaign, now, limit) {
      const { data, error } = await client.from('broadcast_recipients')
        .select('id, record_id, phone, rendered_body, scheduled_for, status')
        .eq('organization_id', campaign.organizationId).eq('campaign_id', campaign.id)
        .in('status', ['pending', 'deferred_quiet_hours'])
        .lte('scheduled_for', now.toISOString())
        .order('scheduled_for', { ascending: true }).limit(limit)
      if (error) throw new Error('BROADCAST_RECIPIENTS_LOAD_FAILED')
      return recipientSchema.array().parse(data).map((row): RunnerRecipient => ({
        id: row.id,
        recordId: row.record_id,
        phone: row.phone,
        renderedBody: row.rendered_body,
        scheduledFor: row.scheduled_for ? new Date(row.scheduled_for) : null,
        status: row.status,
      }))
    },
    async countSentSince(campaign, since) {
      const { count, error } = await client.from('broadcast_recipients')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', campaign.organizationId).eq('campaign_id', campaign.id)
        .eq('status', 'sent').gte('sent_at', since.toISOString())
      if (error) throw new Error('BROADCAST_SENT_COUNT_FAILED')
      return count ?? 0
    },
    async isOptedOut(organizationId, recordId) {
      const { data, error } = await client.from('crm_records').select('data')
        .eq('organization_id', organizationId).eq('id', recordId).maybeSingle()
      if (error) throw new Error('BROADCAST_OPT_OUT_CHECK_FAILED')
      // A deleted record can no longer be messaged.
      return !data || isRecordOptedOut((data.data ?? null) as Record<string, unknown> | null)
    },
    async markRunning(campaign) {
      const { error } = await client.rpc('set_broadcast_campaign_status', {
        p_org_id: campaign.organizationId,
        p_campaign_id: campaign.id,
        p_status: 'running',
        p_stats: null,
      })
      if (error) throw new Error('BROADCAST_STATUS_UPDATE_FAILED')
    },
    async send(_campaign, phone, body) {
      const result = templateName
        ? await whatsapp.sendTemplate(phone, templateName, process.env.BROADCAST_TEMPLATE_LANGUAGE ?? 'ar', [{
          type: 'body',
          parameters: [{ type: 'text', text: body.slice(0, 1000) }],
        }])
        : await whatsapp.sendText(phone, body)
      return { mode: result.mode }
    },
    async record(input) {
      const { error } = await client.rpc('record_broadcast_delivery', {
        p_org_id: input.campaign.organizationId,
        p_recipient_id: input.recipientId,
        p_status: input.status,
        p_error: input.error ?? null,
        p_scheduled_for: input.scheduledFor ? input.scheduledFor.toISOString() : null,
      })
      if (error) throw new Error('BROADCAST_DELIVERY_RECORD_FAILED')
    },
  }
}
