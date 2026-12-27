import {
  isInQuietHours,
  nextAllowedTime,
  pickDueBatch,
} from '../../lib/commerce/smartBroadcasts'

export interface RunnerCampaign {
  id: string
  organizationId: string
  status: 'scheduled' | 'running'
  timezone: string
  quietHoursStart: string | null
  quietHoursEnd: string | null
  maxPerMinute: number
}

export interface RunnerRecipient {
  id: string
  recordId: string
  phone: string
  renderedBody: string
  scheduledFor: Date | null
  status: 'pending' | 'deferred_quiet_hours'
}

export type DeliveryStatus = 'sent' | 'failed' | 'skipped_opt_out' | 'deferred_quiet_hours'

export interface BroadcastRunnerDeps {
  loadActiveCampaigns(scope: { organizationId?: string; campaignId?: string }): Promise<RunnerCampaign[]>
  loadDueRecipients(campaign: RunnerCampaign, now: Date, limit: number): Promise<RunnerRecipient[]>
  countSentSince(campaign: RunnerCampaign, since: Date): Promise<number>
  isOptedOut(organizationId: string, recordId: string): Promise<boolean>
  markRunning(campaign: RunnerCampaign): Promise<void>
  send(campaign: RunnerCampaign, phone: string, body: string): Promise<{ mode: 'live' | 'mock' }>
  record(input: {
    campaign: RunnerCampaign
    recipientId: string
    status: DeliveryStatus
    error?: string
    scheduledFor?: Date
  }): Promise<void>
}

export interface BroadcastRunSummary {
  campaignId: string
  sent: number
  dryRun: number
  failed: number
  skippedOptOut: number
  deferred: number
}

const LOAD_LIMIT = 500

/** One worker tick: honors quiet hours, the per-minute cap, and opt-outs checked again at send time. */
export async function runBroadcastBatch(
  deps: BroadcastRunnerDeps,
  options: { now: Date; organizationId?: string; campaignId?: string },
): Promise<BroadcastRunSummary[]> {
  const summaries: BroadcastRunSummary[] = []
  const scope = {
    ...(options.organizationId ? { organizationId: options.organizationId } : {}),
    ...(options.campaignId ? { campaignId: options.campaignId } : {}),
  }
  for (const campaign of await deps.loadActiveCampaigns(scope)) {
    const summary: BroadcastRunSummary = {
      campaignId: campaign.id, sent: 0, dryRun: 0, failed: 0, skippedOptOut: 0, deferred: 0,
    }
    summaries.push(summary)
    if (campaign.status === 'scheduled') await deps.markRunning(campaign)

    const due = await deps.loadDueRecipients(campaign, options.now, LOAD_LIMIT)
    if (due.length === 0) continue
    const quiet = isInQuietHours(
      options.now, campaign.timezone, campaign.quietHoursStart, campaign.quietHoursEnd,
    )
    if (quiet) {
      const resumeAt = nextAllowedTime(
        options.now, campaign.timezone, campaign.quietHoursStart, campaign.quietHoursEnd,
      )
      for (const recipient of due.slice(0, campaign.maxPerMinute)) {
        await deps.record({
          campaign, recipientId: recipient.id, status: 'deferred_quiet_hours', scheduledFor: resumeAt,
        })
        summary.deferred += 1
      }
      continue
    }

    const alreadySent = await deps.countSentSince(campaign, new Date(options.now.getTime() - 60_000))
    const remaining = campaign.maxPerMinute - alreadySent
    if (remaining <= 0) continue
    const batch = pickDueBatch(due, options.now, {
      timezone: campaign.timezone,
      quietHoursStart: campaign.quietHoursStart,
      quietHoursEnd: campaign.quietHoursEnd,
      maxPerMinute: remaining,
    })
    for (const recipient of batch) {
      if (await deps.isOptedOut(campaign.organizationId, recipient.recordId)) {
        await deps.record({ campaign, recipientId: recipient.id, status: 'skipped_opt_out' })
        summary.skippedOptOut += 1
        continue
      }
      try {
        const result = await deps.send(campaign, recipient.phone, recipient.renderedBody)
        await deps.record({ campaign, recipientId: recipient.id, status: 'sent' })
        summary.sent += 1
        if (result.mode === 'mock') summary.dryRun += 1
      } catch (error) {
        await deps.record({
          campaign,
          recipientId: recipient.id,
          status: 'failed',
          error: error instanceof Error ? error.message.slice(0, 200) : 'SEND_FAILED',
        })
        summary.failed += 1
      }
    }
  }
  return summaries
}
