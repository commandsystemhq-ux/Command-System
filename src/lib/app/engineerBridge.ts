import type { CRMRecord } from '../../components/P1Views'
import { generateMinimalPdf, renderInvoiceHtml, type InvoiceData } from '../commerce/invoicePdf'
import { calculateTotals, type CalculatedTotals } from '../commerce/moneyAndVat'
import type { AudienceContact } from '../commerce/smartBroadcasts'
import type { InvoiceDraft } from './engineer'

const NO_PHONE = new Set(['', 'غير محدد'])

/** Maps a CRM card to the audience shape used by Smart Broadcasts (opt-out stays explicit). */
export function recordToContact(record: CRMRecord): AudienceContact {
  const data = record.data ?? {}
  const phone = record.phone.trim()
  return {
    recordId: record.id,
    name: record.contactName || null,
    phone: NO_PHONE.has(phone) ? null : phone,
    stage: record.stage,
    leadTemperature: null,
    dialect: null,
    branchCode: null,
    tags: [],
    optedOut: data.opted_out === true || data.marketing_opt_in === false,
    fields: {},
  }
}

export interface InvoiceBundle {
  totals: CalculatedTotals
  invoice: InvoiceData
}

export function buildInvoiceBundle(input: { draft: InvoiceDraft; number: string; businessName: string }): InvoiceBundle {
  const totals = calculateTotals({
    lineItems: input.draft.items,
    taxRateBps: input.draft.taxRateBps,
    taxInclusive: false,
    currency: input.draft.currency,
  })
  const invoice: InvoiceData = {
    docType: 'invoice',
    invoiceNumber: input.number,
    brandingName: input.businessName,
    customerName: input.draft.customer,
    currency: input.draft.currency,
    locale: 'ar',
    taxRateBps: input.draft.taxRateBps,
    taxInclusive: false,
    lineItems: totals.lines.map((line) => ({
      name: line.name ?? 'خدمة',
      quantity: line.quantity,
      unitMinor: line.unitPriceMinor,
      totalMinor: line.lineTotalMinor,
    })),
    subtotalMinor: totals.subtotalMinor,
    taxMinor: totals.taxMinor,
    totalMinor: totals.totalMinor,
  }
  return { totals, invoice }
}

function triggerBlobUrl(blob: Blob, action: (url: string) => void) {
  const url = URL.createObjectURL(blob)
  action(url)
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export function openInvoicePreview(invoice: InvoiceData): void {
  const html = renderInvoiceHtml(invoice)
  triggerBlobUrl(new Blob([html], { type: 'text/html;charset=utf-8' }), (url) => {
    window.open(url, '_blank', 'noopener,noreferrer')
  })
}

export function downloadInvoicePdf(invoice: InvoiceData): void {
  const bytes = generateMinimalPdf(invoice)
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  triggerBlobUrl(new Blob([buffer], { type: 'application/pdf' }), (url) => {
    const link = document.createElement('a')
    link.href = url
    link.download = `${invoice.invoiceNumber}.pdf`
    link.click()
  })
}
