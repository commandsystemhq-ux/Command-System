import { describe, expect, it } from 'vitest'
import {
  calculateTotals,
  convertMinorAmount,
  formatMoney,
  getVatRateBps,
  majorToMinor,
  minorToMajorString,
} from '../../src/lib/commerce/moneyAndVat'

const items = [{ name: 'Service', quantity: 1, unitPriceMinor: 10_000 }]

describe('minor-unit money handling', () => {
  it('uses currency-specific exponents without floating-point drift', () => {
    expect(majorToMinor('123.45', 'SAR')).toBe(12_345)
    expect(majorToMinor('12.345', 'KWD')).toBe(12_345)
    expect(majorToMinor(0.3, 'USD')).toBe(30)
    expect(minorToMajorString(12_345, 'KWD')).toBe('12.345')
    expect(minorToMajorString(5, 'EGP')).toBe('0.05')
    expect(() => majorToMinor('12.3456', 'KWD')).toThrow('INVALID_MAJOR_UNITS')
    expect(() => majorToMinor(0.1 + 0.2, 'SAR')).toThrow('INVALID_MAJOR_UNITS')
    expect(() => majorToMinor('1', 'XYZ')).toThrow('UNSUPPORTED_CURRENCY')
  })

  it('formats Arabic and English money with the right number of decimals', () => {
    expect(formatMoney(12_345, 'KWD', 'en')).toContain('12.345')
    expect(formatMoney(11_500, 'SAR', 'en')).toContain('115.00')
    expect(formatMoney(11_500, 'SAR', 'ar').length).toBeGreaterThan(0)
  })
})

describe('VAT totals', () => {
  it.each([
    ['SA', 'SAR', 1500, 1500, 11_500],
    ['AE', 'AED', 500, 500, 10_500],
    ['EG', 'EGP', 1400, 1400, 11_400],
    ['ES', 'EUR', 2100, 2100, 12_100],
  ] as const)('%s tax-exclusive and tax-inclusive (%s)', (country, currency, bps, tax, gross) => {
    expect(getVatRateBps(country)).toBe(bps)
    const exclusive = calculateTotals({ lineItems: items, taxRateBps: bps, taxInclusive: false, currency })
    expect(exclusive).toMatchObject({
      subtotalMinor: 10_000, taxMinor: tax, totalMinor: gross, netMinor: 10_000,
    })
    const inclusive = calculateTotals({
      lineItems: [{ quantity: 1, unitPriceMinor: gross }],
      taxRateBps: bps,
      taxInclusive: true,
      currency,
    })
    expect(inclusive).toMatchObject({
      subtotalMinor: gross, taxMinor: tax, totalMinor: gross, netMinor: 10_000,
    })
  })

  it('keeps KWD three-decimal precision and rounds half up', () => {
    const exclusive = calculateTotals({
      lineItems: [{ quantity: 1, unitPriceMinor: 12_345 }],
      taxRateBps: 500,
      taxInclusive: false,
      currency: 'KWD',
    })
    expect(exclusive).toMatchObject({ taxMinor: 617, totalMinor: 12_962 })
    const inclusive = calculateTotals({
      lineItems: [{ quantity: 1, unitPriceMinor: 12_345 }],
      taxRateBps: 500,
      taxInclusive: true,
      currency: 'KWD',
    })
    expect(inclusive).toMatchObject({ taxMinor: 588, netMinor: 11_757, totalMinor: 12_345 })
    expect(calculateTotals({
      lineItems: [{ quantity: 1, unitPriceMinor: 1_005 }],
      taxRateBps: 1500,
      taxInclusive: false,
      currency: 'SAR',
    }).taxMinor).toBe(151)
  })

  it('supports fractional quantities and rejects invalid input', () => {
    const totals = calculateTotals({
      lineItems: [{ quantity: 1.5, unitPriceMinor: 1_001 }, { quantity: 2, unitPriceMinor: 250 }],
      taxRateBps: 0,
      taxInclusive: false,
      currency: 'USD',
    })
    expect(totals.lines.map((line) => line.lineTotalMinor)).toEqual([1_502, 500])
    expect(totals.totalMinor).toBe(2_002)
    const base = { taxRateBps: 1500, taxInclusive: false, currency: 'SAR' }
    expect(() => calculateTotals({ ...base, lineItems: [] })).toThrow('LINE_ITEMS_REQUIRED')
    expect(() => calculateTotals({ ...base, taxRateBps: 15.5, lineItems: items })).toThrow('INVALID_TAX_RATE')
    expect(() => calculateTotals({ ...base, lineItems: [{ quantity: 0, unitPriceMinor: 1 }] }))
      .toThrow('INVALID_QUANTITY')
    expect(() => calculateTotals({ ...base, lineItems: [{ quantity: 1, unitPriceMinor: -1 }] }))
      .toThrow('INVALID_MINOR_UNITS')
  })
})

describe('currency conversion', () => {
  it('converts exact minor amounts across different exponents', () => {
    expect(convertMinorAmount(10_000, 'SAR', 'USD', '0.26670000')).toBe(2_667)
    expect(convertMinorAmount(12_345, 'KWD', 'USD', 3.25)).toBe(4_012)
    expect(convertMinorAmount(10_000, 'USD', 'KWD', '0.307')).toBe(30_700)
    expect(() => convertMinorAmount(1, 'SAR', 'USD', '0.123456789')).toThrow('INVALID_EXCHANGE_RATE')
    expect(() => convertMinorAmount(1, 'SAR', 'USD', 0)).toThrow('INVALID_EXCHANGE_RATE')
  })
})
