import { z } from 'zod'

export const MAX_INGEST_BYTES = 5 * 1024 * 1024
export const MAX_INGEST_TEXT = 100_000
export const MAX_EXTRACTED_ITEMS = 1_000

export const KnowledgeSourceTypeSchema = z.enum([
  'pdf',
  'menu',
  'catalog',
  'price_sheet',
  'website_url',
  'instagram_url',
])

export type KnowledgeSourceType = z.infer<typeof KnowledgeSourceTypeSchema>

export interface ExtractedKnowledgeItem {
  name: string
  price: number | null
  category: string | null
  description: string | null
}

export interface KnowledgeExtraction {
  items: ExtractedKnowledgeItem[]
  facts: Record<string, string>
  summary: string
}

const BusinessFactPatterns: ReadonlyArray<[string, RegExp]> = [
  ['working_hours', /(?:ساعات العمل|مواعيد العمل|دوامنا|working hours|business hours)\s*[:：-]?\s*([^\n]{2,240})/iu],
  ['branches', /(?:فروعنا|الفروع|مواقعنا|branches|locations)\s*[:：-]?\s*([^\n]{2,240})/iu],
  ['refund_policy', /(?:سياسة الاسترجاع|الاسترجاع والاستبدال|الاسترداد|refund policy|returns?)\s*[:：-]?\s*([^\n]{2,240})/iu],
  ['payment_methods', /(?:طرق الدفع|وسائل الدفع|payment methods)\s*[:：-]?\s*([^\n]{2,240})/iu],
  ['faq', /(?:سؤال شائع|الأسئلة الشائعة|faq)\s*[:：-]?\s*([^\n]{2,240})/iu],
]

function assertSize(size: number): void {
  if (size > MAX_INGEST_BYTES) throw new Error('INGEST_FILE_TOO_LARGE')
}

function cleanText(value: string): string {
  return Array.from(value, (character) => {
    const codePoint = character.codePointAt(0) ?? 0
    return codePoint === 0 || ((codePoint < 32 || codePoint === 127)
      && codePoint !== 9 && codePoint !== 10 && codePoint !== 13)
      ? ' '
      : character
  }).join('')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

function normalizeDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
}

function parsePrice(value: string): number | null {
  const normalized = normalizeDigits(value).replace(/,/g, '')
  const match = normalized.match(/(?:^|\s)(\d{1,7}(?:\.\d{1,2})?)(?:\s|$)/)
  if (!match?.[1]) return null
  const price = Number(match[1])
  return Number.isFinite(price) && price >= 0 ? price : null
}

function bytesToLatin1(bytes: Uint8Array): string {
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)))
  }
  return chunks.join('')
}

function decodePdfHex(value: string): string {
  const hex = value.replace(/\s/g, '')
  const decoded = Uint8Array.from(
    hex.match(/.{1,2}/g) ?? [],
    (byte) => Number.parseInt(byte.padEnd(2, '0'), 16),
  )
  return new TextDecoder('utf-8', { fatal: false }).decode(decoded)
}

async function decompressPdfStream(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const buffer = new ArrayBuffer(compressed.byteLength)
  new Uint8Array(buffer).set(compressed)
  const reader = new Blob([buffer])
    .stream()
    .pipeThrough(new DecompressionStream('deflate'))
    .getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error('PDF_DECOMPRESSED_TOO_LARGE')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

function extractFacts(text: string): Record<string, string> {
  const facts: Record<string, string> = {}
  for (const [key, pattern] of BusinessFactPatterns) {
    const value = pattern.exec(text)?.[1]
    if (value) facts[key] = cleanText(value).slice(0, 240)
  }
  return facts
}

function parseDelimitedRows(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? ''
  const delimiters = [',', ';', '\t']
  const delimiter = delimiters.sort(
    (a, b) => firstLine.split(b).length - firstLine.split(a).length,
  )[0] ?? ','
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] ?? ''
    if (character === '"' && quoted && text[index + 1] === '"') {
      cell += '"'
      index += 1
    } else if (character === '"') {
      quoted = !quoted
    } else if (character === delimiter && !quoted) {
      row.push(cell.trim())
      cell = ''
    } else if ((character === '\n' || character === '\r') && !quoted) {
      if (character === '\r' && text[index + 1] === '\n') index += 1
      row.push(cell.trim())
      if (row.some(Boolean)) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += character
    }
  }
  if (quoted) throw new Error('INVALID_CSV_QUOTING')
  if (cell || row.length) {
    row.push(cell.trim())
    if (row.some(Boolean)) rows.push(row)
  }
  return rows.slice(0, MAX_EXTRACTED_ITEMS + 1)
}

function csvItems(text: string): ExtractedKnowledgeItem[] {
  const rows = parseDelimitedRows(text)
  if (rows.length === 0) return []
  const headers = rows[0]!.map((header) => header.toLocaleLowerCase())
  const findColumn = (patterns: RegExp[]) => headers.findIndex((header) =>
    patterns.some((pattern) => pattern.test(header)))
  const nameColumn = findColumn([/^(name|product|item|service|الاسم|المنتج|الصنف|الخدمة)$/i])
  const priceColumn = findColumn([/^(price|cost|amount|السعر|التكلفة)$/i])
  const categoryColumn = findColumn([/^(category|type|الفئة|التصنيف)$/i])
  const descriptionColumn = findColumn([/^(description|details|الوصف|التفاصيل)$/i])
  const hasHeader = nameColumn >= 0 || priceColumn >= 0
  const dataRows = hasHeader ? rows.slice(1) : rows
  const fallbackNameColumn = hasHeader ? nameColumn : 0
  return dataRows.flatMap((row) => {
    const name = cleanText(row[fallbackNameColumn] ?? '')
    if (!name || name.length > 200) return []
    return [{
      name,
      price: parsePrice(row[hasHeader ? priceColumn : 1] ?? ''),
      category: cleanText(row[categoryColumn] ?? '') || null,
      description: cleanText(row[descriptionColumn] ?? '') || null,
    }]
  }).slice(0, MAX_EXTRACTED_ITEMS)
}

