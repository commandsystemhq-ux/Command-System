import {
  buildBroadcastPlan,
  parseSegmentFilter,
  type AudienceContact,
} from '../../lib/commerce/smartBroadcasts'
import { ApiError } from '../api/errors'

export interface BroadcastCampaignRow {
  id: string
  name: string
  segmentFilter: unknown
  templateBody: string
  quietHoursStart: string | null
  quietHoursEnd: string | null
  timezone: string
  maxPerMinute: number
  status: string
  scheduledFor: string | null
}

export interface StagedRecipientInput {
  record_id: string
  phone: string
  rendered_body: string
  scheduled_for: string | null
  status: 'pending' | 'skipped_opt_out' | 'deferred_quiet_hours'
}

export interface BroadcastScheduleDeps {
  loadCampaign(organizationId: string, campaignId: string): Promise<BroadcastCampaignRow | null>
  loadContacts(organizationId: string): Promise<AudienceContact[]>
  stageRecipients(organizationId: string, campaignId: string, items: StagedRecipientInput[]): Promise<number>
  markScheduled(organizationId: string, campaignId: string, stats: Record<string, unknown>): Promise<void>
  dispatch(organizationId: string, campaignId: string): Promise<'trigger' | 'local'>
  now(): Date
}

const STAGE_CHUNK = 500

export async function scheduleBroadcastCampaign(
  deps: BroadcastScheduleDeps,
  input: { organizationId: string; campaignId: string },
): Promise<{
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
}> {
  const campaign = await deps.loadCampaign(input.organizationId, input.campaignId)
  if (!campaign) throw new ApiError(404, 'CAMPAIGN_NOT_FOUND')
  if (campaign.status !== 'draft') throw new ApiError(409, 'CAMPAIGN_NOT_SCHEDULABLE')

  const now = deps.now()
  const requestedStart = campaign.scheduledFor ? new Date(campaign.scheduledFor) : now
  const startAt = Number.isNaN(requestedStart.getTime()) || requestedStart < now ? now : requestedStart
  const contacts = await deps.loadContacts(input.organizationId)

  let plan
  try {
    plan = buildBroadcastPlan({
      contacts,
      filter: parseSegmentFilter(campaign.segmentFilter),
      templateBody: campaign.templateBody,
      quietHoursStart: campaign.quietHoursStart,
      quietHoursEnd: campaign.quietHoursEnd,
      timezone: campaign.timezone,
      maxPerMinute: campaign.maxPerMinute,
      startAt,
      seed: campaign.id,
      variablesFor: (contact) => ({
        ...contact.fields,
        ...(contact.name ? { name: contact.name } : {}),
        ...(contact.branchCode && !contact.fields.branch ? { branch: contact.branchCode } : {}),
      }),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (/INVALID_TIMEZONE|INVALID_RATE_LIMIT/.test(message)) throw new ApiError(422, 'CAMPAIGN_SETTINGS_INVALID')
    throw error
  }

  const sendable = plan.recipients.filter((recipient) => recipient.status !== 'skipped_opt_out')
  if (sendable.length === 0) throw new ApiError(409, 'NO_ELIGIBLE_RECIPIENTS')

  const items: StagedRecipientInput[] = plan.recipients.map((recipient) => ({
    record_id: recipient.recordId,
    phone: recipient.phone,
    rendered_body: recipient.renderedBody,
    scheduled_for: recipient.scheduledFor ? recipient.scheduledFor.toISOString() : null,
    status: recipient.status,
  }))
  for (let index = 0; index < items.length; index += STAGE_CHUNK) {
    await deps.stageRecipients(input.organizationId, campaign.id, items.slice(index, index + STAGE_CHUNK))
  }
  const stats = {
    audience: plan.stats.audience,
    eligible: plan.stats.eligible,
    optedOut: plan.stats.optedOut,
    deferredQuietHours: plan.stats.deferredQuietHours,
    estimatedMinutes: plan.stats.estimatedMinutes,
  }
  await deps.markScheduled(input.organizationId, campaign.id, {
    ...stats,
    withoutPhone: plan.stats.withoutPhone,
    firstSendAt: plan.stats.firstSendAt ? plan.stats.firstSendAt.toISOString() : null,
    lastSendAt: plan.stats.lastSendAt ? plan.stats.lastSendAt.toISOString() : null,
  })
  const dispatched = await deps.dispatch(input.organizationId, campaign.id)
  return { campaignId: campaign.id, scheduled: sendable.length, stats, dispatched }
}
