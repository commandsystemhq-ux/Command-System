import { describe, expect, it, vi } from 'vitest'
import { generateExecutiveBrief } from '../../src/lib/analytics/executiveBrief'
import { aggregateRoiMetrics } from '../../src/lib/analytics/roiTracker'
import { runExecutiveBriefs, type ExecutiveBriefRunDependencies } from '../../src/server/analytics/briefRunner'
import { synthesizeExecutiveBrief } from '../../src/server/analytics/briefTts'

describe('ROI aggregation and executive brief generation', () => {
  const metrics = [
    { metricDate: '2026-12-27', hoursSaved: 2, cartsRecovered: 1, appointmentsBooked: 2, dealsWon: 1, estimatedRevenueUsd: 120 },
    { metricDate: '2026-12-25', hoursSaved: 3, cartsRecovered: 2, appointmentsBooked: 1, dealsWon: 2, estimatedRevenueUsd: 80 },
    { metricDate: '2026-11-01', hoursSaved: 10, cartsRecovered: 9, appointmentsBooked: 8, dealsWon: 7, estimatedRevenueUsd: 700 },
  ]

  it('aggregates requested date ranges and calculates plan ROI', () => {
    const summary = aggregateRoiMetrics({
      metrics,
      range: '7d',
      planPriceUsd: 50,
      now: new Date('2026-12-27T18:00:00Z'),
    })
    expect(summary).toMatchObject({
      hoursSaved: 5,
      cartsRecovered: 3,
      appointmentsBooked: 3,
      dealsWon: 3,
      estimatedRevenueUsd: 200,
      roiMultiple: 4,
    })
    expect(aggregateRoiMetrics({
      metrics, range: 'today', planPriceUsd: 50, now: new Date('2026-12-27T00:00:00Z'),
    }).dealsWon).toBe(1)
  })

  it('creates an Arabic daily summary and a one-minute voice script', () => {
    const summary = aggregateRoiMetrics({
      metrics,
      range: 'today',
      planPriceUsd: 50,
      now: new Date('2026-12-27T00:00:00Z'),
    })
    const brief = generateExecutiveBrief({
      organizationName: 'متجر النور',
      dialect: 'saudi_najdi',
      metrics: summary,
      date: '2026-12-27',
    })
    expect(brief.format).toBe('text')
    expect(brief.summaryText).toContain('متجر النور')
    expect(brief.voiceScript).toContain('هلا والله')
    expect(brief.voiceWordCount).toBeGreaterThanOrEqual(120)
    expect(brief.voiceWordCount).toBeLessThanOrEqual(160)
    expect(brief.dialect).toBe('saudi_najdi')
    const english = generateExecutiveBrief({
      dialect: 'english',
      metrics: summary,
    })
    expect(english.voiceWordCount).toBeGreaterThanOrEqual(120)
    expect(english.voiceWordCount).toBeLessThanOrEqual(160)
  })

  it('runs a configured brief once, delivers a dry-run voice brief as text, and persists the outcome', async () => {
    const record = vi.fn().mockResolvedValue(undefined)
    const sendText = vi.fn().mockResolvedValue('mock')
    const sendAudio = vi.fn().mockResolvedValue('mock')
    let alreadySent = false
    const dependencies: ExecutiveBriefRunDependencies = {
      loadConfigs: async () => [{
        organizationId: 'org-a',
        ownerPhone: '+15550000',
        scheduleTimeUtc: '08:30',
        format: 'voice',
        dialect: 'egyptian',
      }],
      loadMetrics: async () => [metrics[0]!],
      loadOrganizationName: async () => 'متجر النور',
      loadPlanPrice: async () => 199,
      hasBrief: async () => alreadySent,
      synthesize: async () => ({ mode: 'dry_run', provider: 'none', mimeType: 'audio/mpeg' }),
      sendText,
      sendAudio,
      record: async (input) => { await record(input); alreadySent = true },
    }
    const now = new Date('2026-12-27T08:30:00Z')
    expect(await runExecutiveBriefs(dependencies, now)).toEqual([
      { organizationId: 'org-a', status: 'mock' },
    ])
    expect(sendText).toHaveBeenCalledOnce()
    expect(sendAudio).not.toHaveBeenCalled()
    expect(record).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: 'org-a',
      date: '2026-12-27',
      format: 'voice',
      deliveryStatus: 'mock',
    }))
    expect(await runExecutiveBriefs(dependencies, now)).toEqual([
      { organizationId: 'org-a', status: 'skipped' },
    ])
  })

  it('uses deterministic dry-run without a TTS key and reports bounded live audio output', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3])))
    await expect(synthesizeExecutiveBrief('Daily summary', 'msa', { fetcher }))
      .resolves.toMatchObject({ mode: 'dry_run', provider: 'none' })
    expect(fetcher).not.toHaveBeenCalled()
    await expect(synthesizeExecutiveBrief('Daily summary', 'msa', {
      apiKey: 'test-key',
      fetcher,
    })).resolves.toMatchObject({
      mode: 'live',
      provider: 'openai',
      audio: new Uint8Array([1, 2, 3]),
    })
  })
})
