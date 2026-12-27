import { describe, expect, it } from 'vitest'
import { createP0Database, setAuthUser } from '../helpers/pglite'

const OWNER_A = '51000000-0000-4000-8000-000000000001'
const AGENT_A = '51000000-0000-4000-8000-000000000002'
const MANAGER_A = '51000000-0000-4000-8000-000000000003'
const OWNER_B = '52000000-0000-4000-8000-000000000001'

const P2_TABLES = [
  'whatsapp_channels',
  'conversations',
  'messages',
  'automation_rules',
  'automation_runs',
  'webhook_endpoints',
  'billing_subscriptions',
  'billing_events',
  'manual_payment_requests',
  'token_topup_ledger',
] as const

describe('P2 RLS and RPCs', () => {
  it('isolates all P2 tables by tenant and denies direct client writes', async () => {
    const db = await createP0Database()
    await setAuthUser(db, OWNER_A)
    await db.exec(`
      select create_organization('P2 A', 'p2-a');
      select add_or_update_member((select id from organizations where slug = 'p2-a'), '${AGENT_A}', 'agent');
      select add_or_update_member((select id from organizations where slug = 'p2-a'), '${MANAGER_A}', 'manager');
    `)
    const orgA = (await db.query<{ id: string }>(
      `select id from organizations where slug = 'p2-a'`,
    )).rows[0].id
    await setAuthUser(db, OWNER_B)
    await db.exec(`select create_organization('P2 B', 'p2-b')`)

    await setAuthUser(db, OWNER_A)
    const channelId = (await db.query<{ id: string }>(`
      select upsert_whatsapp_channel('${orgA}', 'Main', '+15550001') as id
    `)).rows[0].id
    await db.exec(`
      select ingest_inbound_message('${orgA}', '${channelId}', 'contact-a', 'Hello', 'seed-a');
    `)
    const conversationId = (await db.query<{ id: string }>(`
      select id from conversations where organization_id = '${orgA}'
    `)).rows[0].id
    const messageId = (await db.query<{ id: string }>(
      `select id from messages where organization_id = '${orgA}'`,
    )).rows[0].id
    const ruleId = (await db.query<{ id: string }>(`
      select upsert_automation_rule('${orgA}', 'Rule', 'no_reply', 'notify') as id
    `)).rows[0].id
    const runId = (await db.query<{ id: string }>(`
      select create_automation_run('${orgA}', '${ruleId}', 'seed-event', '${conversationId}') as id
    `)).rows[0].id
    const paymentId = (await db.query<{ id: string }>(`
      select submit_manual_payment('${orgA}', 20, 'receipt-1') as id
    `)).rows[0].id
    const subscriptionId = (await db.query<{ id: string }>(`
      select upsert_billing_subscription('${orgA}', 'test', 'sub-1', 'active', 'starter') as id
    `)).rows[0].id
    const billingEventId = (await db.query<{ id: string }>(`
      select record_billing_event('${orgA}', 'test', 'event-1', 'paid') as id
    `)).rows[0].id
    const webhookId = (await db.query<{ id: string }>(`
      select upsert_webhook_endpoint('${orgA}', 'test', 'https://example.test/hook') as id
    `)).rows[0].id
    const topupId = (await db.query<{ id: string }>(`
      select id from token_topup_ledger where organization_id = '${orgA}'
    `)).rows[0]?.id ?? (await db.query<{ id: string }>(`
      select apply_token_topup('${orgA}', 'seed-topup', 1000, 'test')
    `)).rows[0].id

    expect([
      channelId, conversationId, messageId, ruleId, runId, paymentId,
      subscriptionId, billingEventId, webhookId, topupId,
    ]).toHaveLength(10)

    await setAuthUser(db, OWNER_A)
    for (const table of P2_TABLES) {
      const visible = await db.query<{ organization_id: string }>(
        `select organization_id from ${table}`,
      )
      expect(visible.rows.length, table).toBeGreaterThan(0)
      expect(visible.rows.every((row) => row.organization_id === orgA), table).toBe(true)
      await expect(db.exec(`insert into ${table} (organization_id) values ('${orgA}')`), table)
        .rejects.toThrow()
    }
    await setAuthUser(db, OWNER_B)
    for (const table of P2_TABLES) {
      await expect(db.query(`select * from ${table}`), table).resolves.toMatchObject({ rows: [] })
    }
    await expect(db.query(`select * from conversations where organization_id = '${orgA}'`))
      .resolves.toMatchObject({ rows: [] })
  })

  it('deduplicates inbound messages, cancels pending no-reply runs, and enforces payment approval', async () => {
    const db = await createP0Database()
    await setAuthUser(db, OWNER_A)
    await db.exec(`
      select create_organization('P2 RPC', 'p2-rpc');
      select add_or_update_member((select id from organizations where slug = 'p2-rpc'), '${AGENT_A}', 'agent');
    `)
    const orgId = (await db.query<{ id: string }>(
      `select id from organizations where slug = 'p2-rpc'`,
    )).rows[0].id
    const channelId = (await db.query<{ id: string }>(`
      select upsert_whatsapp_channel('${orgId}', 'Main', '+15550002') as id
    `)).rows[0].id
    const firstMessage = (await db.query<{ id: string }>(`
      select ingest_inbound_message('${orgId}', '${channelId}', 'contact-b', 'First', 'external-1') as id
    `)).rows[0].id
    const conversationId = (await db.query<{ id: string }>(
      `select id from conversations where organization_id = '${orgId}'`,
    )).rows[0].id
    const ruleId = (await db.query<{ id: string }>(`
      select upsert_automation_rule('${orgId}', 'No reply', 'no_reply', 'remind') as id
    `)).rows[0].id
    const runId = (await db.query<{ id: string }>(`
      select create_automation_run('${orgId}', '${ruleId}', 'event-1', '${conversationId}') as id
    `)).rows[0].id
    expect((await db.query<{ id: string }>(`
      select ingest_inbound_message('${orgId}', '${channelId}', 'contact-b', 'Duplicate', 'external-1') as id
    `)).rows[0].id).toBe(firstMessage)
    await db.exec(`
      select ingest_inbound_message('${orgId}', '${channelId}', 'contact-b', 'Reply', 'external-2');
    `)
    expect((await db.query<{ status: string }>(
      `select status from automation_runs where id = '${runId}'`,
    )).rows[0].status).toBe('cancelled')
    expect((await db.query<{ count: number }>(
      `select count(*) as count from messages where organization_id = '${orgId}'`,
    )).rows[0].count).toBe(2)

    const paymentId = (await db.query<{ id: string }>(`
      select submit_manual_payment('${orgId}', 30, 'proof-2') as id
    `)).rows[0].id
    await setAuthUser(db, AGENT_A)
    await expect(db.exec(`
      select approve_manual_payment('${orgId}', '${paymentId}', true)
    `)).rejects.toThrow(/FORBIDDEN/)
    await expect(db.exec(`
      select approve_manual_payment_with_topup(
        '${orgId}', '${paymentId}', 'manual-payment:${paymentId}', 500000, 10
      )
    `)).rejects.toThrow(/FORBIDDEN/)
    await setAuthUser(db, OWNER_A)
    await db.exec(`select approve_manual_payment('${orgId}', '${paymentId}', true)`)
    expect((await db.query<{ status: string }>(
      `select status from manual_payment_requests where id = '${paymentId}'`,
    )).rows[0].status).toBe('approved')
  })

  it('applies a token top-up atomically and idempotently', async () => {
    const db = await createP0Database()
    await setAuthUser(db, OWNER_A)
    await db.exec(`select create_organization('P2 Topup', 'p2-topup')`)
    const orgId = (await db.query<{ id: string }>(
      `select id from organizations where slug = 'p2-topup'`,
    )).rows[0].id
    const initialLimit = (await db.query<{ monthly_token_limit: number }>(
      `select monthly_token_limit from organization_usage_limits where organization_id = '${orgId}'`,
    )).rows[0].monthly_token_limit
    const initialBudget = Number((await db.query<{ monthly_budget_usd: number }>(
      `select monthly_budget_usd from organization_usage_limits where organization_id = '${orgId}'`,
    )).rows[0].monthly_budget_usd)
    await db.exec(`
      select apply_token_topup('${orgId}', 'purchase-1', 5000, 'manual_payment', 12.50);
      select apply_token_topup('${orgId}', 'purchase-1', 5000, 'manual_payment', 12.50);
    `)
    expect((await db.query<{ monthly_token_limit: number }>(
      `select monthly_token_limit from organization_usage_limits where organization_id = '${orgId}'`,
    )).rows[0].monthly_token_limit).toBe(initialLimit + 5000)
    expect(Number((await db.query<{ monthly_budget_usd: number }>(
      `select monthly_budget_usd from organization_usage_limits where organization_id = '${orgId}'`,
    )).rows[0].monthly_budget_usd)).toBe(initialBudget + 12.5)
    expect((await db.query<{ count: number }>(
      `select count(*) as count from token_topup_ledger where organization_id = '${orgId}'`,
    )).rows[0].count).toBe(1)
  })
})
