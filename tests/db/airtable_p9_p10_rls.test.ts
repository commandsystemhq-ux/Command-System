import { describe, expect, it } from 'vitest'
import { createP0Database, setAuthUser } from '../helpers/pglite'

const orgA = '71000000-0000-4000-8000-000000000001'
const orgB = '71000000-0000-4000-8000-000000000002'
const ownerA = '72000000-0000-4000-8000-000000000001'
const reader = '72000000-0000-4000-8000-000000000002'
const memberB = '72000000-0000-4000-8000-000000000003'

async function seed(db: Awaited<ReturnType<typeof createP0Database>>) {
  await db.exec('reset role')
  await db.query(
    `insert into organizations(id,name,slug,created_by) values
      ($1,'A','p9-p10-a',$2),($3,'B','p9-p10-b',$4)`,
    [orgA, ownerA, orgB, memberB],
  )
  await db.query(
    `insert into organization_members(organization_id,user_id,role) values
      ($1,$2,'owner'),($1,$3,'viewer'),($4,$5,'owner')`,
    [orgA, ownerA, reader, orgB, memberB],
  )
  await setAuthUser(db, ownerA)
  const { rows: [workspace] } = await db.query<{ id: string }>(
    `select create_at_workspace($1,'Workspace') as id`, [orgA],
  )
  const { rows: [base] } = await db.query<{ id: string }>(
    `select create_at_base($1,$2,'Base') as id`, [orgA, workspace.id],
  )
  const { rows: [table] } = await db.query<{ id: string }>(
    `select create_at_table($1,$2,'Records') as id`, [orgA, base.id],
  )
  const { rows: [field] } = await db.query<{ id: string }>(
    `select create_at_field($1,$2,'Title','single_line_text') as id`, [orgA, table.id],
  )
  return { baseId: base.id, tableId: table.id, fieldId: field.id }
}

