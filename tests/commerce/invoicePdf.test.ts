import { describe, expect, it } from 'vitest'
import {
  escapeHtml,
  generateMinimalPdf,
  renderInvoiceHtml,
} from '../../src/lib/commerce/invoicePdf'

describe('P4-A invoice output', () => {
  it('escapes invoice fields and emits RTL Arabic/English printable HTML', () => {
    expect(escapeHtml('<b>"مرحبًا"&</b>')).toBe('&lt;b&gt;&quot;مرحبًا&quot;&amp;&lt;/b&gt;')
    const html = renderInvoiceHtml({
      invoiceNumber: 'INV-<1>',
      brandingName: '<شركة الأمان>',
      branch: 'فرع الرياض',
      currency: 'SAR',
      locale: 'ar',
      lineItems: [{ name: 'خدمة <مميزة>', quantity: 2, unitMinor: 5000 }],
      taxMinor: 1500,
      totalMinor: 11500,
      paymentUrl: 'javascript:alert(1)',
      paymentNumber: 'PAY"><123',
    })
    expect(html).toContain('dir="rtl"')
    expect(html).toContain('&lt;شركة الأمان&gt;')
    expect(html).toContain('&lt;مميزة&gt;')
    expect(html).not.toContain('javascript:')
  })

  it('creates deterministic valid minimal PDF bytes without Chromium', () => {
    const input = {
      invoiceNumber: 'INV-1',
      brandingName: 'Apex Fit',
      branch: 'Riyadh',
      currency: 'SAR',
      lineItems: [{ name: 'Training', quantity: 1, unitMinor: 10_000 }],
      taxMinor: 1500,
      totalMinor: 11_500,
    }
    const first = generateMinimalPdf(input)
    const second = generateMinimalPdf(input)
    expect(first).toEqual(second)
    expect(new TextDecoder().decode(first.slice(0, 8))).toBe('%PDF-1.4')
    expect(new TextDecoder().decode(first.slice(-5))).toBe('%%EOF')
  })
})
