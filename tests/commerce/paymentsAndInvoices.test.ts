import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { generateMinimalPdf, renderInvoiceHtml } from '../../src/lib/commerce/invoicePdf'
import {
  createPaymentProvider,
  verifyMoyasarWebhookSignature,
  verifyPaymobWebhookSignature,
  verifyStripeWebhookSignature,
  verifyTapWebhookSignature,
} from '../../src/server/commerce/paymentProviders'

const hmac = (algorithm: 'sha256' | 'sha512', secret: string, data: string) =>
  createHmac(algorithm, secret).update(data).digest('hex')

describe('payment webhook verification (fail-closed)', () => {
  it('accepts a valid Moyasar signature and rejects invalid, missing, or secret-less input', () => {
    const body = JSON.stringify({ id: 'evt_1', type: 'payment_paid' })
    const valid = hmac('sha256', 'moyasar-secret', body)
    expect(verifyMoyasarWebhookSignature(body, valid, 'moyasar-secret')).toBe(true)
    expect(verifyMoyasarWebhookSignature(body, valid, 'other-secret')).toBe(false)
    expect(verifyMoyasarWebhookSignature(`${body} `, valid, 'moyasar-secret')).toBe(false)
    expect(verifyMoyasarWebhookSignature(body, 'not-hex', 'moyasar-secret')).toBe(false)
    expect(verifyMoyasarWebhookSignature(body, null, 'moyasar-secret')).toBe(false)
    expect(verifyMoyasarWebhookSignature(body, valid, undefined)).toBe(false)
  })

  it('accepts a valid Tap hashstring and rejects tampered amounts', () => {
    const payload = {
      id: 'chg_1',
      amount: 125.5,
      currency: 'SAR',
      status: 'CAPTURED',
      reference: { gateway: 'gw-1', payment: 'pay-1' },
      transaction: { created: '1766862000' },
    }
    const canonical = 'x_idchg_1x_amount125.50x_currencySARx_gateway_referencegw-1'
      + 'x_payment_referencepay-1x_statusCAPTURED' + 'x_created1766862000'
    const signature = hmac('sha256', 'tap-secret', canonical)
    expect(verifyTapWebhookSignature(payload, signature, 'tap-secret')).toBe(true)
    expect(verifyTapWebhookSignature({ ...payload, amount: 1.5 }, signature, 'tap-secret')).toBe(false)
    expect(verifyTapWebhookSignature(payload, signature, 'wrong')).toBe(false)
    expect(verifyTapWebhookSignature(payload, null, 'tap-secret')).toBe(false)
  })

  it('accepts a valid Stripe signature and rejects stale or forged signatures', () => {
    const body = JSON.stringify({ id: 'evt_s1', type: 'checkout.session.completed' })
    const now = 1_766_862_000
    const signed = `${now}.${body}`
    const header = `t=${now},v1=${hmac('sha256', 'whsec_test', signed)}`
    expect(verifyStripeWebhookSignature(body, header, 'whsec_test', undefined, now + 10)).toBe(true)
    expect(verifyStripeWebhookSignature(body, header, 'whsec_test', undefined, now + 3_600)).toBe(false)
    expect(verifyStripeWebhookSignature(body, header, 'whsec_other', undefined, now + 10)).toBe(false)
    expect(verifyStripeWebhookSignature(`${body}x`, header, 'whsec_test', undefined, now + 10)).toBe(false)
    expect(verifyStripeWebhookSignature(body, null, 'whsec_test', undefined, now)).toBe(false)
  })

  it('accepts a valid Paymob HMAC and rejects forged or incomplete payloads', () => {
    const obj = {
      amount_cents: 15000, created_at: '2026-12-27T20:00:00', currency: 'EGP',
      error_occured: false, has_parent_transaction: false, id: 991,
      integration_id: 44, is_3d_secure: true, is_auth: false, is_capture: false,
      is_refunded: false, is_standalone_payment: true, is_voided: false,
      order: { id: 7 }, owner: 12, pending: false,
      source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' }, success: true,
    }
    const canonical = [
      15000, '2026-12-27T20:00:00', 'EGP', false, false, 991, 44, true, false, false,
      false, true, false, 7, 12, false, '2346', 'MasterCard', 'card', true,
    ].map(String).join('')
    const signature = hmac('sha512', 'paymob-secret', canonical)
    expect(verifyPaymobWebhookSignature({ obj }, signature, 'paymob-secret')).toBe(true)
    expect(verifyPaymobWebhookSignature({ obj: { ...obj, success: false } }, signature, 'paymob-secret')).toBe(false)
    expect(verifyPaymobWebhookSignature({ obj }, signature, 'wrong')).toBe(false)
    const { order: _order, ...incomplete } = obj
    expect(verifyPaymobWebhookSignature({ obj: incomplete }, signature, 'paymob-secret')).toBe(false)
  })

  it('normalizes a Stripe checkout completion into a unified payment event', () => {
    const adapter = createPaymentProvider('stripe', { secretKey: '' })
    const event = adapter.normalizeWebhook({
      id: 'evt_s2',
      type: 'checkout.session.completed',
      data: { object: {
        id: 'cs_1', amount_total: 4200, currency: 'usd', payment_status: 'paid',
        metadata: { payment_link_id: 'link-1', document_id: 'doc-1' },
      } },
    })
    expect(event).toMatchObject({
      provider: 'stripe', eventId: 'evt_s2', externalPaymentId: 'cs_1',
      status: 'succeeded', amountMinor: 4200, paymentLinkId: 'link-1', documentId: 'doc-1',
    })
  })
})

