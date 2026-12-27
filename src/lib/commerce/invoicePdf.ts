export interface InvoiceLineItem {
  name: string
  quantity: number
  unitMinor: number
  totalMinor?: number
  description?: string
}

export interface InvoiceData {
  invoiceNumber: string
  docType?: 'invoice' | 'quote'
  taxNumber?: string
  taxRateBps?: number
  taxInclusive?: boolean
  logoUrl?: string
  issueDate?: string
  dueDate?: string
  brandingName?: string
  brandName?: string
  branchName?: string
  branch?: string
  currency: string
  lineItems?: readonly InvoiceLineItem[]
  items?: readonly InvoiceLineItem[]
  subtotalMinor?: number
  netMinor?: number
  taxMinor?: number
  vatMinor?: number
  totalMinor: number
  paymentUrl?: string
  paymentNumber?: string
  customerName?: string
  customerAddress?: string
  locale?: 'ar' | 'en'
  rtl?: boolean
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function escapeHtmlText(value: unknown): string {
  return escapeHtml(value)
}


export function formatInvoiceMinor(minor: number, currency: string, locale: 'ar' | 'en' = 'en'): string {
  const normalized = currency.toUpperCase()
  const exponent = ({ SAR: 2, AED: 2, EGP: 2, EUR: 2, USD: 2, KWD: 3, BHD: 3, OMR: 3 } as Record<string, number>)[normalized] ?? 2
  const major = (minor / (10 ** exponent)).toFixed(exponent)
  return locale === 'ar'
    ? `${major} ${normalized}`
    : `${normalized} ${major}`
}

function formatRatePercent(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`
}

function safePaymentUrl(value: string | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

export function renderInvoiceHtml(input: InvoiceData): string {
  const items = input.lineItems ?? input.items ?? []
  const brand = input.brandingName ?? input.brandName ?? 'Command System'
  const branch = input.branchName ?? input.branch
  const rtl = input.rtl ?? input.locale === 'ar'
  const dir = rtl ? 'rtl' : 'ltr'
  const paymentUrl = safePaymentUrl(input.paymentUrl)
  const quote = input.docType === 'quote'
  const docLabel = quote ? (rtl ? 'عرض سعر' : 'Quote') : (rtl ? 'فاتورة' : 'Invoice')
  const logoUrl = safePaymentUrl(input.logoUrl)
  const ratePart = input.taxRateBps === undefined
    ? ''
    : ` (${formatRatePercent(input.taxRateBps)}${input.taxInclusive ? (rtl ? ' شامل' : ' incl.') : ''})`
  const subtotal = input.subtotalMinor ?? input.netMinor ?? items.reduce((sum, item) => sum + (item.totalMinor ?? item.quantity * item.unitMinor), 0)
  const tax = input.taxMinor ?? input.vatMinor ?? 0
  const rows = items.map((item) => {
    const total = item.totalMinor ?? item.quantity * item.unitMinor
    return `<tr><td>${escapeHtml(item.name)}</td><td>${escapeHtml(item.quantity)}</td><td>${escapeHtml(formatInvoiceMinor(item.unitMinor, input.currency, input.locale))}</td><td>${escapeHtml(formatInvoiceMinor(total, input.currency, input.locale))}</td></tr>`
  }).join('')
  const numberRow = input.paymentNumber
    ? `<p><strong>${rtl ? 'رقم الدفع' : 'Payment number'}:</strong> ${escapeHtml(input.paymentNumber)}</p>`
    : ''
  const urlRow = paymentUrl
    ? `<p><strong>${rtl ? 'رابط الدفع' : 'Payment URL'}:</strong> <a href="${escapeHtml(paymentUrl)}">${escapeHtml(paymentUrl)}</a></p>`
    : ''
  return `<!doctype html>
<html lang="${rtl ? 'ar' : 'en'}" dir="${dir}">
<head><meta charset="utf-8"><title>${escapeHtml(input.invoiceNumber)}</title>
<style>
body{font-family:Arial,Tahoma,sans-serif;max-width:800px;margin:24px auto;color:#111}
header{border-bottom:2px solid #0f766e;margin-bottom:16px}table{width:100%;border-collapse:collapse}
th,td{border:1px solid #bbb;padding:8px;text-align:${rtl ? 'right' : 'left'}}th{background:#eef6f5}
.totals{text-align:${rtl ? 'left' : 'right'};margin-top:12px}a{overflow-wrap:anywhere}
</style></head>
<body><header>${logoUrl ? `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(brand)}" height="48">` : ''}<h1>${escapeHtml(brand)}</h1>${branch ? `<p>${escapeHtml(branch)}</p>` : ''}${input.taxNumber ? `<p>${rtl ? 'الرقم الضريبي' : 'Tax number'}: ${escapeHtml(input.taxNumber)}</p>` : ''}</header>
<h2>${docLabel} ${escapeHtml(input.invoiceNumber)}</h2>
${input.issueDate ? `<p>${rtl ? 'التاريخ' : 'Issue date'}: ${escapeHtml(input.issueDate)}</p>` : ''}
${input.dueDate ? `<p>${rtl ? 'تاريخ الاستحقاق' : 'Due date'}: ${escapeHtml(input.dueDate)}</p>` : ''}
${input.customerName ? `<p>${rtl ? 'العميل' : 'Customer'}: ${escapeHtml(input.customerName)}</p>` : ''}
${input.customerAddress ? `<p>${escapeHtml(input.customerAddress)}</p>` : ''}
<table><thead><tr><th>${rtl ? 'الصنف' : 'Item'}</th><th>${rtl ? 'الكمية' : 'Qty'}</th><th>${rtl ? 'سعر الوحدة' : 'Unit price'}</th><th>${rtl ? 'الإجمالي' : 'Total'}</th></tr></thead><tbody>${rows}</tbody></table>
<div class="totals"><p>${rtl ? 'المجموع قبل الضريبة' : 'Subtotal'}: ${escapeHtml(formatInvoiceMinor(subtotal, input.currency, input.locale))}</p>
<p>${rtl ? 'ضريبة القيمة المضافة' : 'VAT'}${ratePart}: ${escapeHtml(formatInvoiceMinor(tax, input.currency, input.locale))}</p>
<p><strong>${rtl ? 'الإجمالي' : 'Total'}: ${escapeHtml(formatInvoiceMinor(input.totalMinor, input.currency, input.locale))}</strong></p></div>
${numberRow}${urlRow}</body></html>`
}

export function invoiceToPrintableHtml(input: InvoiceData): string {
  return renderInvoiceHtml(input)
}

export function generateInvoiceHtml(input: InvoiceData): string {
  return renderInvoiceHtml(input)
}

function pdfEscape(value: string): string {
  return value.replace(/[^\x20-\x7e]/g, '?').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)').replace(/[\r\n]+/g, ' ')
}

function pdfStreamLines(input: InvoiceData): string[] {
  const brand = input.brandingName ?? input.brandName ?? 'Command System'
  const branch = input.branchName ?? input.branch
  const lines = [
    `${input.docType === 'quote' ? 'Quote' : 'Invoice'} ${input.invoiceNumber}`,
    brand,
  ]
  if (branch) lines.push(branch)
  if (input.taxNumber) lines.push(`Tax number: ${input.taxNumber}`)
  if (input.issueDate) lines.push(`Issue date: ${input.issueDate}`)
  if (input.dueDate) lines.push(`Due date: ${input.dueDate}`)
  for (const item of input.lineItems ?? input.items ?? []) {
    lines.push(`${item.name} x${item.quantity} ${formatInvoiceMinor(item.unitMinor, input.currency, 'en')}`)
  }
  if (input.taxMinor !== undefined || input.vatMinor !== undefined) {
    const rate = input.taxRateBps === undefined ? '' : ` (${formatRatePercent(input.taxRateBps)})`
    lines.push(`VAT${rate} ${formatInvoiceMinor(input.taxMinor ?? input.vatMinor ?? 0, input.currency, 'en')}`)
  }
  lines.push(`Total ${formatInvoiceMinor(input.totalMinor, input.currency, 'en')}`)
  if (input.paymentNumber) lines.push(`Payment number: ${input.paymentNumber}`)
  const paymentUrl = safePaymentUrl(input.paymentUrl)
  if (paymentUrl) lines.push(`Payment URL: ${paymentUrl}`)
  return lines
}

export function generateMinimalPdf(input: InvoiceData): Uint8Array {
  const encoder = new TextEncoder()
  const pagesLines = pdfStreamLines(input).slice(0, 40)
  const streamLines = ['BT', '/F1 12 Tf', '50 780 Td']
  for (let index = 0; index < pagesLines.length; index += 1) {
    if (index > 0) streamLines.push('0 -18 Td')
    streamLines.push(`(${pdfEscape(pagesLines[index])}) Tj`)
  }
  streamLines.push('ET')
  const stream = streamLines.join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${encoder.encode(stream).length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = [0]
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(encoder.encode(pdf).length)
    pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`
  }
  const xrefOffset = encoder.encode(pdf).length
  pdf += `xref\n0 ${objects.length + 1}\n`
  pdf += '0000000000 65535 f \n'
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`
  return encoder.encode(pdf)
}

export function createMinimalPdf(input: InvoiceData): Uint8Array {
  return generateMinimalPdf(input)
}

export function generateInvoicePdf(input: InvoiceData): Uint8Array {
  return generateMinimalPdf(input)
}

export const renderInvoicePdf = generateInvoicePdf
