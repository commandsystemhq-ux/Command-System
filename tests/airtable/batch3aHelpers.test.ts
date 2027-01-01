import { describe, expect, it } from 'vitest'
import {
  boundedLoop,
  protectedAutomationChain,
  substituteAutomationVariables,
} from '../../src/lib/airtable/automationEngine'
import { detectFieldType, parseCsvText, serializeCsv } from '../../src/lib/airtable/csvAndSpreadsheet'
import { mergeAirtableDelta, optimisticPatch } from '../../src/lib/airtable/realtimeSync'
import { createShareToken, hashPasswordScrypt, verifyPasswordScrypt } from '../../src/lib/airtable/shareCrypto'

describe('Batch 3-A helpers', () => {
  it('detects CSV types and exports RFC-style CSV safely', () => {
    expect(detectFieldType(['1', '2', '3'])).toBe('number')
    expect(detectFieldType(['a@b.com', 'c@d.com'])).toBe('email')
    const parsed = parseCsvText('name,phone\r\nأحمد,+966551002000\r\n')
    expect(parsed.headers).toEqual(['name', 'phone'])
    expect(serializeCsv(['name'], [{ name: 'أحمد، علي' }])).toContain('أحمد')
  })

  it('substitutes variables and blocks bounded cyclic automation chains', () => {
    const result = substituteAutomationVariables('{{record.name}} / {{step1.status}}', {
      record: { name: 'أحمد' },
      steps: { step1: { status: 'نجح' } },
    })
    expect(result).toBe('أحمد / نجح')
    expect(boundedLoop([1, 2, 3], (value) => value * 2)).toEqual([2, 4, 6])
    expect(protectedAutomationChain('A', ['A', 'B'])).toBe(false)
    expect(protectedAutomationChain('C', ['A', 'B'])).toBe(true)
  })

  it('merges only changed realtime cells and rolls optimistic updates back', () => {
    const original = [{ id: 'r1', name: 'قبل', city: 'الرياض' }]
    const optimistic = optimisticPatch(original, 'r1', { name: 'بعد' })
    expect(optimistic[0]?.name).toBe('بعد')
    expect(original[0]?.name).toBe('قبل')
    const merged = mergeAirtableDelta(optimistic, {
      op: 'patch',
      entityType: 'at_records',
      entityId: 'r1',
      after: { id: 'r1', name: 'قبل', city: 'جدة' },
    })
    expect(merged).toEqual([{ id: 'r1', name: 'قبل', city: 'جدة' }])
  })

  it('uses salted scrypt passwords and nonplaintext share tokens', () => {
    const password = hashPasswordScrypt('اختبار سري')
    expect(password).not.toContain('اختبار سري')
    expect(verifyPasswordScrypt('اختبار سري', password)).toBe(true)
    expect(verifyPasswordScrypt('خطأ', password)).toBe(false)
    const share = createShareToken()
    expect(share.token).not.toBe(share.hash)
    expect(share.hash).toMatch(/^[a-f0-9]{64}$/)
  })
})
