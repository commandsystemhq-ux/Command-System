import { describe, expect, it } from 'vitest'
import { createP0Database, setAuthUser } from '../helpers/pglite'

const OWNER_A = '61000000-0000-4000-8000-000000000001'
const OWNER_B = '62000000-0000-4000-8000-000000000001'

const P3_TABLES = [
  'knowledge_sources',
  'memory_entries',
  'knowledge_gaps',
  'blueprint_versions',
  'crm_relations',
  'duplicate_merge_logs',
  'team_routing_rules',
  'conversation_internal_notes',
  'sla_policies',
  'sla_timers',
  'roi_metrics_daily',
  'executive_brief_configs',
  'executive_brief_logs',
] as const

describe('P3 retention-core RLS and RPCs', () => {
  it('isolates every P3 table, blocks direct writes, promotes gaps atomically, and preserves merge history', async () => {
    const db = await createP0Database()
    await setAuthUser(db, OWNER_A)
    await db.exec(`select create_organization('P3 A', 'p3-a')`)
    const orgA = (await db.query<{ id: string }>(
      `select id from organizations where slug = 'p3-a'`,
    )).rows[0]!.id
    const sourceId = (await db.query<{ id: string }>(`
      select register_knowledge_source('${orgA}', 'pdf', 'Catalog', null, '{"size":42}') as id
    `)).rows[0]!.id
    await db.exec(`
      select complete_knowledge_source('${orgA}', '${sourceId}', 'ready', '[{"name":"Tea"}]', 'Catalog');
    `)
    const gapId = (await db.query<{ id: string }>(`
      select log_knowledge_gap('${orgA}', 'What is the return period?') as id
    `)).rows[0]!.id
    expect((await db.query<{ id: string }>(`
      select log_knowledge_gap('${orgA}', 'what is the return period!!') as id
    `)).rows[0]!.id).toBe(gapId)
    expect((await db.query<{ occurrences: number }>(`
      select occurrences from knowledge_gaps where id = '${gapId}'
    `)).rows[0]!.occurrences).toBe(2)
    const memoryId = (await db.query<{ id: string }>(`
      select answer_knowledge_gap_and_promote_memory('${orgA}', '${gapId}',
        'Returns are accepted within seven days.', 'owner_faq', 'msa') as id
    `)).rows[0]!.id
    expect((await db.query<{ status: string; promoted_memory_id: string }>(`
      select status, promoted_memory_id from knowledge_gaps where id = '${gapId}'
    `)).rows[0]).toEqual({ status: 'answered', promoted_memory_id: memoryId })
    await expect(db.exec(`
      select answer_knowledge_gap_and_promote_memory('${orgA}', '${gapId}', 'Duplicate answer');
    `)).rejects.toThrow(/KNOWLEDGE_GAP_NOT_OPEN/)
    expect((await db.query<{ count: number }>(`
      select count(*) as count from memory_entries where organization_id = '${orgA}'
    `)).rows[0]!.count).toBe(1)

    const blueprintId = (await db.query<{ id: string }>(`
      select save_system_blueprint('${orgA}',
        '{"crm_entities":[{"key":"contacts","display_name":"Contacts","fields":["name"]}]}') as id
    `)).rows[0]!.id
    const prodId = (await db.query<{ id: string }>(`
      select create_blueprint_snapshot('${orgA}', '${blueprintId}', 'production',
        '{"version":1}', '{}') as id
    `)).rows[0]!.id
    const stagingId = (await db.query<{ id: string }>(`
      select create_staging_branch('${orgA}', '${blueprintId}') as id
    `)).rows[0]!.id
    const nextStagingId = (await db.query<{ id: string }>(`
      select create_blueprint_snapshot('${orgA}', '${blueprintId}', 'staging',
        '{"version":2}', '{"change":"name"}', '${stagingId}') as id
    `)).rows[0]!.id
    await expect(db.exec(
      `select deploy_staging_blueprint('${orgA}', '${nextStagingId}', 70)`,
    )).rejects.toThrow(/READINESS_SCORE_BELOW_DEPLOY_THRESHOLD/)
    await db.exec(`select deploy_staging_blueprint('${orgA}', '${nextStagingId}', 90)`)
    expect((await db.query<{ snapshot_json: object; is_active: boolean }>(`
      select snapshot_json, is_active from blueprint_versions
      where organization_id = '${orgA}' and blueprint_id = '${blueprintId}'
        and branch = 'production' and is_active
    `)).rows[0]).toEqual({ snapshot_json: { version: 2 }, is_active: true })
    const rollbackId = (await db.query<{ id: string }>(`
      select rollback_blueprint_version('${orgA}', '${prodId}') as id
    `)).rows[0]!.id
    expect((await db.query<{ snapshot_json: object; is_active: boolean }>(`
      select snapshot_json, is_active from blueprint_versions where id = '${rollbackId}'
    `)).rows[0]).toEqual({ snapshot_json: { version: 1 }, is_active: true })
    expect((await db.query<{ count: number }>(`
      select count(*) as count from blueprint_versions
      where organization_id = '${orgA}' and blueprint_id = '${blueprintId}'
        and branch = 'production' and is_active
    `)).rows[0]!.count).toBe(1)

    await db.exec(`select sync_crm_entities_from_blueprint('${orgA}', '${blueprintId}')`)
    const entityId = (await db.query<{ id: string }>(
      `select id from crm_entities where organization_id = '${orgA}'`,
    )).rows[0]!.id
    const primaryId = (await db.query<{ id: string }>(`
      select upsert_crm_record('${orgA}', '${entityId}', '{"name":"Primary"}') as id
    `)).rows[0]!.id
    const mergedId = (await db.query<{ id: string }>(`
      select upsert_crm_record('${orgA}', '${entityId}', '{"name":"Duplicate","email":"a@example.test"}') as id
    `)).rows[0]!.id
    const thirdId = (await db.query<{ id: string }>(`
      select upsert_crm_record('${orgA}', '${entityId}', '{"name":"Third"}') as id
    `)).rows[0]!.id
    await db.exec(`
      select append_crm_activity('${orgA}', '${primaryId}', 'Primary activity');
      select append_crm_activity('${orgA}', '${mergedId}', 'Archived activity');
      select link_crm_relation('${orgA}', '${primaryId}', '${thirdId}', 'related');
      select link_crm_relation('${orgA}', '${mergedId}', '${thirdId}', 'related');
      select upsert_whatsapp_channel('${orgA}', 'Main', '+15550061');
      select ingest_inbound_message('${orgA}',
        (select id from whatsapp_channels where organization_id = '${orgA}'),
        'contact-1', 'Hello', 'p3-contact');
    `)
    const conversationId = (await db.query<{ id: string }>(
      `select id from conversations where organization_id = '${orgA}'`,
    )).rows[0]!.id
    await db.exec(`
      select link_conversation_to_crm_record('${orgA}', '${conversationId}', '${mergedId}');
      select merge_crm_records('${orgA}', '${primaryId}', '${mergedId}', 'same email');
    `)
    const mergeLog = (await db.query<{ merged_snapshot: { data: object } }>(`
      select merged_snapshot from duplicate_merge_logs
      where organization_id = '${orgA}' and merged_record_id = '${mergedId}'
    `)).rows[0]!
    expect(mergeLog.merged_snapshot.data).toEqual({ name: 'Duplicate', email: 'a@example.test' })
    expect((await db.query<{ data: object }>(`
      select data from crm_records where id = '${primaryId}'
    `)).rows[0]!.data).toEqual({ name: 'Primary', email: 'a@example.test' })
    expect((await db.query<{ count: number }>(`
      select count(*) as count from crm_activities where record_id = '${primaryId}'
    `)).rows[0]!.count).toBe(4)
    expect((await db.query<{ sequence_number: number }>(`
      select sequence_number from crm_activities where record_id = '${primaryId}'
      order by sequence_number
    `)).rows.map(({ sequence_number }) => sequence_number)).toEqual([1, 2, 3, 4])
    expect((await db.query<{ crm_record_id: string }>(`
      select crm_record_id from conversations where id = '${conversationId}'
    `)).rows[0]!.crm_record_id).toBe(primaryId)
    expect((await db.query<{ count: number }>(`
      select count(*) as count from crm_relations
      where organization_id = '${orgA}' and source_record_id = '${primaryId}'
        and target_record_id = '${thirdId}'
    `)).rows[0]!.count).toBe(1)

    const noteId = (await db.query<{ id: string }>(`
      select create_conversation_internal_note('${orgA}', '${conversationId}',
        'Internal only', array['${OWNER_A}'::uuid]) as id
    `)).rows[0]!.id
    const policyId = (await db.query<{ id: string }>(`
      select upsert_sla_policy('${orgA}', 'Priority', 15, 120) as id
    `)).rows[0]!.id
    await db.exec(`
      select upsert_sla_timer('${orgA}', '${conversationId}', '${policyId}',
        now() + interval '15 minutes', now() + interval '2 hours');
      select upsert_team_routing_rule('${orgA}', 'round_robin', '[{"user_id":"${OWNER_A}"}]');
      select assign_conversation_by_team_rule('${orgA}', '${conversationId}');
      select accumulate_roi_metrics_daily('${orgA}', current_date, 1.5, 1, 2, 1, 120);
      select upsert_executive_brief_config('${orgA}', '+15550062', '08:30', 'text');
      select record_executive_brief('${orgA}', current_date, 'text', 'Daily summary', '{}', 'queued');
    `)
    expect(noteId).toBeTruthy()
    for (const table of P3_TABLES) {
      expect((await db.query<{ count: number }>(`
        select count(*) as count from ${table} where organization_id = '${orgA}'
      `)).rows[0]!.count, table).toBeGreaterThan(0)
      await expect(db.exec(
        `insert into ${table} (organization_id) values ('${orgA}')`,
      ), table).rejects.toThrow()
      await expect(db.exec(
        `update ${table} set organization_id = '${orgA}' where organization_id = '${orgA}'`,
      ), table).rejects.toThrow()
    }
    const rlsFlags = await db.query<{
      relname: string
      relrowsecurity: boolean
      relforcerowsecurity: boolean
    }>(`
      select relname, relrowsecurity, relforcerowsecurity from pg_class
      where relname = any(array[${P3_TABLES.map((table) => `'${table}'`).join(',')}])
    `)
    expect(rlsFlags.rows).toHaveLength(P3_TABLES.length)
    expect(rlsFlags.rows.every(({ relrowsecurity, relforcerowsecurity }) =>
      relrowsecurity && relforcerowsecurity)).toBe(true)
    await db.exec(`
      reset role;
      select set_config('request.jwt.claim.role', 'service_role', false);
      set role service_role;
      select record_executive_brief('${orgA}', current_date, 'text', 'Scheduled brief', '{}', 'mock');
      reset role;
    `)
    expect((await db.query<{ count: number }>(`
      select count(*) as count from executive_brief_logs where organization_id = '${orgA}'
    `)).rows[0]!.count).toBe(2)
    await db.exec('reset role')
    await expect(db.exec(`
      update audit_logs set action = 'tampered' where organization_id = '${orgA}'
    `)).rejects.toThrow()

    await setAuthUser(db, OWNER_B)
    await db.exec(`select create_organization('P3 B', 'p3-b')`)
    for (const table of P3_TABLES) {
      await expect(db.query(`select * from ${table}`), table).resolves.toMatchObject({ rows: [] })
    }
    await expect(db.query(`
      select * from conversation_internal_notes where id = '${noteId}'
    `)).resolves.toMatchObject({ rows: [] })
    await expect(db.exec(`
      select complete_knowledge_source('${orgA}', '${sourceId}', 'failed');
    `)).rejects.toThrow(/FORBIDDEN/)
    await expect(db.exec(`
      select create_conversation_internal_note('${orgA}', '${conversationId}', 'Cross tenant');
    `)).rejects.toThrow(/FORBIDDEN/)
    await expect(db.exec(`
      select merge_crm_records('${orgA}', '${primaryId}', '${thirdId}', 'cross tenant')
    `)).rejects.toThrow(/FORBIDDEN/)
  })

  it('rejects source and conversation RPCs across tenants and denies viewer writes', async () => {
    const db = await createP0Database()
    await setAuthUser(db, OWNER_A)
    await db.exec(`select create_organization('P3 Viewer', 'p3-viewer')`)
    const orgId = (await db.query<{ id: string }>(
      `select id from organizations where slug = 'p3-viewer'`,
    )).rows[0]!.id
    const viewer = '61000000-0000-4000-8000-000000000002'
    await db.exec(`select add_or_update_member('${orgId}', '${viewer}', 'viewer')`)
    await setAuthUser(db, viewer)
    await expect(db.exec(`
      select register_knowledge_source('${orgId}', 'pdf', 'Forbidden');
    `)).rejects.toThrow(/FORBIDDEN/)
  })
})
