import { generateExecutiveBrief } from '../../lib/analytics/executiveBrief'
import { aggregateRoiMetrics, type DailyRoiMetric } from '../../lib/analytics/roiTracker'
import type { ExecutiveBriefAudio } from './briefTts'

export interface ExecutiveBriefConfig {
  organizationId: string
  ownerPhone: string
  scheduleTimeUtc: string
  format: 'text' | 'voice'
  dialect: string
}

export interface ExecutiveBriefRunDependencies {
  loadConfigs(): Promise<ExecutiveBriefConfig[]>
  loadMetrics(organizationId: string, metricDate: string): Promise<DailyRoiMetric[]>
  loadOrganizationName(organizationId: string): Promise<string>
  loadPlanPrice(organizationId: string): Promise<number>
  hasBrief(organizationId: string, date: string): Promise<boolean>
  synthesize(script: string, dialect: string): Promise<ExecutiveBriefAudio>
  sendText(to: string, text: string): Promise<'live' | 'mock'>
  sendAudio(to: string, bytes: Uint8Array, mimeType: string): Promise<'live' | 'mock'>
  record(input: {
    organizationId: string
    date: string
    format: 'text' | 'voice'
    summary: string
    audioMeta: Record<string, unknown>
    deliveryStatus: string
  }): Promise<void>
}

export interface ExecutiveBriefRunResult {
  organizationId: string
  status: 'sent' | 'mock' | 'skipped'
}

function utcScheduleMatches(schedule: string, now: Date): boolean {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(schedule)) {
    throw new Error('EXECUTIVE_BRIEF_SCHEDULE_INVALID')
  }
  const [hour, minute] = schedule.split(':').map(Number)
  return hour === now.getUTCHours() && minute === now.getUTCMinutes()
}

export async function runExecutiveBriefs(
  dependencies: ExecutiveBriefRunDependencies,
  now = new Date(),
): Promise<ExecutiveBriefRunResult[]> {
  const date = now.toISOString().slice(0, 10)
  const configs = await dependencies.loadConfigs()
  const results: ExecutiveBriefRunResult[] = []
  for (const config of configs) {
    if (!utcScheduleMatches(config.scheduleTimeUtc, now)) continue
    if (await dependencies.hasBrief(config.organizationId, date)) {
      results.push({ organizationId: config.organizationId, status: 'skipped' })
      continue
    }
    const [dailyMetrics, organizationName, planPriceUsd] = await Promise.all([
      dependencies.loadMetrics(config.organizationId, date),
      dependencies.loadOrganizationName(config.organizationId),
      dependencies.loadPlanPrice(config.organizationId),
    ])
    const metrics = aggregateRoiMetrics({
      metrics: dailyMetrics,
      range: 'today',
      planPriceUsd,
      now,
    })
    const brief = generateExecutiveBrief({
      organizationName,
      dialect: config.dialect,
      metrics,
      date,
    })
    let audioMeta: Record<string, unknown> = {}
    let delivery: 'live' | 'mock'
    try {
      if (config.format === 'voice') {
        const audio = await dependencies.synthesize(brief.voiceScript, config.dialect)
        audioMeta = { mode: audio.mode, provider: audio.provider, mimeType: audio.mimeType }
        delivery = audio.mode === 'live' && audio.audio
          ? await dependencies.sendAudio(config.ownerPhone, audio.audio, audio.mimeType)
          : await dependencies.sendText(config.ownerPhone, brief.summaryText)
      } else {
        delivery = await dependencies.sendText(config.ownerPhone, brief.summaryText)
      }
    } catch (error) {
      await dependencies.record({
        organizationId: config.organizationId,
        date,
        format: config.format,
        summary: brief.summaryText,
        audioMeta,
        deliveryStatus: 'failed',
      })
      throw error
    }
    await dependencies.record({
      organizationId: config.organizationId,
      date,
      format: config.format,
      summary: brief.summaryText,
      audioMeta,
      deliveryStatus: delivery,
    })
    results.push({
      organizationId: config.organizationId,
      status: delivery === 'live' ? 'sent' : 'mock',
    })
  }
  return results
}
