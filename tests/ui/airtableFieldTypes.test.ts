import { describe, expect, it } from 'vitest'
import {
  AIRTABLE_FIELD_TYPES,
  COMPUTED_FIELD_TYPES,
  PRIMARY_FIELD_TYPES,
  formatCurrency,
  isAirtableFieldType,
  nextAutoNumber,
} from '../../src/lib/airtable/fieldTypes'

describe('Airtable field definitions', () => {
  it('exposes all 28 field types and keeps computed fields distinct', () => {
    expect(AIRTABLE_FIELD_TYPES).toHaveLength(28)
    expect(isAirtableFieldType('linked_record')).toBe(true)
    expect(isAirtableFieldType('legacy_relation')).toBe(false)
    expect(COMPUTED_FIELD_TYPES.has('rollup')).toBe(true)
    expect(COMPUTED_FIELD_TYPES.has('linked_record')).toBe(false)
  })

  it('restricts primary field types to supported scalar and calculated fields', () => {
    expect(PRIMARY_FIELD_TYPES.has('single_line_text')).toBe(true)
    expect(PRIMARY_FIELD_TYPES.has('autonumber')).toBe(true)
    expect(PRIMARY_FIELD_TYPES.has('checkbox')).toBe(false)
    expect(PRIMARY_FIELD_TYPES.has('linked_record')).toBe(false)
    expect(PRIMARY_FIELD_TYPES.has('attachment')).toBe(false)
  })

  it('formats large currency values without converting them through an imprecise number', () => {
    expect(formatCurrency(1234567890123456n, 'KWD')).toBe('1,234,567,890,123,456.000 KWD')
    expect(formatCurrency('1234567890123456.78', 'USD')).toBe('1,234,567,890,123,456.78 USD')
  })

  it('allocates autonumbers above the current highest record value', () => {
    expect(nextAutoNumber([{ id: 'a', seq: 2 }, { id: 'b', seq: 9 }], 'seq')).toBe(10)
    expect(nextAutoNumber([{ id: 'a', seq: 'not a number' }], 'seq')).toBe(1)
  })
})