function textItems(text: string): ExtractedKnowledgeItem[] {
  let category: string | null = null
  const items: ExtractedKnowledgeItem[] = []
  for (const line of text.split(/\r?\n/).slice(0, MAX_EXTRACTED_ITEMS * 2)) {
    const clean = cleanText(line)
    if (clean.length < 2 || clean.length > 300) continue
    const priceMatch = normalizeDigits(clean).match(
      /(?:\s[-–—|:]\s*|\s+)(?:SAR|ر\.?س\.?|ريال|AED|USD|\$)?\s*(\d{1,7}(?:[.,]\d{1,2})?)\s*(?:SAR|ر\.?س\.?|ريال|AED|USD|درهم)?\s*$/iu,
    )
    if (!priceMatch?.[1]) {
      if (clean.length <= 80 && !/[.!؟?،؛]/.test(clean)) category = clean
      continue
    }
    const beforePrice = clean.slice(0, priceMatch.index).replace(/[-–—|:]\s*$/, '').trim()
    const separator = beforePrice.search(/\s[-–—|:]\s/)
    const name = cleanText(separator >= 0 ? beforePrice.slice(0, separator) : beforePrice)
    const description = separator >= 0
      ? cleanText(beforePrice.slice(separator).replace(/^\s[-–—|:]\s*/, '')) || null
      : null
    if (name.length < 2) continue
    items.push({
      name,
      price: parsePrice(` ${priceMatch[1]} `),
      category,
      description,
    })
  }
  return items.slice(0, MAX_EXTRACTED_ITEMS)
}

async function extractPdfText(bytes: Uint8Array): Promise<string> {
  const raw = bytesToLatin1(bytes)
  if (!raw.startsWith('%PDF-')) throw new Error('INVALID_PDF')
  const chunks: string[] = []
  let decompressedBytes = 0
  const streamPattern = /<<(.*?)>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g
  for (const match of raw.matchAll(streamPattern)) {
    const dictionary = match[1] ?? ''
    const stream = match[2] ?? ''
    if (/\/FlateDecode/.test(dictionary)) {
      if (/\/Subtype\s*\/Image\b|\/ImageMask\s+true/.test(dictionary)) continue
      const compressed = Uint8Array.from(stream, (character) => character.charCodeAt(0))
      const decompressed = await decompressPdfStream(compressed, MAX_INGEST_BYTES - decompressedBytes)
      decompressedBytes += decompressed.byteLength
      chunks.push(bytesToLatin1(decompressed))
    } else {
      chunks.push(stream)
    }
  }
  chunks.push(raw)
  const operators = chunks.join('\n')
  const strings: string[] = []
  const textOperators = /\(((?:\\.|[^\\)])*)\)\s*Tj|<([0-9a-f\s]+)>\s*Tj|\[((?:.|\n)*?)\]\s*TJ/g
  for (const match of operators.matchAll(textOperators)) {
    const content = match[1] ?? match[3] ?? ''
    for (const part of content.matchAll(/\(((?:\\.|[^\\)])*)\)/g)) {
      strings.push((part[1] ?? '').replace(/\\([()\\])/g, '$1').replace(/\\[nrt]/g, ' '))
    }
    if (match[1]) strings.push(match[1].replace(/\\([()\\])/g, '$1'))
    if (match[2]) strings.push(decodePdfHex(match[2]))
    for (const part of content.matchAll(/<([0-9a-f\s]+)>/gi)) strings.push(decodePdfHex(part[1] ?? ''))
  }
  const rawText = strings.join('\n')
  if (rawText.length > MAX_INGEST_TEXT) throw new Error('INGEST_TEXT_TOO_LARGE')
  const text = cleanText(rawText)
  if (!text) throw new Error('PDF_TEXT_NOT_FOUND')
  return text
}

export async function extractKnowledge(input: {
  sourceType: KnowledgeSourceType
  content: string | Uint8Array
  mimeType?: string
}): Promise<KnowledgeExtraction> {
  const sourceType = KnowledgeSourceTypeSchema.parse(input.sourceType)
  let text: string
  if (sourceType === 'pdf') {
    if (!(input.content instanceof Uint8Array)
      || (input.mimeType && input.mimeType !== 'application/pdf')) {
      throw new Error('UNSUPPORTED_INGEST_TYPE')
    }
    assertSize(input.content.byteLength)
    text = await extractPdfText(input.content)
  } else {
    if (typeof input.content !== 'string'
      || (input.mimeType && !['text/plain', 'text/csv', 'text/html'].includes(input.mimeType))) {
      throw new Error('UNSUPPORTED_INGEST_TYPE')
    }
    assertSize(new TextEncoder().encode(input.content).byteLength)
    if (input.content.length > MAX_INGEST_TEXT) throw new Error('INGEST_TEXT_TOO_LARGE')
    text = cleanText(input.content)
  }
  if (text.length > MAX_INGEST_TEXT) throw new Error('INGEST_TEXT_TOO_LARGE')
  const items = sourceType === 'price_sheet' || /(?:^|[\n\r])\s*(?:name|product|item|الاسم|المنتج)\s*[,;\t]/i.test(text)
    ? csvItems(text)
    : textItems(text)
  return {
    items,
    facts: extractFacts(text),
    summary: text.slice(0, 2_000),
  }
}
