import type { Channel, CRMRecord, TimelineEvent } from '../../components/P1Views'

export interface SyncSimulationInput {
  records: CRMRecord[]
  events: TimelineEvent[]
  channel: Channel
  message: string
  response: string
  time?: string
}

export interface SyncSimulationResult {
  records: CRMRecord[]
  events: TimelineEvent[]
  record: CRMRecord
}

export function syncOmnichannelMessage(input: SyncSimulationInput): SyncSimulationResult {
  const recordId = `sim-${input.channel}`
  const existing = input.records.find((record) => record.id === recordId)
  const record: CRMRecord = existing ?? {
    id: recordId,
    title: `محادثة تجريبية عبر ${input.channel === 'whatsapp' ? 'واتساب' : input.channel === 'instagram' ? 'إنستغرام' : 'الموقع'}`,
    contactName: '',
    phone: 'غير محدد',
    stage: 'new',
    channel: input.channel,
    value: '—',
  }
  const now = input.time ?? new Intl.DateTimeFormat('ar', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date())
  const nextEvents: TimelineEvent[] = [
    {
      id: crypto.randomUUID(),
      recordId,
      actor: 'customer',
      type: 'رسالة واردة',
      content: input.message,
      channel: input.channel,
      time: now,
    },
    {
      id: crypto.randomUUID(),
      recordId,
      actor: 'agent',
      type: 'رسالة صادرة',
      content: input.response,
      channel: input.channel,
      time: now,
    },
  ]
  return {
    records: existing
      ? input.records.map((item) => item.id === recordId ? record : item)
      : [...input.records, record],
    events: [...input.events, ...nextEvents],
    record,
  }
}
