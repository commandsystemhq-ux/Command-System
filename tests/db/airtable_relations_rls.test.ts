import { describe, expect, it } from 'vitest'
import { createP0Database, setAuthUser } from '../helpers/pglite'

const orgA = '10000000-0000-4000-8000-000000000001'
const orgB = '10000000-0000-4000-8000-000000000002'
const userA = '20000000-0000-4000-8000-000000000001'
const userB = '20000000-0000-4000-8000-000000000002'

async function createBase(db: Awaited<ReturnType<typeof createP0Database>>, orgId: string) {
  const { rows: [workspace] } = await db.query<{ id: string }>(
    `select create_at_workspace($1, 'Workspace') as id`, [orgId],
  )
  const { rows: [base] } = await db.query<{ id: string }>(
    `select create_at_base($1, $2, 'Base') as id`, [orgId, workspace.id],
  )
  const { rows: [firstTable] } = await db.query<{ id: string }>(
    `select create_at_table($1, $2, 'Source') as id`, [orgId, base.id],
  )
  const { rows: [secondTable] } = await db.query<{ id: string }>(
    `select create_at_table($1, $2, 'Target') as id`, [orgId, base.id],
  )
  const { rows: [firstRecord] } = await db.query<{ id: string }>(
    `select create_at_record($1, $2) as id`, [orgId, firstTable.id],
  )
  const { rows: [secondRecord] } = await db.query<{ id: string }>(
    `select create_at_record($1, $2) as id`, [orgId, secondTable.id],
  )
  return { baseId: base.id, firstTableId: firstTable.id, secondTableId: secondTable.id, firstRecordId: firstRecord.id, secondRecordId: secondRecord.id }
}

