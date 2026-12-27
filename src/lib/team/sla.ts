export type SlaStatus = 'on_track' | 'at_risk' | 'breached' | 'met'

export interface SlaTimerState {
  firstResponseDueAt: string
  firstRespondedAt: string | null
  resolutionDueAt: string
  resolvedAt: string | null
  startedAt: string
}

function timestamp(value: string): number {
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) throw new Error('INVALID_SLA_TIMESTAMP')
  return parsed
}

function milestoneStatus(input: {
  startAt: number
  dueAt: number
  completedAt: number | null
  now: number
}): 'pending' | 'met' | 'breached' | 'at_risk' | 'on_track' {
  if (input.completedAt !== null) return input.completedAt <= input.dueAt ? 'met' : 'breached'
  if (input.now > input.dueAt) return 'breached'
  const duration = input.dueAt - input.startAt
  if (duration > 0 && (input.now - input.startAt) / duration >= 0.8) return 'at_risk'
  return 'on_track'
}

export function evaluateSlaStatus(timer: SlaTimerState, now = Date.now()): SlaStatus {
  const startedAt = timestamp(timer.startedAt)
  const firstResponse = milestoneStatus({
    startAt: startedAt,
    dueAt: timestamp(timer.firstResponseDueAt),
    completedAt: timer.firstRespondedAt ? timestamp(timer.firstRespondedAt) : null,
    now,
  })
  const resolution = milestoneStatus({
    startAt: startedAt,
    dueAt: timestamp(timer.resolutionDueAt),
    completedAt: timer.resolvedAt ? timestamp(timer.resolvedAt) : null,
    now,
  })
  if (firstResponse === 'breached' || resolution === 'breached') return 'breached'
  if (timer.resolvedAt) return 'met'
  if (firstResponse === 'at_risk' || resolution === 'at_risk') return 'at_risk'
  return 'on_track'
}

export function formatSlaCountdown(dueAt: string, now = Date.now()): string {
  const delta = timestamp(dueAt) - now
  const overdue = delta < 0
  const absoluteMinutes = Math.ceil(Math.abs(delta) / 60_000)
  const days = Math.floor(absoluteMinutes / 1_440)
  const hours = Math.floor((absoluteMinutes % 1_440) / 60)
  const minutes = absoluteMinutes % 60
  const duration = days > 0
    ? `${days} يوم ${hours} ساعة`
    : hours > 0
      ? `${hours} ساعة ${minutes} دقيقة`
      : `${minutes} دقيقة`
  return overdue ? `متأخر ${duration}` : `متبقي ${duration}`
}

export function formatSlaStatus(status: SlaStatus): string {
  if (status === 'on_track') return 'في الموعد'
  if (status === 'at_risk') return 'على وشك الانتهاء'
  if (status === 'breached') return 'متجاوز'
  return 'تم الالتزام'
}
