import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'

const crmRecordRowSchema = z.object({
  id: z.string().uuid(),
  stage: z.string(),
  data: z.record(z.string(), z.unknown()),
  created_at: z.string(),
})

export interface PersistedCRMRecord {
  id: string
  title: string
  contactName: string
  phone: string
  stage: string
  channel: 'whatsapp' | 'instagram' | 'web' | 'manual'
  value: string
  scheduledAt?: string
  data: Record<string, unknown>
  persisted: true
}

function firstString(data: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = data[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function displayValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value.toLocaleString('en-US')
  return '—'
}

export async function loadPersistedCRMRecords(
  client: SupabaseClient,
  organizationId: string,
): Promise<PersistedCRMRecord[]> {
  const records: PersistedCRMRecord[] = []
  for (let page = 0; ; page += 1) {
    const { data, error } = await client
      .from('crm_records')
      .select('id, stage, data, created_at')
      .eq('organization_id', organizationId)
      .order('updated_at', { ascending: false })
      .range(page * 1_000, page * 1_000 + 999)
    if (error) throw new Error('CRM_RECORDS_LOAD_FAILED')
    const rows = crmRecordRowSchema.array().parse(data)
    records.push(...rows.map((row) => {
      const channelValue = row.data.channel
      const channel: PersistedCRMRecord['channel'] = channelValue === 'whatsapp'
        || channelValue === 'instagram'
        || channelValue === 'web'
        ? channelValue
        : 'manual'
      const scheduledAt = firstString(row.data, ['scheduledAt', 'scheduled_at'])
      return {
        id: row.id,
        title: firstString(row.data, ['title', 'subject', 'name']) || 'سجل عميل',
        contactName: firstString(row.data, ['contactName', 'contact_name', 'customer_name', 'name']) || 'عميل',
        phone: firstString(row.data, ['phone', 'phone_number']) || 'غير محدد',
        stage: row.stage,
        channel,
        value: displayValue(row.data.value ?? row.data.amount),
        ...(scheduledAt ? { scheduledAt } : {}),
        data: row.data,
        persisted: true as const,
      }
    }))
    if (rows.length < 1_000) return records
  }
}
