import { describe, expect, it, vi } from 'vitest'
import {
  createPaymentProvider,
  type CreatePaymentLinkInput,
  type PaymentCrypto,
  type PaymentProviderName,
} from '../../src/server/commerce/paymentProviders'

const fakeCrypto: PaymentCrypto = {
  hmac: (algorithm) => Buffer.alloc(algorithm === 'sha512' ? 64 : 32, 0xab),
}
const input = {
  amountMinor: 1250,
  currency: 'USD',
  description: 'Monthly plan',
  successUrl: 'https://merchant.example.test/return',
  customerEmail: 'customer@example.test',
  metadata: { payment_link_id: 'link-7', document_id: 'doc-4' },
}

describe('payment provider adapters', () => {
  it('creates deterministic dry-run links when live credentials are absent', async () => {
    const providers: PaymentProviderName[] = ['moyasar', 'tap', 'stripe', 'paymob']
    for (const provider of providers) {
      const fetcher = vi.fn<typeof fetch>()
      const adapter = createPaymentProvider(provider, {
        apiKey: '',
        secretKey: '',
        integrationId: '',
        fetcher,
      })
      const first = await adapter.createPaymentLink(input)
      const second = await adapter.createPaymentLink(input)
      expect(first).toEqual(second)
      expect(first.mode).toBe('dry-run')
      expect(first.url).toContain('dry-run.invalid')
      expect(fetcher).not.toHaveBeenCalled()
    }
  })

  it('creates each provider link with server-side credentials and normalizes safe response data', async () => {
    const cases: Array<{
      provider: PaymentProviderName
      options: { apiKey?: string; secretKey?: string; integrationId?: string }
      response: Record<string, unknown>
      expectedUrl: string
    }> = [
      {
        provider: 'moyasar',
        options: { apiKey: 'moyasar-secret' },
        response: { id: 'moyasar-1', url: 'https://checkout.moyasar.com/pay/1' },
        expectedUrl: 'https://checkout.moyasar.com/pay/1',
      },
      {
        provider: 'tap',
        options: { secretKey: 'tap-secret' },
        response: { id: 'tap-1', transaction: { url: 'https://checkout.tap.company/pay/1' } },
        expectedUrl: 'https://checkout.tap.company/pay/1',
      },
      {
        provider: 'stripe',
        options: { secretKey: 'stripe-secret' },
        response: { id: 'plink_1', url: 'https://checkout.stripe.com/pay/1' },
        expectedUrl: 'https://checkout.stripe.com/pay/1',
      },
      {
        provider: 'paymob',
        options: { apiKey: 'paymob-secret', integrationId: '44' },
        response: { id: 'paymob-1', url: 'https://accept.paymob.com/pay/1' },
        expectedUrl: 'https://accept.paymob.com/pay/1',
      },
    ]
    for (const testCase of cases) {
      const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
        const headers = new Headers(init?.headers)
        expect(headers.get('authorization')).toBeTruthy()
        return Response.json(testCase.response)
      })
      const adapter = createPaymentProvider(testCase.provider, {
        ...testCase.options,
        fetcher,
      })
      const link = await adapter.createPaymentLink(input)
      expect(link.mode).toBe('live')
      expect(link.url).toBe(testCase.expectedUrl)
      expect(link.payload).not.toHaveProperty('secret')
      expect(JSON.stringify(link)).not.toContain('secret')
      expect(fetcher).toHaveBeenCalledOnce()
    }
  })

  it('creates a Stripe Checkout Session with the exact supplied amount and currency', async () => {
    let capturedUrl = ''
    let capturedForm = new URLSearchParams()
    const fetcher: typeof fetch = async (url, init) => {
      capturedUrl = String(url)
      capturedForm = new URLSearchParams(String(init?.body))
      return Response.json({
        id: 'cs_test_exact',
        url: 'https://checkout.stripe.com/c/pay/cs_test_exact',
      })
    }
    const adapter = createPaymentProvider('stripe', {
      secretKey: 'stripe-secret',
      fetcher,
    })
    const link = await adapter.createPaymentLink(input)
    expect(capturedUrl).toBe('https://api.stripe.com/v1/checkout/sessions')
    expect(capturedForm.get('mode')).toBe('payment')
    expect(capturedForm.get('line_items[0][price_data][unit_amount]')).toBe('1250')
    expect(capturedForm.get('line_items[0][price_data][currency]')).toBe('usd')
    expect(capturedForm.get('line_items[0][quantity]')).toBe('1')
    expect(capturedForm.get('success_url')).toBe(input.successUrl)
    expect(link.payload).toMatchObject({ amountMinor: 1250, currency: 'USD' })
    await expect(adapter.createPaymentLink({
      ...input,
      priceId: 'price_unvalidated',
    } as CreatePaymentLinkInput))
      .rejects.toThrow('STRIPE_PRICE_ID_UNSUPPORTED')
  })

  it('validates provider-specific webhook signature headers and normalizes internal metadata', () => {
    const signatureCases = [
      {
        provider: 'moyasar' as const,
        headers: { 'x-moyasar-signature': 'ab'.repeat(32) },
        payload: {
          id: 'payment-1',
          event_id: 'event-1',
          event: 'payment.paid',
          status: 'paid',
          amount: 1250,
          currency: 'usd',
          metadata: { payment_link_id: 'link-7', document_id: 'doc-4', token: 'remove-me' },
          authorization: 'remove-me',
        },
        raw: '{"event":"payment.paid"}',
      },
      {
        provider: 'tap' as const,
        headers: { hashstring: 'ab'.repeat(32) },
        payload: {
          id: 'payment-2',
          event: 'charge.captured',
          amount: 1250,
          currency: 'USD',
          status: 'captured',
          metadata: { payment_link_id: 'link-7' },
        },
        raw: JSON.stringify({
          id: 'payment-2',
          amount: 1250,
          currency: 'USD',
          status: 'CAPTURED',
          customer: {},
        }),
      },
      {
        provider: 'stripe' as const,
        headers: { 'stripe-signature': `t=1700000000,v1=${'ab'.repeat(32)}` },
        payload: {
          id: 'evt-3',
          type: 'payment_intent.succeeded',
          data: { object: { id: 'pi-3', status: 'succeeded', metadata: { document_id: 'doc-4' } } },
        },
        raw: '{"event":"stripe"}',
      },
      {
        provider: 'paymob' as const,
        headers: { 'x-paymob-signature': 'ab'.repeat(64) },
        payload: {
          id: 'event-4',
          type: 'transaction',
          obj: {
            id: 'payment-4',
            status: 'success',
            amount_cents: 1250,
            currency: 'USD',
            metadata: { payment_link_id: 'link-7' },
            created_at: '2026-01-01',
            error_occured: false,
            has_parent_transaction: false,
            integration_id: 44,
            is_3d_secure: true,
            is_auth: false,
            is_capture: true,
            is_refunded: false,
            is_standalone_payment: true,
            is_voided: false,
            order: { id: 20 },
            owner: 10,
            pending: false,
            source_data: { pan: '1234', sub_type: 'Visa', type: 'card' },
            success: true,
          },
        },
        raw: JSON.stringify({
          id: 'event-4',
          obj: {
            amount_cents: 1250,
            created_at: '2026-01-01',
            currency: 'USD',
            error_occured: false,
            has_parent_transaction: false,
            id: 'payment-4',
            integration_id: 44,
            is_3d_secure: true,
            is_auth: false,
            is_capture: true,
            is_refunded: false,
            is_standalone_payment: true,
            is_voided: false,
            order: { id: 20 },
            owner: 10,
            pending: false,
            source_data: { pan: '1234', sub_type: 'Visa', type: 'card' },
            success: true,
          },
        }),
      },
    ]
    for (const item of signatureCases) {
      const adapter = createPaymentProvider(item.provider, {
        webhookSecret: 'webhook-secret',
        crypto: fakeCrypto,
        nowSeconds: () => 1_700_000_000,
      })
      expect(adapter.verifyWebhook(item.raw, item.headers)).toBe(true)
      expect(adapter.verifyWebhook(item.raw, {})).toBe(false)
      const event = adapter.normalizeWebhook(item.payload)
      expect(event.provider).toBe(item.provider)
      expect(event.externalPaymentId).toBeTruthy()
      expect(event.eventId).toBeTruthy()
      expect(event.paymentLinkId ?? event.documentId).toBeTruthy()
      expect(JSON.stringify(event.originalPayload)).not.toContain('remove-me')
    }
  })

  it('fails closed for malformed payloads, stale Stripe signatures, and unsafe hosted URLs', async () => {
    const stripe = createPaymentProvider('stripe', {
      webhookSecret: 'hook',
      crypto: fakeCrypto,
      nowSeconds: () => 1_700_000_000,
    })
    expect(stripe.verifyWebhook('{}', {
      'stripe-signature': `t=1699999000,v1=${'ab'.repeat(32)}`,
    })).toBe(false)
    expect(() => stripe.normalizeWebhook({ type: 'payment_intent.succeeded' })).toThrow()

    const moyasar = createPaymentProvider('moyasar', {
      apiKey: 'live',
      fetcher: async () => Response.json({
        id: 'payment',
        url: 'https://attacker.example.test/fake-checkout',
      }),
    })
    await expect(moyasar.createPaymentLink(input)).rejects.toThrow('MOYASAR_PAYMENT_URL_INVALID')
  })
})
