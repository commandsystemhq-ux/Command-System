import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { SUBSCRIPTION_PLANS, TOKEN_TOPUP_PACKS } from '../../src/lib/billing/plans'
import {
  createCreemAdapter,
  getBillingProvider,
  normalizeCreemEvent,
  processCreemWebhook,
  verifyCreemWebhookSignature,
  type BillingRpcClient,
} from '../../src/server/billing/providers'
import { getTokenPackPrice, reviewManualPayment, submitManualPayment } from '../../src/server/billing/manualPayments'
import { createP0Database, setAuthUser } from '../helpers/pglite'

const OWNER = '63000000-0000-4000-8000-000000000001'

function creemSignature(body: string, secret: string) {
  return createHmac('sha256', secret).update(body).digest('hex')
}

function createRpcClient() {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const seenEvents = new Set<string>()
  const client: BillingRpcClient = {
    async rpc(name, args) {
      calls.push({ name, args })
      if (name === 'record_billing_event') {
        const key = `${args.p_provider}:${args.p_external_event_id}`
        seenEvents.add(key)
      }
      return { data: `rpc-${calls.length}`, error: null }
    },
  }
  return { client, calls, seenEvents }
}

describe('platform billing adapters and token top-ups', () => {
  it('verifies Creem HMAC signatures strictly and normalizes lifecycle events', () => {
    const body = JSON.stringify({
      id: 'evt-1',
      eventType: 'subscription.active',
      data: {
        subscription: {
          id: 'sub-1',
          status: 'active',
          current_period_end: '2027-01-27T00:00:00.000Z',
        },
        metadata: { organization_id: 'org-1', plan_code: 'growth' },
      },
    })
    const signature = creemSignature(body, 'creem-secret')
    expect(verifyCreemWebhookSignature(body, signature, 'creem-secret')).toBe(true)
    expect(verifyCreemWebhookSignature(body, signature, undefined)).toBe(false)
    expect(verifyCreemWebhookSignature(body, null, 'creem-secret')).toBe(false)
    expect(verifyCreemWebhookSignature(body, 'bad-signature', 'creem-secret')).toBe(false)
    expect(verifyCreemWebhookSignature(`${body} `, signature, 'creem-secret')).toBe(false)
    expect(normalizeCreemEvent(JSON.parse(body))).toMatchObject({
      provider: 'creem',
      externalEventId: 'evt-1',
      eventType: 'subscription.active',
      organizationId: 'org-1',
      subscriptionId: 'sub-1',
      subscriptionStatus: 'active',
      planCode: 'growth',
    })
    expect(normalizeCreemEvent({
      id: 'evt-2',
      type: 'subscription.canceled',
      data: { subscription: { id: 'sub-1' }, metadata: { organization_id: 'org-1', plan_code: 'growth' } },
    }).subscriptionStatus).toBe('canceled')
  })

  it('records duplicate provider events idempotently and upserts subscription lifecycle state', async () => {
    const body = JSON.stringify({
      id: 'evt-idempotent',
      event_type: 'subscription.paid',
      data: {
        subscription: { id: 'sub-2', status: 'active', period_end: '2027-02-01T00:00:00.000Z' },
        metadata: { organization_id: 'org-2', plan_code: 'pro' },
      },
    })
    const adapter = createCreemAdapter({ webhookSecret: 'secret' })
    const rpc = createRpcClient()
    await processCreemWebhook(body, creemSignature(body, 'secret'), rpc.client, adapter)
    await processCreemWebhook(body, creemSignature(body, 'secret'), rpc.client, adapter)
    expect(rpc.seenEvents.size).toBe(1)
    expect(rpc.calls.filter((call) => call.name === 'record_billing_event')).toHaveLength(2)
    expect(rpc.calls.filter((call) => call.name === 'upsert_billing_subscription')).toHaveLength(2)
    expect(rpc.calls[1].args).toMatchObject({
      p_org_id: 'org-2',
      p_external_subscription_id: 'sub-2',
      p_status: 'active',
      p_plan_code: 'pro',
    })
  })

  it('enforces billing event and subscription idempotency in the P2 database RPCs', async () => {
    const db = await createP0Database()
    await setAuthUser(db, OWNER)
    await db.exec(`select create_organization('Billing Idempotency', 'billing-idempotency')`)
    const organizationId = (await db.query<{ id: string }>(
      `select id from organizations where slug = 'billing-idempotency'`,
    )).rows[0].id
    const eventIds = await db.query<{ first_id: string; second_id: string }>(`
      select
        record_billing_event('${organizationId}', 'creem', 'event-idem', 'subscription.active') as first_id,
        record_billing_event('${organizationId}', 'creem', 'event-idem', 'subscription.active') as second_id
    `)
    expect(eventIds.rows[0].first_id).toBe(eventIds.rows[0].second_id)
    const subscriptionIds = await db.query<{ first_id: string; second_id: string }>(`
      select
        upsert_billing_subscription('${organizationId}', 'creem', 'sub-idem', 'active', 'starter') as first_id,
        upsert_billing_subscription('${organizationId}', 'creem', 'sub-idem', 'active', 'starter') as second_id
    `)
    expect(subscriptionIds.rows[0].first_id).toBe(subscriptionIds.rows[0].second_id)
    expect((await db.query<{ count: number }>(
      `select count(*) as count from billing_events where organization_id = '${organizationId}'`,
    )).rows[0].count).toBe(1)
    expect((await db.query<{ count: number }>(
      `select count(*) as count from billing_subscriptions where organization_id = '${organizationId}'`,
    )).rows[0].count).toBe(1)
    const requestId = (await db.query<{ id: string }>(`
      select submit_manual_payment('${organizationId}', 35, 'instapay:atomic-1') as id
    `)).rows[0].id
    const startingLimit = (await db.query<{ monthly_token_limit: number }>(
      `select monthly_token_limit from organization_usage_limits where organization_id = '${organizationId}'`,
    )).rows[0].monthly_token_limit
    await db.exec(`
      select approve_manual_payment_with_topup(
        '${organizationId}', '${requestId}', 'manual-payment:${requestId}', 2000000, 35
      );
      select approve_manual_payment_with_topup(
        '${organizationId}', '${requestId}', 'manual-payment:${requestId}', 2000000, 35
      );
    `)
    expect((await db.query<{ status: string }>(
      `select status from manual_payment_requests where id = '${requestId}'`,
    )).rows[0].status).toBe('approved')
    expect(Number((await db.query<{ monthly_token_limit: number }>(
      `select monthly_token_limit from organization_usage_limits where organization_id = '${organizationId}'`,
    )).rows[0].monthly_token_limit)).toBe(startingLimit + 2_000_000)
  })

  it('builds Creem checkout sessions and fails closed for unwired provider signatures', async () => {
    let observed: { url: string; init: RequestInit } | undefined
    const adapter = createCreemAdapter({
      apiKey: 'test-api-key',
      productId: 'prod-growth',
      fetcher: async (input, init) => {
        observed = { url: String(input), init: init ?? {} }
        return new Response(JSON.stringify({
          id: 'checkout-1',
          checkout_url: 'https://checkout.creem.io/checkout-1',
        }), { status: 200 })
      },
    })
    await expect(adapter.createCheckout({
      organizationId: 'org-1',
      planCode: 'growth',
      customerEmail: 'billing@example.test',
      successUrl: 'https://command.example.test/billing/success',
    })).resolves.toEqual({
      checkoutId: 'checkout-1',
      checkoutUrl: 'https://checkout.creem.io/checkout-1',
    })
    expect(observed?.url).toBe('https://api.creem.io/v1/checkouts')
    expect(observed?.init.headers).toMatchObject({ 'x-api-key': 'test-api-key' })
    expect(JSON.parse(String(observed?.init.body))).toMatchObject({
      product_id: 'prod-growth',
      metadata: { organization_id: 'org-1', plan_code: 'growth' },
    })
    expect(() => getBillingProvider('polar').verifyWebhook('{}', 'unverified')).toThrow(/NOT_CONFIGURED/)
    expect(() => getBillingProvider('whop').normalizeWebhook({})).toThrow(/NOT_CONFIGURED/)
  })

  it('submits InstaPay, Payoneer, and bank-transfer requests and applies approved top-ups through RPCs', async () => {
    const rpc = createRpcClient()
    const methods = ['instapay', 'payoneer', 'bank_transfer'] as const
    const ids = []
    for (const method of methods) {
      ids.push(await submitManualPayment(rpc.client, {
        organizationId: 'org-1',
        amountUsd: 35,
        method,
        reference: `reference-${method}`,
      }))
    }
    expect(ids).toHaveLength(3)
    await expect(reviewManualPayment(rpc.client, {
      organizationId: 'org-1',
      requestId: ids[0],
      approve: true,
      topupPackId: 'tokens_2m',
    })).resolves.toEqual({ tokensApplied: 2_000_000, budgetCreditUsd: 35 })
    expect(rpc.calls.find((call) => call.name === 'submit_manual_payment')?.args.p_reference)
      .toBe('instapay:reference-instapay')
    expect(rpc.calls.find((call) => call.name === 'approve_manual_payment_with_topup')?.args).toMatchObject({
      p_org_id: 'org-1',
      p_idempotency_key: `manual-payment:${ids[0]}`,
      p_token_amount: 2_000_000,
      p_budget_credit_usd: 35,
    })
    await expect(reviewManualPayment(rpc.client, {
      organizationId: 'org-1',
      requestId: ids[1],
      approve: false,
      topupPackId: 'tokens_500k',
    })).resolves.toEqual({ tokensApplied: 0, budgetCreditUsd: 0 })
  })

  it('publishes configured plans and exact top-up token/price/credit calculations', () => {
    expect(SUBSCRIPTION_PLANS.map((plan) => [plan.id, plan.monthlyUsd])).toEqual([
      ['starter', 199],
      ['growth', 299],
      ['pro', 399],
    ])
    expect(TOKEN_TOPUP_PACKS.map((pack) => [pack.tokens, pack.priceUsd, pack.budgetCreditUsd])).toEqual([
      [500_000, 10, 10],
      [2_000_000, 35, 35],
      [5_000_000, 75, 75],
    ])
    expect(getTokenPackPrice('tokens_5m').tokens).toBe(5_000_000)
    expect(() => getTokenPackPrice('unknown')).toThrow('TOKEN_TOPUP_PACK_NOT_FOUND')
  })
})