describe('payment event status normalization', () => {
  it('never treats an unpaid Stripe checkout completion or a refund as a successful payment', () => {
    const stripe = createPaymentProvider('stripe', { secretKey: '' })
    const unpaid = stripe.normalizeWebhook({
      id: 'evt_u', type: 'checkout.session.completed',
      data: { object: { id: 'cs_u', amount_total: 100, currency: 'usd', payment_status: 'unpaid' } },
    })
    expect(unpaid.status).toBe('pending')
    const refund = stripe.normalizeWebhook({
      id: 'evt_r', type: 'charge.refunded',
      data: { object: { id: 'ch_1', status: 'succeeded', amount: 100, currency: 'usd' } },
    })
    expect(refund.status).toBe('refunded')
  })

  it('maps Paymob transaction flags and converts Tap decimal amounts to minor units', () => {
    const paymob = createPaymentProvider('paymob', { apiKey: '', integrationId: '' })
    expect(paymob.normalizeWebhook({
      type: 'TRANSACTION', obj: { id: 5, success: true, pending: false, amount_cents: 15000, currency: 'EGP' },
    }).status).toBe('succeeded')
    expect(paymob.normalizeWebhook({
      type: 'TRANSACTION', obj: { id: 6, success: false, pending: false, amount_cents: 15000, currency: 'EGP' },
    }).status).toBe('failed')
    const tap = createPaymentProvider('tap', { secretKey: '' })
    expect(tap.normalizeWebhook({
      id: 'chg_9', amount: 125.5, currency: 'SAR', status: 'CAPTURED',
    }).amountMinor).toBe(12550)
    expect(tap.normalizeWebhook({
      id: 'chg_10', amount: 1.234, currency: 'KWD', status: 'CAPTURED',
    }).amountMinor).toBe(1234)
  })
})

describe('branded RTL invoices and PDF output', () => {
  const invoice = {
    docType: 'invoice' as const,
    invoiceNumber: 'INV-2026-001',
    brandingName: 'متجر القمة',
    branch: 'فرع الرياض',
    taxNumber: '300012345600003',
    logoUrl: 'https://cdn.example.test/logo.png',
    currency: 'SAR',
    locale: 'ar' as const,
    taxRateBps: 1500,
    lineItems: [{ name: 'اشتراك شهري', quantity: 2, unitMinor: 5000 }],
    subtotalMinor: 10000,
    taxMinor: 1500,
    totalMinor: 11500,
    paymentUrl: 'https://pay.example.test/checkout/abc',
  }

  it('renders RTL Arabic HTML with branding, branch, tax number, VAT breakdown, and payment link', () => {
    const html = renderInvoiceHtml(invoice)
    expect(html).toContain('dir="rtl"')
    expect(html).toContain('متجر القمة')
    expect(html).toContain('فرع الرياض')
    expect(html).toContain('300012345600003')
    expect(html).toContain('(15%)')
    expect(html).toContain('11500'.replace('11500', '115.00 SAR'))
    expect(html).toContain('https://pay.example.test/checkout/abc')
    expect(html).toContain('logo.png')
  })

  it('labels quotes differently and blocks unsafe link schemes', () => {
    const html = renderInvoiceHtml({
      ...invoice,
      docType: 'quote',
      paymentUrl: 'javascript:alert(1)',
      logoUrl: 'data:image/png;base64,AAAA',
    })
    expect(html).toContain('عرض سعر')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('data:image')
  })

  it('emits deterministic, structurally valid PDF bytes with a correct xref table', () => {
    const first = generateMinimalPdf(invoice)
    const second = generateMinimalPdf(invoice)
    expect(first).toEqual(second)
    const text = new TextDecoder('latin1').decode(first)
    expect(text.startsWith('%PDF-')).toBe(true)
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true)
    expect(text).toContain('INV-2026-001')
    const xrefStart = Number(/startxref\n(\d+)/.exec(text)?.[1])
    expect(text.slice(xrefStart, xrefStart + 4)).toBe('xref')
    const offsets = [...text.matchAll(/^(\d{10}) 00000 n $/gm)].map((match) => Number(match[1]))
    expect(offsets).toHaveLength(5)
    offsets.forEach((offset, index) => {
      expect(text.slice(offset, offset + `${index + 1} 0 obj`.length)).toBe(`${index + 1} 0 obj`)
    })
  })
})
