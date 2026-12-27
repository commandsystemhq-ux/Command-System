import { describe, expect, it } from 'vitest'
import { createP0Database, setAuthUser } from '../helpers/pglite'

const OWNER_A = '41000000-0000-4000-8000-000000000001'
const MANAGER_A = '41000000-0000-4000-8000-000000000002'
const AGENT_A = '41000000-0000-4000-8000-000000000003'
const VIEWER_A = '41000000-0000-4000-8000-000000000004'
const OWNER_B = '42000000-0000-4000-8000-000000000001'

describe('P1 RLS and tenant RPCs', () => {
  it('scopes all P1 data to its organization and records CRM stage history', async () => {
    const db = await createP0Database()

    await setAuthUser(db, OWNER_A)
    await db.exec(`select create_organization('P1 A', 'p1-a')`)
    const orgA = (await db.query<{ id: string }>(
      `select id from organizations where slug = 'p1-a'`,
    )).rows[0].id
    await db.exec(`
      select add_or_update_member('${orgA}', '${MANAGER_A}', 'manager');
      select add_or_update_member('${orgA}', '${AGENT_A}', 'agent');
      select add_or_update_member('${orgA}', '${VIEWER_A}', 'viewer');
    `)

    await setAuthUser(db, OWNER_B)
    await db.exec(`select create_organization('P1 B', 'p1-b')`)
    const orgB = (await db.query<{ id: string }>(
      `select id from organizations where slug = 'p1-b'`,
    )).rows[0].id

    await setAuthUser(db, OWNER_A)
    const blueprintId = (await db.query<{ id: string }>(`
      select save_system_blueprint(
        '${orgA}',
        '{"crm_entities":[{"key":"contacts","display_name":"Contacts","fields":["name"]}]}'
      ) as id
    `)).rows[0].id
    await db.exec(`
      select patch_system_blueprint('${orgA}', '${blueprintId}', '{"version_label":"current"}');
    `)
    await setAuthUser(db, MANAGER_A)
    await expect(db.exec(`
      select patch_system_blueprint('${orgA}', '${blueprintId}', '{"version_label":"unauthorized"}');
    `)).rejects.toThrow(/FORBIDDEN/)
    await setAuthUser(db, OWNER_A)
    expect((await db.query<{ count: number }>(`
      select sync_crm_entities_from_blueprint('${orgA}', '${blueprintId}') as count
    `)).rows[0].count).toBe(1)

    await setAuthUser(db, AGENT_A)
    const sessionId = (await db.query<{ id: string }>(`
      select create_onboarding_session('${orgA}', '{"source":"setup"}') as id
    `)).rows[0].id
    await db.exec(`
      select append_onboarding_message('${orgA}', '${sessionId}', 'user', 'Set up contacts');
    `)

    const runId = (await db.query<{ id: string }>(`
      select create_sandbox_run('${orgA}', '${blueprintId}', '{"case":"happy-path"}') as id
    `)).rows[0].id
    await db.exec(`
      select record_sandbox_step('${orgA}', '${runId}', 1, 'validate', '{}', '{"ok":true}');
      select save_stress_test_result('${orgA}', '${runId}', true, '{"latency_ms":12}');
      select finalize_sandbox_run('${orgA}', '${runId}', 'succeeded', '{"ok":true}');
    `)

    const entityId = (await db.query<{ id: string }>(
      `select id from crm_entities where organization_id = '${orgA}'`,
    )).rows[0].id
    const recordId = (await db.query<{ id: string }>(`
      select upsert_crm_record('${orgA}', '${entityId}', '{"name":"Ada"}') as id
    `)).rows[0].id
    await db.exec(`
      select upsert_crm_record('${orgA}', '${entityId}', '{"name":"Ada Lovelace"}', '${recordId}');
    `)
    await db.exec(`
      select move_crm_record_stage('${orgA}', '${recordId}', 'qualified', 'Initial review');
      select append_crm_activity('${orgA}', '${recordId}', 'Called the contact', '{"channel":"phone"}');
    `)
    const updatedRecord = await db.query<{ stage: string; data: { name: string } }>(
      `select stage, data from crm_records where id = '${recordId}'`,
    )
    expect(updatedRecord.rows[0]).toMatchObject({
      stage: 'qualified',
      data: { name: 'Ada Lovelace' },
    })
    const timeline = await db.query<{
      sequence_number: number
      activity_type: string
      from_stage: string | null
      to_stage: string | null
    }>(`
      select sequence_number, activity_type, from_stage, to_stage
      from crm_activities where organization_id = '${orgA}' and record_id = '${recordId}'
      order by sequence_number
    `)
    expect(timeline.rows.map((row) => row.sequence_number)).toEqual([1, 2, 3])
    expect(timeline.rows.map((row) => row.activity_type)).toEqual([
      'created',
      'stage_changed',
      'note',
    ])
    expect(timeline.rows[1]).toMatchObject({ from_stage: 'lead', to_stage: 'qualified' })

    const p1Tables = [
      'onboarding_sessions',
      'onboarding_messages',
      'system_blueprints',
      'sandbox_runs',
      'sandbox_steps',
      'stress_test_results',
      'crm_entities',
      'crm_records',
      'crm_activities',
    ]
    for (const table of p1Tables) {
      const visible = await db.query<{ organization_id: string }>(
        `select organization_id from ${table}`,
      )
      expect(visible.rows.length, table).toBeGreaterThan(0)
      expect(visible.rows.every((row) => row.organization_id === orgA), table).toBe(true)
    }

    for (const table of p1Tables) {
      await expect(db.exec(
        `insert into ${table} (organization_id) values ('${orgA}')`,
      ), table).rejects.toThrow()
      await expect(db.exec(
        `update ${table} set organization_id = '${orgB}'`,
      ), table).rejects.toThrow()
    }

    await setAuthUser(db, VIEWER_A)
    await expect(db.query(`select * from onboarding_sessions`)).resolves.toMatchObject({
      rows: [expect.objectContaining({ organization_id: orgA })],
    })
    await expect(db.exec(`select create_onboarding_session('${orgA}', '{}')`)).rejects.toThrow(/FORBIDDEN/)
    await expect(db.exec(`select save_system_blueprint('${orgA}', '{}')`)).rejects.toThrow(/FORBIDDEN/)
    await expect(db.exec(`select sync_crm_entities_from_blueprint('${orgA}', '${blueprintId}')`))
      .rejects.toThrow(/FORBIDDEN/)

    await setAuthUser(db, OWNER_B)
    for (const table of p1Tables) {
      await expect(db.query(`select * from ${table}`)).resolves.toMatchObject({ rows: [] })
    }
    await expect(db.exec(`
      select append_onboarding_message('${orgB}', '${sessionId}', 'user', 'Cross tenant');
    `)).rejects.toThrow()
    await expect(db.exec(`
      select create_sandbox_run('${orgB}', '${blueprintId}', '{}');
    `)).rejects.toThrow(/BLUEPRINT_NOT_FOUND/)
    await expect(db.exec(`
      select move_crm_record_stage('${orgB}', '${recordId}', 'won', null);
    `)).rejects.toThrow(/CRM_RECORD_NOT_FOUND/)
    await expect(db.exec(`
      select append_crm_activity('${orgB}', '${recordId}', 'Cross tenant', '{}');
    `)).rejects.toThrow(/CRM_RECORD_NOT_FOUND/)
    await expect(db.exec(`
      select patch_system_blueprint('${orgB}', '${blueprintId}', '{"unsafe":true}');
    `)).rejects.toThrow(/BLUEPRINT_NOT_FOUND/)
    await expect(db.exec(`
      select record_sandbox_step('${orgB}', '${runId}', 2, 'cross-tenant', '{}', '{}');
    `)).rejects.toThrow(/SANDBOX_RUN_NOT_FOUND/)
    await expect(db.exec(`
      select save_stress_test_result('${orgB}', '${runId}', false, '{}');
    `)).rejects.toThrow(/SANDBOX_RUN_NOT_FOUND/)
    await expect(db.exec(`
      select finalize_sandbox_run('${orgB}', '${runId}', 'failed', '{}');
    `)).rejects.toThrow(/SANDBOX_RUN_NOT_FOUND/)
    await expect(db.exec(`
      select sync_crm_entities_from_blueprint('${orgB}', '${blueprintId}');
    `)).rejects.toThrow(/BLUEPRINT_NOT_FOUND/)
    await expect(db.exec(`
      select upsert_crm_record('${orgB}', '${entityId}', '{}');
    `)).rejects.toThrow(/CRM_ENTITY_NOT_FOUND/)
  })
})
