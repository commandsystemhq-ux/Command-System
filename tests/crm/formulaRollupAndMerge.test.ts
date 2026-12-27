import { describe, expect, it } from 'vitest'
import { evaluateFormula } from '../../src/lib/crm/formulas'
import { computeRollup, resolveRelatedRecords } from '../../src/lib/crm/relationsAndRollups'
import {
  buildMergePreview,
  findDuplicateGroups,
  normalizeArabicName,
  normalizePhone,
} from '../../src/lib/crm/duplicateMerger'

const records = [
  { id: 'lead-a', title: 'Lead A', contactName: 'أحمد علي', phone: '+20 (10) 1234-5678', stage: 'lead', channel: 'web', value: '0', data: { email: ' A@Example.com ', note: '' } },
  { id: 'lead-b', title: 'Lead B', contactName: 'احمد علي', phone: '01012345678', stage: 'lead', channel: 'web', value: '0', data: { email: 'a@example.com', note: 'متابعة' } },
  { id: 'lead-c', title: 'Lead C', contactName: 'سارة', phone: '+966 55 123 4567', stage: 'lead', channel: 'web', value: '0', data: {} },
]

describe('CRM formulas, relations, and duplicate previews', () => {
  it('evaluates the supported formula grammar without executing code', () => {
    expect(evaluateFormula('2 + 3 * 4', {})).toBe(14)
    expect(evaluateFormula('IF(total >= 10, SUM(total, 5), AVG(2, 4))', { total: 10 })).toBe(15)
    expect(evaluateFormula('CONCAT(name, " · ", ROUND(amount, 1))', { name: 'Lead', amount: 2.26 })).toBe('Lead · 2.3')
    expect(evaluateFormula('DAYS_SINCE(created)', { created: '2024-01-01' }, new Date('2024-01-03T00:00:00Z'))).toBe(2)
    expect(evaluateFormula('1 / 0', {})).toBeNull()
    expect(() => evaluateFormula('process.exit(1)', {})).toThrow()
    expect(() => evaluateFormula('constructor.prototype', {})).toThrow()
  })

  it('keeps relation resolution tenant-scoped and calculates rollups', () => {
    const crmRecords = [
      { id: 'root', organizationId: 'org-a', data: {} },
      { id: 'r1', organizationId: 'org-a', data: { amount: 10 } },
      { id: 'r2', organizationId: 'org-a', data: { amount: 20 } },
      { id: 'foreign', organizationId: 'org-b', data: { amount: 999 } },
    ]
    const relations = [
      { organizationId: 'org-a', sourceRecordId: 'root', targetRecordId: 'r1', relationKey: 'orders' },
      { organizationId: 'org-a', sourceRecordId: 'root', targetRecordId: 'r2', relationKey: 'orders' },
      { organizationId: 'org-b', sourceRecordId: 'root', targetRecordId: 'foreign', relationKey: 'orders' },
    ]
    const input = { recordId: 'root', organizationId: 'org-a', relationKey: 'orders', records: crmRecords, relations }
    expect(resolveRelatedRecords(input)).toHaveLength(2)
    expect(computeRollup({ ...input, operation: 'count' })).toBe(2)
    expect(computeRollup({ ...input, field: 'amount', operation: 'sum' })).toBe(30)
    expect(computeRollup({ ...input, field: 'amount', operation: 'avg' })).toBe(15)
    expect(computeRollup({ ...input, field: 'amount', operation: 'min' })).toBe(10)
    expect(computeRollup({ ...input, field: 'amount', operation: 'max' })).toBe(20)
  })

  it('normalizes Arabic names and regional phones, then previews a non-destructive merge', () => {
    expect(normalizePhone('+966 (55) 123-4567')).toBe('0551234567')
    expect(normalizePhone('٠١٠١٢٣٤٥٦٧٨')).toBe('01012345678')
    expect(normalizePhone('+971 50 123 4567')).toBe('0501234567')
    expect(normalizeArabicName('آمنة الهدى')).toBe('امنه الهدي')
    const groups = findDuplicateGroups(records, {
      'lead-a': 'org-a',
      'lead-b': 'org-a',
      'lead-c': 'org-a',
    })
    expect(groups).toHaveLength(1)
    expect(groups[0]?.primary.id).toBe('lead-a')
    expect(groups[0]?.matchReasons).toContain('email')
    const preview = buildMergePreview(records[0]!, records[1]!)
    expect(preview.mergedData.note).toBe('متابعة')
    expect(preview.fields.some((field) => field.field === 'data.note')).toBe(true)
    expect(records[0]?.data?.note).toBe('')
  })
})
