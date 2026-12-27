export const CURRENCY_DECIMALS = {
  SAR: 2,
  AED: 2,
  KWD: 3,
  EGP: 2,
  USD: 2,
  EUR: 2,
} as const

export type SupportedCurrency = keyof typeof CURRENCY_DECIMALS

/** Standard VAT rates in basis points (1500 = 15%). */
export const VAT_RATE_BPS = {
  SA: 1500,
  AE: 500,
  EG: 1400,
  ES: 2100,
} as const

export type VatCountry = keyof typeof VAT_RATE_BPS

export interface MoneyLineItem {
  name?: string
  /** Positive quantity with at most three decimal places. */
  quantity: number
  /** Unit price in minor units (halalas, fils, ...). */
  unitPriceMinor: number
}

export interface CalculatedLine {
  name: string | undefined
  quantity: number
  unitPriceMinor: number
  lineTotalMinor: number
}

export interface CalculatedTotals {
  currency: SupportedCurrency
  taxRateBps: number
  taxInclusive: boolean
  /** Sum of line totals. For tax-inclusive pricing this is the gross amount. */
  subtotalMinor: number
  taxMinor: number
  totalMinor: number
  /** Total excluding tax. */
  netMinor: number
  lines: CalculatedLine[]
}

export function currencyDecimals(currency: string): number {
  const decimals = (CURRENCY_DECIMALS as Record<string, number>)[currency.toUpperCase()]
  if (decimals === undefined) throw new Error('UNSUPPORTED_CURRENCY')
  return decimals
}

function normalizeCurrency(currency: string): SupportedCurrency {
  currencyDecimals(currency)
  return currency.toUpperCase() as SupportedCurrency
}

function toMinorInteger(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error('AMOUNT_OUT_OF_RANGE')
  }
  return Number(value)
}

function assertNonNegativeMinor(value: number): bigint {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('INVALID_MINOR_UNITS')
  return BigInt(value)
}

/** Integer division rounding half up for non-negative operands. */
function divideRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n)
}

function parseScaled(value: number | string, scale: number, error: string): bigint {
  const text = typeof value === 'number'
    ? (Number.isFinite(value) ? String(value) : '')
    : value.trim()
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text)
  if (!match) throw new Error(error)
  const fraction = match[2] ?? ''
  if (fraction.length > scale && /[1-9]/.test(fraction.slice(scale))) throw new Error(error)
  return BigInt(`${match[1]}${fraction.padEnd(scale, '0').slice(0, scale)}`)
}

export function majorToMinor(value: number | string, currency: string): number {
  const decimals = currencyDecimals(currency)
  return toMinorInteger(parseScaled(value, decimals, 'INVALID_MAJOR_UNITS'))
}

export function minorToMajorString(amountMinor: number, currency: string): string {
  const decimals = currencyDecimals(currency)
  const minor = assertNonNegativeMinor(amountMinor).toString().padStart(decimals + 1, '0')
  if (decimals === 0) return minor
  return `${minor.slice(0, -decimals)}.${minor.slice(-decimals)}`
}

export function getVatRateBps(country: string): number {
  const rate = (VAT_RATE_BPS as Record<string, number>)[country.toUpperCase()]
  if (rate === undefined) throw new Error('UNSUPPORTED_VAT_COUNTRY')
  return rate
}

export function calculateTotals(input: {
  lineItems: readonly MoneyLineItem[]
  taxRateBps: number
  taxInclusive: boolean
  currency: string
}): CalculatedTotals {
  const currency = normalizeCurrency(input.currency)
  if (!Number.isInteger(input.taxRateBps) || input.taxRateBps < 0 || input.taxRateBps > 10_000) {
    throw new Error('INVALID_TAX_RATE')
  }
  if (input.lineItems.length === 0) throw new Error('LINE_ITEMS_REQUIRED')

  let subtotal = 0n
  const lines = input.lineItems.map((item): CalculatedLine => {
    const quantityMilli = parseScaled(item.quantity, 3, 'INVALID_QUANTITY')
    if (quantityMilli === 0n) throw new Error('INVALID_QUANTITY')
    const lineTotal = divideRoundHalfUp(
      assertNonNegativeMinor(item.unitPriceMinor) * quantityMilli,
      1000n,
    )
    subtotal += lineTotal
    return {
      name: item.name,
      quantity: item.quantity,
      unitPriceMinor: item.unitPriceMinor,
      lineTotalMinor: toMinorInteger(lineTotal),
    }
  })

  const rate = BigInt(input.taxRateBps)
  const tax = input.taxInclusive
    ? divideRoundHalfUp(subtotal * rate, 10_000n + rate)
    : divideRoundHalfUp(subtotal * rate, 10_000n)
  const total = input.taxInclusive ? subtotal : subtotal + tax
  return {
    currency,
    taxRateBps: input.taxRateBps,
    taxInclusive: input.taxInclusive,
    subtotalMinor: toMinorInteger(subtotal),
    taxMinor: toMinorInteger(tax),
    totalMinor: toMinorInteger(total),
    netMinor: toMinorInteger(total - tax),
    lines,
  }
}

/**
 * Converts between currencies using a decimal rate (at most 8 decimal places, as
 * stored in currency_rates.rate numeric(18,8)) without floating-point arithmetic.
 */
export function convertMinorAmount(
  amountMinor: number,
  fromCurrency: string,
  toCurrency: string,
  rate: number | string,
): number {
  const fromDecimals = currencyDecimals(fromCurrency)
  const toDecimals = currencyDecimals(toCurrency)
  const scaledRate = parseScaled(rate, 8, 'INVALID_EXCHANGE_RATE')
  if (scaledRate === 0n) throw new Error('INVALID_EXCHANGE_RATE')
  const numerator = assertNonNegativeMinor(amountMinor) * scaledRate * 10n ** BigInt(toDecimals)
  const denominator = 10n ** BigInt(fromDecimals) * 100_000_000n
  return toMinorInteger(divideRoundHalfUp(numerator, denominator))
}

export function formatMoney(
  amountMinor: number,
  currency: string,
  locale: 'ar' | 'en' = 'ar',
): string {
  const code = normalizeCurrency(currency)
  const decimals = CURRENCY_DECIMALS[code]
  const major = minorToMajorString(amountMinor, code)
  const formatter = new Intl.NumberFormat(locale === 'ar' ? 'ar-SA' : 'en-US', {
    style: 'currency',
    currency: code,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
  // Intl.NumberFormat accepts exact decimal strings (ES2023); passing the string avoids float rounding.
  return (formatter as unknown as { format(value: string): string }).format(major)
}
