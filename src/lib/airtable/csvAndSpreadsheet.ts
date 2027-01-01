import Papa from 'papaparse'

export type DetectedFieldType =
  | 'single_line_text' | 'number' | 'currency' | 'date_time' | 'email' | 'phone'
  | 'checkbox' | 'single_select'

export function detectFieldType(values: readonly unknown[]): DetectedFieldType {
  const filled = values.map((value) => String(value ?? '').trim()).filter(Boolean)
  if (!filled.length) return 'single_line_text'
  if (filled.every((value) => /^(true|false|نعم|لا)$/iu.test(value))) return 'checkbox'
  if (filled.every((value) => Number.isFinite(Number(value.replaceAll(',', '').replace(/[^\d.-]/gu, ''))))) return 'number'
  if (filled.every((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value))) return 'email'
  if (filled.every((value) => /^[+()\d\s.-]{3,32}$/u.test(value))) return 'phone'
  if (filled.every((value) => Number.isFinite(Date.parse(value)))) return 'date_time'
  if (new Set(filled).size <= Math.max(2, Math.ceil(filled.length * 0.35))) return 'single_select'
  return 'single_line_text'
}

export function parseCsvText(csv: string): { headers: string[]; rows: Record<string, string>[] } {
  const parsed = Papa.parse<Record<string, string>>(csv, {
    header: true,
    skipEmptyLines: 'greedy',
  })
  if (parsed.errors.length) throw new Error(`CSV_INVALID:${parsed.errors[0]?.message ?? 'parse_error'}`)
  return { headers: parsed.meta.fields ?? [], rows: parsed.data }
}

export function serializeCsv(headers: readonly string[], rows: readonly Record<string, unknown>[]): string {
  return Papa.unparse({
    fields: [...headers],
    data: rows.map((row) => headers.map((header) => row[header] ?? '')),
  })
}

export function parseSpreadsheetSafeExtension(filename: string): 'csv' | 'xlsx' | null {
  const lower = filename.toLowerCase()
  if (lower.endsWith('.csv')) return 'csv'
  if (lower.endsWith('.xlsx')) return 'xlsx'
  return null
}