describe('Airtable Batch 3-B tenant security', () => {
  it('forces RLS, denies direct table access, and revokes PUBLIC/anon execution', async () => {
    const db = await createP0Database()
    try {
      await seed(db)
      const tables = ['at_interfaces', 'at_api_tokens', 'at_webhooks', 'at_webhook_deliveries', 'at_ai_agent_runs']
      for (const table of tables) {
        const { rows } = await db.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
          `select relrowsecurity,relforcerowsecurity from pg_class where oid=$1::regclass`, [table],
        )
        expect(rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
      }
      await db.exec('reset role')
      await setAuthUser(db, reader)
      await expect(db.query('select * from at_api_tokens')).rejects.toThrow()
      await expect(db.query('select * from at_webhooks')).rejects.toThrow()
      await db.exec('reset role')
      const { rows: funcs } = await db.query<{ anon: boolean; public: boolean }>(`
        select has_function_privilege('anon',p.oid,'EXECUTE') as anon,
          has_function_privilege('public',p.oid,'EXECUTE') as public
        from pg_proc p
        where p.proname in (
          'list_at_interfaces','create_at_interface','update_at_interface','publish_at_interface',
          'create_at_api_token','revoke_at_api_token','authenticate_at_api_token',
          'api_get_at_records','api_mutate_at_record','create_at_webhook','update_at_webhook_status',
          'list_at_webhook_deliveries','record_at_webhook_delivery','create_at_ai_agent_run'
        )
      `)
      expect(funcs.length).toBe(14)
      expect(funcs.every((func) => !func.anon && !func.public)).toBe(true)
    } finally {
      await db.close()
    }
  })

  it('keeps new tenant records isolated and applies draft/published role visibility', async () => {
    const db = await createP0Database()
    try {
      const ids = await seed(db)
      const { rows: [draft] } = await db.query<{ id: string }>(
        `select create_at_interface($1,$2,$3,'Draft',null,'kanban','{}'::jsonb,array['read_only']) as id`,
        [orgA, ids.baseId, ids.tableId],
      )
      const { rows: [published] } = await db.query<{ id: string }>(
        `select create_at_interface($1,$2,$3,'Published',null,'dashboard','{}'::jsonb,array['read_only']) as id`,
        [orgA, ids.baseId, ids.tableId],
      )
      await db.query(`select publish_at_interface($1,$2,true)`, [orgA, published.id])
      await db.exec('reset role')
      await setAuthUser(db, reader)
      const { rows: visible } = await db.query<{ list_at_interfaces: Array<{ id: string }> }>(
        `select list_at_interfaces($1,$2) as list_at_interfaces`, [orgA, ids.baseId],
      )
      expect(visible[0].list_at_interfaces.map((item) => item.id)).toEqual([published.id])
      await expect(db.query(`select list_at_interfaces($1,$2)`, [orgB, ids.baseId])).rejects.toThrow()
      await db.exec('reset role')
      await setAuthUser(db, ownerA)
      const { rows: ownerRows } = await db.query<{ result: Array<{ id: string }> }>(
        `select list_at_interfaces($1,$2) as result`, [orgA, ids.baseId],
      )
      expect(ownerRows[0].result.map((item) => item.id)).toContain(draft.id)
    } finally {
      await db.close()
    }
  })

  it('stores token hashes only and rejects revoked, expired, cross-base, and out-of-scope API use', async () => {
    const db = await createP0Database()
    try {
      const ids = await seed(db)
      const tokenHash = 'a'.repeat(64)
      const expiredHash = 'b'.repeat(64)
      const writeHash = 'c'.repeat(64)
      const { rows: [token] } = await db.query<{ id: string }>(
        `select create_at_api_token($1,$2,'Read key','cs_pat_a',$3,array['read'],null) as id`,
        [orgA, ids.baseId, tokenHash],
      )
      await db.query(
        `select create_at_api_token($1,$2,'Expired key','cs_pat_b',$3,array['read'],now()-interval '1 day')`,
        [orgA, ids.baseId, expiredHash],
      )
      await db.query(
        `select create_at_api_token($1,$2,'Write key','cs_pat_c',$3,array['write'],null)`,
        [orgA, ids.baseId, writeHash],
      )
      await db.exec('reset role')
      const { rows: savedToken } = await db.query<{ token_hash: string; token_prefix: string }>(
        `select token_hash,token_prefix from at_api_tokens where id=$1`, [token.id],
      )
      expect(savedToken[0]).toEqual({ token_hash: tokenHash, token_prefix: 'cs_pat_a' })
      await db.exec('reset role')
      const { rows: authenticated } = await db.query<{ token_id: string }>(
        `select token_id from authenticate_at_api_token($1)`, [tokenHash],
      )
      expect(authenticated[0].token_id).toBe(token.id)
      const { rows: expired } = await db.query(`select * from authenticate_at_api_token($1)`, [expiredHash])
      expect(expired).toEqual([])
      await expect(db.query(
        `select api_get_at_records($1,$2,$3)`, [writeHash, ids.baseId, ids.tableId],
      )).rejects.toThrow()
      await expect(db.query(
        `select api_get_at_records($1,$2,$3)`, [tokenHash, orgB, ids.tableId],
      )).rejects.toThrow()
      await db.exec('reset role')
      await setAuthUser(db, ownerA)
      await db.query(`select revoke_at_api_token($1,$2)`, [orgA, token.id])
      await db.exec('reset role')
      const { rows: revoked } = await db.query(`select * from authenticate_at_api_token($1)`, [tokenHash])
      expect(revoked).toEqual([])
    } finally {
      await db.close()
    }
  })

  it('applies Omni schema changes in one auditable undo batch and rejects implicit records', async () => {
    const db = await createP0Database()
    try {
      const ids = await seed(db)
      const batchId = '86000000-0000-4000-8000-000000000001'
      const { rows: [applied] } = await db.query<{ result: { batchId: string; created: unknown[] } }>(
        `select apply_at_omni_batch($1,$2,$3,$4::jsonb) as result`,
        [orgA, ids.baseId, batchId, JSON.stringify([{
          type: 'table',
          name: 'Projects',
          fields: [{ name: 'Status', fieldType: 'single_select', options: { choices: ['Open','Done'] } }],
        }])],
      )
      expect(applied.result.batchId).toBe(batchId)
      const { rows: [operations] } = await db.query<{ count: number }>(
        `select count(*)::int as count from at_operations where base_id=$1 and batch_id=$2`,
        [ids.baseId, batchId],
      )
      expect(operations.count).toBe(3)
      const { rows: primaryFields } = await db.query<{ name: string; field_type: string; is_primary: boolean }>(
        `select name, field_type, is_primary from at_fields where table_id = (
          select id from at_tables where base_id = $1 and name = 'Projects'
        ) and is_primary`,
        [ids.baseId],
      )
      expect(primaryFields).toEqual([{ name: 'الاسم', field_type: 'single_line_text', is_primary: true }])
      const { rows: [createdTable] } = await db.query<{ id: string }>(
        `select id from at_tables where base_id=$1 and name='Projects'`, [ids.baseId],
      )
      await db.query(`select undo_at_operation_batch($1,$2,$3)`, [orgA, ids.baseId, batchId])
      const { rows: removed } = await db.query(
        `select id from at_tables where id=$1`, [createdTable.id],
      )
      expect(removed).toEqual([])

      const { rows: [beforeRejectedPlan] } = await db.query<{ count: number }>(
        `select count(*)::int as count from at_records where table_id=$1 and deleted_at is null`, [ids.tableId],
      )
      await expect(db.query(
        `select apply_at_omni_batch($1,$2,$3,$4::jsonb)`,
        [orgA, ids.baseId, crypto.randomUUID(), JSON.stringify([{
          type: 'record', tableId: ids.tableId, cells: {}, explicitlyRequested: false,
        }])],
      )).rejects.toThrow()
      const { rows: [recordCount] } = await db.query<{ count: number }>(
        `select count(*)::int as count from at_records where table_id=$1 and deleted_at is null`, [ids.tableId],
      )
      expect(recordCount.count).toBe(beforeRejectedPlan.count)
    } finally {
      await db.close()
    }
  })

  it('restricts Field Agent runs to supported, editable fields and editor roles', async () => {
    const db = await createP0Database()
    try {
      const ids = await seed(db)
      const { rows: [run] } = await db.query<{ id: string }>(
        `select create_at_ai_agent_run($1,$2,$3,$4,'summarize',1,0.001) as id`,
        [orgA, ids.baseId, ids.tableId, ids.fieldId],
      )
      await db.exec('reset role')
      const { rows: savedRuns } = await db.query<{ status: string; estimated_cost_usd: string }>(
        `select status,estimated_cost_usd from at_ai_agent_runs where id=$1`, [run.id],
      )
      expect(savedRuns[0]).toEqual({ status: 'pending', estimated_cost_usd: '0.001000' })

      await db.query(
        `insert into at_field_permissions(organization_id,base_id,table_id,field_id,role,can_edit)
          values($1,$2,$3,$4,'owner',false)`,
        [orgA, ids.baseId, ids.tableId, ids.fieldId],
      )
      await setAuthUser(db, ownerA)
      await expect(db.query(
        `select create_at_ai_agent_run($1,$2,$3,$4,'summarize',1,0.001)`,
        [orgA, ids.baseId, ids.tableId, ids.fieldId],
      )).rejects.toThrow('FIELD_EDIT_FORBIDDEN')

      await setAuthUser(db, reader)
      await expect(db.query(
        `select create_at_ai_agent_run($1,$2,$3,$4,'summarize',1,0.001)`,
        [orgA, ids.baseId, ids.tableId, ids.fieldId],
      )).rejects.toThrow('FORBIDDEN')

      await setAuthUser(db, ownerA)
      const { rows: [editableText] } = await db.query<{ id: string }>(
        `select create_at_field($1,$2,'Notes','long_text') as id`, [orgA, ids.tableId],
      )
      const { rows: [attachment] } = await db.query<{ id: string }>(
        `select create_at_field($1,$2,'Attachment','attachment') as id`, [orgA, ids.tableId],
      )
      await expect(db.query(
        `select create_at_ai_agent_run($1,$2,$3,$4,'summarize',1,0.001)`,
        [orgA, ids.baseId, ids.tableId, attachment.id],
      )).rejects.toThrow('FIELD_AGENT_FIELD_UNSUPPORTED')
      await expect(db.query(
        `select create_at_ai_agent_run($1,$2,$3,$4,'summarize',1,0.001)`,
        [orgA, ids.baseId, ids.tableId, null],
      )).rejects.toThrow('INVALID_AGENT_RUN')
      for (const action of ['classify', 'generate_text']) {
        await db.query(
          `select create_at_ai_agent_run($1,$2,$3,$4,$5,1,0.001)`,
          [orgA, ids.baseId, ids.tableId, editableText.id, action],
        )
      }
      await db.query(
        `select create_at_ai_agent_run($1,$2,$3,$4,'extract_from_attachment',1,0.001)`,
        [orgA, ids.baseId, ids.tableId, attachment.id],
      )
    } finally {
      await db.close()
    }
  })
})
