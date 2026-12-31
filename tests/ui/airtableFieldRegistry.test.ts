import { describe, expect, it } from 'vitest'
import { AIRTABLE_FIELD_TYPES } from '../../src/lib/airtable/fieldTypes'
import { fieldRegistry } from '../../src/lib/airtable/fieldRegistry'

describe('Airtable field behavior registry', () => {
  it('provides the complete typed behavior contract for every field type', () => {
    expect(Object.keys(fieldRegistry)).toHaveLength(AIRTABLE_FIELD_TYPES.length)
    for (const { id } of AIRTABLE_FIELD_TYPES) {
      const behavior = fieldRegistry[id]
      expect(behavior.validate(null).valid).toBe(true)
      expect(typeof behavior.format(null)).toBe('string')
      expect(behavior.parse('')).toBeNull()
      expect(behavior.filterOperators.length).toBeGreaterThan(0)
      expect(behavior.sort(null, null)).toBe(0)
      expect(behavior.cellRenderer(null)).toBeDefined()
      expect(behavior.editor(null, () => undefined)).toBeDefined()
      expect(behavior.convert('value', 'single_line_text').undo()).toBe('value')
    }
  })

  it('previews data loss while retaining an undo value for type conversion', () => {
    const conversion = fieldRegistry.single_line_text.convert('not numeric', 'number')
    expect(conversion.dataLoss).toBe(true)
    expect(conversion.reason).toContain('number')
    expect(conversion.undo()).toBe('not numeric')

    const exact = fieldRegistry.single_line_text.convert('125', 'number')
    expect(exact.dataLoss).toBe(false)
    expect(exact.value).toBe(125)
  })

  it('formats directional values with LTR numeric-safe styling and validates input', () => {
    const phone = fieldRegistry.phone.cellRenderer('+966 55 100 2000')
    expect(phone).toMatchObject({ props: { dir: 'ltr', className: 'tabular-nums' } })
    expect(fieldRegistry.email.validate('not-an-email').valid).toBe(false)
    expect(fieldRegistry.url.validate('javascript:alert(1)').valid).toBe(false)
    expect(fieldRegistry.currency.format('1234.5', { currency: 'SAR' })).toContain('SAR')
    expect(fieldRegistry.single_line_text.validate('', { required: true }).valid).toBe(false)
    expect(fieldRegistry.date_time.editor('2026-12-31T10:20:00.000Z', () => undefined)).toMatchObject({ props: { type: 'date' } })
    expect(fieldRegistry.date_time.editor('2026-12-31T10:20:00.000Z', () => undefined, { includeTime: true })).toMatchObject({ props: { type: 'datetime-local' } })
  })
})
