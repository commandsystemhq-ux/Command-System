export type RoiRange = 'today' | '7d' | '30d' | 'all'

export interface DailyRoiMetric {
  metricDate: string
  hoursSaved: number
  cartsRecovered: number
  appointmentsBooked: number
  dealsWon: number
  estimatedRevenueUsd: number
}

export interface RoiSummary {
  range: RoiRange
  hoursSaved: number
  cartsRecovered: number
  appointmentsBooked: number
  dealsWon: number
  estimatedRevenueUsd: number
  planPriceUsd: number
  roiMultiple: number
}

function dayString(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function aggregateRoiMetrics(input: {
  metrics: readonly DailyRoiMetric[]
  range: RoiRange
  planPriceUsd: number
  now?: Date
}): RoiSummary {
  if (!Number.isFinite(input.planPriceUsd) || input.planPriceUsd < 0) {
    throw new Error('INVALID_PLAN_PRICE')
  }
  const today = input.now ?? new Date()
  const days = input.range === 'today' ? 1 : input.range === '7d' ? 7 : input.range === '30d' ? 30 : null
  const cutoff = days === null
    ? null
    : new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - days + 1))
  const selected = input.metrics.filter((metric) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(metric.metricDate)) throw new Error('INVALID_ROI_DATE')
    return cutoff === null || metric.metricDate >= dayString(cutoff)
  })
  const summary = selected.reduce((total, metric) => {
    for (const value of [
      metric.hoursSaved,
      metric.cartsRecovered,
      metric.appointmentsBooked,
      metric.dealsWon,
      metric.estimatedRevenueUsd,
    ]) {
      if (!Number.isFinite(value)) throw new Error('INVALID_ROI_METRIC')
    }
    return {
      hoursSaved: total.hoursSaved + metric.hoursSaved,
      cartsRecovered: total.cartsRecovered + metric.cartsRecovered,
      appointmentsBooked: total.appointmentsBooked + metric.appointmentsBooked,
      dealsWon: total.dealsWon + metric.dealsWon,
      estimatedRevenueUsd: total.estimatedRevenueUsd + metric.estimatedRevenueUsd,
    }
  }, {
    hoursSaved: 0,
    cartsRecovered: 0,
    appointmentsBooked: 0,
    dealsWon: 0,
    estimatedRevenueUsd: 0,
  })
  return {
    range: input.range,
    ...summary,
    planPriceUsd: input.planPriceUsd,
    roiMultiple: input.planPriceUsd === 0
      ? 0
      : summary.estimatedRevenueUsd / input.planPriceUsd,
  }
}
