import { describe, expect, it } from 'vitest'
import { createP0Database, setAuthUser } from '../helpers/pglite'

const UUID_A_OWNER = '10000000-0000-4000-8000-000000000001'
const UUID_A_MANAGER = '10000000-0000-4000-8000-000000000002'
const UUID_A_AGENT = '10000000-0000-4000-8000-000000000003'
const UUID_A_VIEWER = '10000000-0000-4000-8000-000000000004'
const UUID_B_OWNER = '20000000-0000-4000-8000-000000000001'
const UUID_C = '30000000-0000-4000-8000-000000000001'

describe('P0 multi-tenant isolation', () => {
  it('enforces allow/deny matrix across tenant RPC and RLS', async () => {
    const db = await createP0Database()

    await setAuthUser(db, UUID_A_OWNER)
    await db.exec(`
      select create_organization('Organization A', 'org-a');
    `)
    const orgAResult = await db.query<{ id: string }>(
      "select id from organizations where slug = 'org-a'",
    )
    const orgA = orgAResult.rows[0].id

    await db.exec(`
      select add_or_update_member('${orgA}', '${UUID_A_MANAGER}', 'manager');
      select add_or_update_member('${orgA}', '${UUID_A_AGENT}', 'agent');
      select add_or_update_member('${orgA}', '${UUID_A_VIEWER}', 'viewer');
      select upsert_organization_secret(
        '${orgA}', 'openai', 'production',
        'ciphertext-a', 'iv-a', 'tag-a', 1, 'sk-a••••9f2c'
      );
    `)

    await setAuthUser(db, UUID_B_OWNER)
    await db.exec(`select create_organization('Organization B', 'org-b');`)
    const orgBResult = await db.query<{ id: string }>(
      "select id from organizations where slug = 'org-b'",
    )
    const orgB = orgBResult.rows[0].id

    await setAuthUser(db, UUID_A_OWNER)
    const orgRows = await db.query<{ slug: string }>('select slug from organizations')
    expect(orgRows.rows.map((row) => row.slug)).toEqual(['org-a'])

    await setAuthUser(db, UUID_C)
    await expect(db.query('select * from organizations')).resolves.toEqual(
      expect.objectContaining({ rows: [] }),
    )
    await expect(db.exec(`
      select add_or_update_member('${orgA}', '${UUID_C}', 'agent');
    `)).rejects.toThrow()

    await setAuthUser(db, UUID_A_VIEWER)
    await expect(db.exec(`
      select add_or_update_member('${orgA}', '${UUID_C}', 'agent');
    `)).rejects.toThrow()
    await expect(db.exec(`
      select upsert_organization_secret('${orgA}', 'test', 'label', 'c', 'i', 't', 1, '••••');
    `)).rejects.toThrow()
    await expect(db.exec(`
      select update_usage_limits('${orgA}', 100, 5, 80, true);
    `)).rejects.toThrow()

    await setAuthUser(db, UUID_A_AGENT)
    const agentSecrets = await db.query(
      `select * from list_organization_secrets('${orgA}')`,
    )
    expect(agentSecrets.rows).toEqual([])

    await setAuthUser(db, UUID_A_MANAGER)
    await expect(db.exec(`
      select update_usage_limits('${orgA}', 100, 5, 80, true);
    `)).rejects.toThrow(/FORBIDDEN/)
    await expect(db.exec(`
      select remove_member('${orgA}', '${UUID_A_OWNER}');
    `)).rejects.toThrow(/FORBIDDEN/)

    await setAuthUser(db, UUID_A_OWNER)
    await expect(db.exec(`
      select remove_member('${orgA}', '${UUID_A_OWNER}');
    `)).rejects.toThrow(/LAST_OWNER/)

    await db.exec(`
      select update_usage_limits('${orgA}', 10000, 10.000000, 80, true);
    `)
    await db.exec(`
      select record_ai_usage('${orgA}', 'faq_simple', 'fast', 'gpt-4o-mini', 5000, 3001, 0.500000);
    `)
    const usage = await db.query<{ current_period_tokens: number; current_period_cost_usd: string }>(
      'select current_period_tokens, current_period_cost_usd from organization_usage_limits',
    )
    expect(usage.rows[0].current_period_tokens).toBe(8001)
    expect(Number(usage.rows[0].current_period_cost_usd)).toBe(0.5)

    await db.exec(`
      select record_ai_usage('${orgA}', 'faq_simple', 'fast', 'gpt-4o-mini', 1001, 0, 0.100000);
    `)
    const warning = await db.query<{ action: string }>(
      "select action from audit_logs where action = 'usage.warning'",
    )
    expect(warning.rows.length).toBeGreaterThan(0)

    await expect(db.exec(`
      select record_ai_usage('${orgA}', 'security_audit', 'reasoning', 'o3-mini', 5000, 100, 10.000000);
    `)).rejects.toThrow(/QUOTA_EXCEEDED/)

    const secretRows = await db.query<Record<string, unknown>>(
      `select * from list_organization_secrets('${orgA}')`,
    )
    expect(Object.keys(secretRows.rows[0]).sort()).not.toContain('ciphertext')
    expect(Object.keys(secretRows.rows[0]).sort()).not.toContain('iv')
    expect(Object.keys(secretRows.rows[0]).sort()).not.toContain('auth_tag')

    await expect(db.exec(`
      insert into organization_members (organization_id, user_id, role)
      values ('${orgA}', '${UUID_C}', 'agent');
    `)).rejects.toThrow()

    await expect(db.exec(`
      update organizations set name = 'changed' where id = '${orgA}';
    `)).rejects.toThrow()

    await expect(db.exec(`
      update audit_logs set action = 'changed';
    `)).rejects.toThrow()
    await expect(db.exec(`
      delete from audit_logs;
    `)).rejects.toThrow()

    await setAuthUser(db, UUID_B_OWNER)
    const bMemberRows = await db.query<{ organization_id: string }>(
      'select organization_id from organization_members',
    )
    expect(bMemberRows.rows.every((row) => row.organization_id === orgB)).toBe(true)
  })
})