describe('Airtable linked-record RPC', () => {
  it('mirrors cross-table links atomically, supports unlink, and round-trips undo/redo', async () => {
    const db = await createP0Database()
    const batchId = '50000000-0000-4000-8000-000000000001'
    try {
      await db.query(`insert into organizations (id, name, slug, created_by) values ($1::uuid, 'A', 'relation-a', $2::uuid)`, [orgA, userA])
      await db.query(`insert into organization_members (organization_id, user_id, role) values ($1::uuid, $2::uuid, 'owner')`, [orgA, userA])
      await setAuthUser(db, userA)
      const tables = await createBase(db, orgA)
      const sourceFieldId = '30000000-0000-4000-8000-000000000011'
      const inverseFieldId = '30000000-0000-4000-8000-000000000012'
      await db.exec('reset role')
      await db.query(
        `insert into at_fields (id, organization_id, table_id, name, field_type, options)
         values
           ($1::uuid, $2::uuid, $3::uuid, 'Tasks', 'linked_record', jsonb_build_object('linkedTableId', $4::uuid::text, 'inverseFieldId', $5::uuid::text, 'allowMany', true)),
           ($5::uuid, $2::uuid, $4::uuid, 'Projects', 'linked_record', jsonb_build_object('linkedTableId', $3::uuid::text, 'inverseFieldId', $1::uuid::text, 'allowMany', true))`,
        [sourceFieldId, orgA, tables.firstTableId, tables.secondTableId, inverseFieldId],
      )
      await setAuthUser(db, userA)
      await db.query(
        `select set_at_record_links($1::uuid, $2::uuid, $3::uuid, jsonb_build_array($4::uuid::text), $5::uuid)`,
        [orgA, tables.firstRecordId, sourceFieldId, tables.secondRecordId, batchId],
      )
      const linked = await db.query<{ id: string; cells: Record<string, unknown> }>(
        `select id, cells from at_records where id = any($1::uuid[]) order by id`,
        [[tables.firstRecordId, tables.secondRecordId]],
      )
      expect(linked.rows.find((row) => row.id === tables.firstRecordId)?.cells[sourceFieldId]).toEqual([tables.secondRecordId])
      expect(linked.rows.find((row) => row.id === tables.secondRecordId)?.cells[inverseFieldId]).toEqual([tables.firstRecordId])
      const { rows: [operationCount] } = await db.query<{ count: number }>(
        `select count(*)::int as count from at_operations where batch_id = $1 and entity_type = 'at_records'`,
        [batchId],
      )
      expect(operationCount.count).toBe(2)

      await db.query(`select undo_at_operation_batch($1::uuid, $2::uuid, $3::uuid)`, [orgA, tables.baseId, batchId])
      const { rows: [undone] } = await db.query<{ cells: Record<string, unknown> }>(
        `select cells from at_records where id = $1`, [tables.firstRecordId],
      )
      expect(undone.cells).toEqual({})
      await db.query(`select redo_at_operation_batch($1::uuid, $2::uuid, $3::uuid)`, [orgA, tables.baseId, batchId])
      const { rows: [redone] } = await db.query<{ cells: Record<string, unknown> }>(
        `select cells from at_records where id = $1`, [tables.firstRecordId],
      )
      expect(redone.cells[sourceFieldId]).toEqual([tables.secondRecordId])

      const unlinkBatch = '50000000-0000-4000-8000-000000000002'
      await db.query(
        `select set_at_record_links($1::uuid, $2::uuid, $3::uuid, '[]'::jsonb, $4::uuid)`,
        [orgA, tables.firstRecordId, sourceFieldId, unlinkBatch],
      )
      const { rows: [unlinked] } = await db.query<{ cells: Record<string, unknown> }>(
        `select cells from at_records where id = $1`, [tables.secondRecordId],
      )
      expect(unlinked.cells[inverseFieldId]).toEqual([])
    } finally {
      await db.close()
    }
  })

  it('supports self-links and rejects cross-tenant target IDs', async () => {
    const db = await createP0Database()
    try {
      await db.query(
        `insert into organizations (id, name, slug, created_by) values ($1::uuid, 'A', 'relation-self-a', $2::uuid), ($3::uuid, 'B', 'relation-self-b', $4::uuid)`,
        [orgA, userA, orgB, userB],
      )
      await db.query(
        `insert into organization_members (organization_id, user_id, role) values ($1::uuid, $2::uuid, 'owner'), ($3::uuid, $4::uuid, 'owner')`,
        [orgA, userA, orgB, userB],
      )
      await setAuthUser(db, userA)
      const tables = await createBase(db, orgA)
      const selfFieldId = '30000000-0000-4000-8000-000000000013'
      await db.exec('reset role')
      await db.query(
        `insert into at_fields (id, organization_id, table_id, name, field_type, options)
         values ($1::uuid, $2::uuid, $3::uuid, 'Parent', 'linked_record',
           jsonb_build_object('linkedTableId', $3::uuid::text, 'inverseFieldId', $1::uuid::text, 'allowMany', true))`,
        [selfFieldId, orgA, tables.firstTableId],
      )
      await setAuthUser(db, userA)
      const { rows: [otherRecord] } = await db.query<{ id: string }>(
        `select create_at_record($1, $2) as id`, [orgA, tables.firstTableId],
      )
      await db.query(
        `select set_at_record_links($1::uuid, $2::uuid, $3::uuid, jsonb_build_array($4::uuid::text))`,
        [orgA, tables.firstRecordId, selfFieldId, otherRecord.id],
      )
      const selfRows = await db.query<{ id: string; cells: Record<string, unknown> }>(
        `select id, cells from at_records where id = any($1::uuid[])`,
        [[tables.firstRecordId, otherRecord.id]],
      )
      expect(selfRows.rows.find((row) => row.id === tables.firstRecordId)?.cells[selfFieldId]).toEqual([otherRecord.id])
      expect(selfRows.rows.find((row) => row.id === otherRecord.id)?.cells[selfFieldId]).toEqual([tables.firstRecordId])

      await setAuthUser(db, userB)
      const foreign = await createBase(db, orgB)
      await setAuthUser(db, userA)
      await expect(db.query(
        `select set_at_record_links($1::uuid, $2::uuid, $3::uuid, jsonb_build_array($4::uuid::text))`,
        [orgA, tables.firstRecordId, selfFieldId, foreign.firstRecordId],
      )).rejects.toThrow()
    } finally {
      await db.close()
    }
  })

  it('revokes PUBLIC and anon execution on the linked-record SECURITY DEFINER RPC', async () => {
    const db = await createP0Database()
    try {
      const { rows: [privileges] } = await db.query<{ public_execute: boolean; anon_execute: boolean }>(`
        select coalesce(bool_or(acl.grantee = 0 and acl.privilege_type = 'EXECUTE'), false) as public_execute,
          has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute
        from pg_proc p
        cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
        where p.proname = 'set_at_record_links'
        group by p.oid
      `)
      expect(privileges).toEqual({ public_execute: false, anon_execute: false })
    } finally {
      await db.close()
    }
  })
})
