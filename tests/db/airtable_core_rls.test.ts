import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createP0Database, setAuthUser } from '../helpers/pglite'

const orgA = '10000000-0000-4000-8000-000000000001'
const orgB = '10000000-0000-4000-8000-000000000002'
const userA = '20000000-0000-4000-8000-000000000001'
const userB = '20000000-0000-4000-8000-000000000002'

async function seedOrganizations(db: Awaited<ReturnType<typeof createP0Database>>) {
  await db.query(
    `insert into organizations (id, name, slug, created_by)
     values ($1, 'A', 'airtable-a', $2), ($3, 'B', 'airtable-b', $4)`,
    [orgA, userA, orgB, userB],
  )
  await db.query(
    `insert into organization_members (organization_id, user_id, role)
     values ($1, $2, 'owner'), ($3, $4, 'owner')`,
    [orgA, userA, orgB, userB],
  )
}

describe('Airtable core tenant model', () => {
  it('backfills the primary name field for existing tables with no fields', async () => {
    const db = await createP0Database()
    try {
      await seedOrganizations(db)
      const { rows: [workspace] } = await db.query<{ id: string }>(
        `insert into at_workspaces (organization_id, name) values ($1, 'Workspace') returning id`,
        [orgA],
      )
      const { rows: [base] } = await db.query<{ id: string }>(
        `insert into at_bases (organization_id, workspace_id, name) values ($1, $2, 'Base') returning id`,
        [orgA, workspace.id],
      )
      const { rows: [table] } = await db.query<{ id: string }>(
        `insert into at_tables (organization_id, base_id, name) values ($1, $2, 'Legacy table') returning id`,
        [orgA, base.id],
      )

      const migration = await readFile(
        resolve(process.cwd(), 'supabase/migrations/202701010017_airtable_primary_field_backfill.sql'),
        'utf8',
      )
      await db.exec(migration)

      const { rows: fields } = await db.query<{ name: string; field_type: string; is_primary: boolean }>(
        `select name, field_type, is_primary from at_fields where table_id = $1`,
        [table.id],
      )
      expect(fields).toEqual([{ name: 'الاسم', field_type: 'single_line_text', is_primary: true }])
    } finally {
      await db.close()
    }
  })

  it('persists note and call activities and returns them in the authorized snapshot', async () => {
    const db = await createP0Database()
    try {
      await seedOrganizations(db)
      await setAuthUser(db, userA)
      const { rows: [workspace] } = await db.query<{ id: string }>(
        `select create_at_workspace($1, 'Workspace') as id`, [orgA],
      )
      const { rows: [base] } = await db.query<{ id: string }>(
        `select create_at_base($1, $2, 'Base') as id`, [orgA, workspace.id],
      )
      const { rows: [table] } = await db.query<{ id: string }>(
        `select create_at_table($1, $2, 'Contacts') as id`, [orgA, base.id],
      )
      const { rows: [record] } = await db.query<{ id: string }>(
        `select create_at_record($1, $2, '{}'::jsonb) as id`, [orgA, table.id],
      )
      await db.query(
        `select create_at_record_activity($1, $2, $3, 'note', 'متابعة مطلوبة')`,
        [orgA, base.id, record.id],
      )
      await db.query(
        `select create_at_record_activity($1, $2, $3, 'call', 'تم الاتصال')`,
        [orgA, base.id, record.id],
      )

      const { rows: [snapshot] } = await db.query<{ result: { comments: Array<Record<string, unknown>> } }>(
        `select get_at_workspace_snapshot($1) as result`, [orgA],
      )
      expect(snapshot.result.comments.map((comment) => comment.activity_type)).toEqual(['call', 'note'])
      expect(snapshot.result.comments.map((comment) => comment.record_id)).toEqual([record.id, record.id])
    } finally {
      await db.close()
    }
  })

  it('creates an empty linked CRM template under one audited batch and denies anon execution', async () => {
    const db = await createP0Database()
    try {
      await seedOrganizations(db)
      await setAuthUser(db, userA)
      const { rows: [workspace] } = await db.query<{ id: string }>(
        `select create_at_workspace($1, 'Workspace') as id`, [orgA],
      )
      const { rows: [base] } = await db.query<{ id: string }>(
        `select create_at_base($1, $2, 'Base') as id`, [orgA, workspace.id],
      )
      const { rows: [template] } = await db.query<{ result: string }>(
        `select create_at_crm_template($1, $2) as result`, [orgA, base.id],
      )
      const result = JSON.parse(template.result) as {
        contactsTableId: string; companiesTableId: string; dealsTableId: string; dealsKanbanViewId: string
      }
      const { rows: tables } = await db.query<{ name: string }>(
        `select name from at_tables where base_id = $1 and deleted_at is null order by position`, [base.id],
      )
      expect(tables.map((table) => table.name)).toEqual(['جهات الاتصال', 'الشركات', 'الصفقات'])
      const { rows: contactFields } = await db.query<{ name: string }>(
        `select name from at_fields where table_id = $1 order by position`, [result.contactsTableId],
      )
      expect(contactFields.map((field) => field.name))
        .toEqual(['الاسم', 'الهاتف', 'الحالة', 'المسؤول', 'ملاحظات'])
      const { rows: dealFields } = await db.query<{ name: string }>(
        `select name from at_fields where table_id = $1 order by position`, [result.dealsTableId],
      )
      expect(dealFields.map((field) => field.name))
        .toEqual(['الاسم', 'القيمة', 'المرحلة', 'المسؤول', 'النشاط التالي', 'جهة الاتصال', 'الشركة'])
      expect((await db.query(`select id from at_records where table_id in ($1, $2, $3)`, [
        result.contactsTableId, result.companiesTableId, result.dealsTableId,
      ])).rows).toHaveLength(0)
      const { rows: batches } = await db.query<{ count: number }>(
        `select count(distinct batch_id)::int as count from at_operations
         where base_id = $1 and table_id in ($2, $3, $4)`,
        [base.id, result.contactsTableId, result.companiesTableId, result.dealsTableId],
      )
      expect(batches[0].count).toBe(1)
      const { rows: grants } = await db.query<{ anon_can_execute: boolean; authenticated_can_execute: boolean }>(
        `select
           has_function_privilege('anon', 'create_at_crm_template(uuid,uuid,uuid)', 'EXECUTE') as anon_can_execute,
           has_function_privilege('authenticated', 'create_at_crm_template(uuid,uuid,uuid)', 'EXECUTE') as authenticated_can_execute`,
      )
      expect(grants[0]).toEqual({ anon_can_execute: false, authenticated_can_execute: true })
    } finally {
      await db.close()
    }
  })

  it('isolates all seven tables and denies direct authenticated writes', async () => {
    const db = await createP0Database()
    try {
      await seedOrganizations(db)
      const { rows: [workspace] } = await db.query<{ id: string }>(
        `insert into at_workspaces (organization_id, name) values ($1, 'Private B') returning id`,
        [orgB],
      )
      const { rows: [base] } = await db.query<{ id: string }>(
        `insert into at_bases (organization_id, workspace_id, name) values ($1, $2, 'Private base') returning id`,
        [orgB, workspace.id],
      )
      const { rows: [table] } = await db.query<{ id: string }>(
        `insert into at_tables (organization_id, base_id, name) values ($1, $2, 'Private table') returning id`,
        [orgB, base.id],
      )
      const fieldId = '30000000-0000-4000-8000-000000000001'
      await db.query(
        `insert into at_fields (id, organization_id, table_id, name, field_type) values ($1, $2, $3, 'Private field', 'single_line_text')`,
        [fieldId, orgB, table.id],
      )
      const { rows: [record] } = await db.query<{ id: string }>(
        `insert into at_records (organization_id, table_id, cells) values ($1, $2, jsonb_build_object($3::text, 'secret')) returning id`,
        [orgB, table.id, fieldId],
      )
      await db.query(
        `insert into at_views (organization_id, table_id, name, view_type) values ($1, $2, 'Private view', 'grid')`,
        [orgB, table.id],
      )
      await db.query(
        `insert into at_operations (organization_id, base_id, table_id, batch_id, op_type, entity_type, entity_id)
         values ($1, $2, $3, gen_random_uuid(), 'create', 'at_records', $4)`,
        [orgB, base.id, table.id, record.id],
      )
      await setAuthUser(db, userB)
      for (const tableName of ['at_workspaces', 'at_bases', 'at_tables', 'at_fields', 'at_records', 'at_views', 'at_operations']) {
        const { rows } = await db.query<{ organization_id: string }>(`select organization_id from ${tableName}`)
        expect(rows).toHaveLength(1)
        expect(rows[0].organization_id).toBe(orgB)
      }
      await setAuthUser(db, userA)
      for (const tableName of ['at_workspaces', 'at_bases', 'at_tables', 'at_fields', 'at_records', 'at_views', 'at_operations']) {
        const { rows } = await db.query<{ organization_id: string }>(`select organization_id from ${tableName}`)
        expect(rows).toHaveLength(0)
      }
      await expect(db.query(`select create_at_base($1, $2, 'cross-tenant')`, [orgA, workspace.id]))
        .rejects.toThrow()
      await expect(db.query(`insert into at_workspaces (organization_id, name) values ($1, 'blocked')`, [orgA]))
        .rejects.toThrow()
      await expect(db.query(`update at_workspaces set name = 'blocked' where id = $1`, [workspace.id]))
        .rejects.toThrow()
    } finally {
      await db.close()
    }
  })

  it('keeps stable field-id cells, logs patches atomically, and round-trips undo/redo', async () => {
    const db = await createP0Database()
    try {
      await seedOrganizations(db)
      await setAuthUser(db, userA)
      const { rows: [workspace] } = await db.query<{ id: string }>(
        `select create_at_workspace($1, 'Workspace') as id`, [orgA],
      )
      const { rows: [base] } = await db.query<{ id: string }>(
        `select create_at_base($1, $2, 'Base') as id`, [orgA, workspace.id],
      )
      const { rows: [table] } = await db.query<{ id: string }>(
        `select create_at_table($1, $2, 'Orders') as id`, [orgA, base.id],
      )
      const { rows: [field] } = await db.query<{ id: string }>(
        `select create_at_field($1, $2, 'Title', 'single_line_text') as id`, [orgA, table.id],
      )
      const { rows: [record] } = await db.query<{ id: string }>(
        `select create_at_record($1, $2, jsonb_build_object($3::text, 'before')) as id`,
        [orgA, table.id, field.id],
      )

      await db.query(
        `select update_at_field($1, $2, 'Renamed', null, 'single_line_text', '{}'::jsonb, null, false, 'a0')`,
        [orgA, field.id],
      )
      const { rows: [extraField] } = await db.query<{ id: string }>(
        `select create_at_field($1, $2, 'Temporary', 'number') as id`, [orgA, table.id],
      )
      await db.query(`select delete_at_field($1, $2)`, [orgA, extraField.id])
      const cellsAfterSchemaChanges = await db.query<{ cells: Record<string, unknown> }>(
        `select cells from at_records where id = $1`, [record.id],
      )
      expect(cellsAfterSchemaChanges.rows[0].cells).toEqual({ [field.id]: 'before' })

      await db.query(
        `select patch_at_record_cells($1, $2, jsonb_build_object($3::text, 'after'))`,
        [orgA, record.id, field.id],
      )
      const { rows: [logged] } = await db.query<{ batch_id: string; before_json: { cells: Record<string, unknown> }; after_json: { cells: Record<string, unknown> } }>(
        `select batch_id, before_json, after_json from at_operations
         where entity_type = 'at_records' and op_type = 'patch' order by created_at desc limit 1`,
      )
      expect(logged.before_json.cells).toEqual({ [field.id]: 'before' })
      expect(logged.after_json.cells).toEqual({ [field.id]: 'after' })

      await db.query(`select undo_at_operation_batch($1, $2, $3)`, [orgA, base.id, logged.batch_id])
      const { rows: [undone] } = await db.query<{ cells: Record<string, unknown> }>(
        `select cells from at_records where id = $1`, [record.id],
      )
      expect(undone.cells).toEqual({ [field.id]: 'before' })

      await db.query(`select redo_at_operation_batch($1, $2, $3)`, [orgA, base.id, logged.batch_id])
      const { rows: [redone] } = await db.query<{ cells: Record<string, unknown> }>(
        `select cells from at_records where id = $1`, [record.id],
      )
      expect(redone.cells).toEqual({ [field.id]: 'after' })
      await expect(db.query(`update at_operations set op_type = 'tampered' where batch_id = $1`, [logged.batch_id]))
        .rejects.toThrow()
    } finally {
      await db.close()
    }
  })

  it('creates an audited primary text field and prevents deleting, hiding, moving, or replacing it', async () => {
    const db = await createP0Database()
    const batchId = '60000000-0000-4000-8000-000000000009'
    try {
      await seedOrganizations(db)
      await setAuthUser(db, userA)
      const { rows: [workspace] } = await db.query<{ id: string }>(
        `select create_at_workspace($1, 'Workspace') as id`, [orgA],
      )
      const { rows: [base] } = await db.query<{ id: string }>(
        `select create_at_base($1, $2, 'Base') as id`, [orgA, workspace.id],
      )
      const { rows: [table] } = await db.query<{ id: string }>(
        `select create_at_table($1, $2, 'Empty table', 'a0', $3) as id`, [orgA, base.id, batchId],
      )
      const { rows: [field] } = await db.query<{
        id: string
        name: string
        field_type: string
        is_primary: boolean
        position: string
      }>(
        `select id, name, field_type, is_primary, position from at_fields where table_id = $1`,
        [table.id],
      )
      expect(field).toMatchObject({
        name: 'الاسم',
        field_type: 'single_line_text',
        is_primary: true,
        position: 'a0',
      })
      const { rows: [operations] } = await db.query<{ count: number }>(
        `select count(*)::int as count from at_operations where base_id = $1 and batch_id = $2`,
        [base.id, batchId],
      )
      expect(operations.count).toBe(2)

      await expect(db.query(`select delete_at_field($1, $2)`, [orgA, field.id]))
        .rejects.toThrow('PRIMARY_FIELD_CANNOT_BE_DELETED')
      await expect(db.query(
        `select update_at_field($1, $2, 'الاسم', null, 'single_line_text', '{}'::jsonb, null, true, 'a1')`,
        [orgA, field.id],
      )).rejects.toThrow('PRIMARY_FIELD_CANNOT_BE_MOVED')
      await expect(db.query(
        `select update_at_field($1, $2, 'الاسم', null, 'single_line_text', '{}'::jsonb, null, false, 'a0')`,
        [orgA, field.id],
      )).rejects.toThrow('PRIMARY_FIELD_CANNOT_BE_DEMOTED')
      await expect(db.query(
        `select create_at_view($1, $2, 'Grid', 'grid', jsonb_build_object('hiddenFieldIds', jsonb_build_array($3::text)))`,
        [orgA, table.id, field.id],
      )).rejects.toThrow('PRIMARY_FIELD_CANNOT_BE_HIDDEN')
      await expect(db.query(
        `select create_at_field($1, $2, 'Replacement', 'single_line_text', '{}'::jsonb, null, true)`,
        [orgA, table.id],
      )).rejects.toThrow('PRIMARY_FIELD_EXISTS')
    } finally {
      await db.close()
    }
  })

  it('groups schema conversion and cell changes into one explicitly assigned undo batch', async () => {
    const db = await createP0Database()
    const batchId = '60000000-0000-4000-8000-000000000001'
    try {
      await seedOrganizations(db)
      await setAuthUser(db, userA)
      const { rows: [workspace] } = await db.query<{ id: string }>(
        `select create_at_workspace($1, 'Workspace') as id`, [orgA],
      )
      const { rows: [base] } = await db.query<{ id: string }>(
        `select create_at_base($1, $2, 'Base') as id`, [orgA, workspace.id],
      )
      const { rows: [table] } = await db.query<{ id: string }>(
        `select create_at_table($1, $2, 'Bookings') as id`, [orgA, base.id],
      )
      const { rows: [field] } = await db.query<{ id: string }>(
        `select create_at_field($1, $2, 'Count', 'single_line_text') as id`, [orgA, table.id],
      )
      const { rows: [record] } = await db.query<{ id: string }>(
        `select create_at_record($1, $2, jsonb_build_object($3::text, '8')) as id`,
        [orgA, table.id, field.id],
      )
      await db.query(
        `select update_at_field($1, $2, 'Count', null, 'number', '{}'::jsonb, null, false, 'a0', $3)`,
        [orgA, field.id, batchId],
      )
      await db.query(
        `select patch_at_record_cells($1, $2, jsonb_build_object($3::text, 8), $4)`,
        [orgA, record.id, field.id, batchId],
      )
      const { rows: [count] } = await db.query<{ count: number }>(
        `select count(*)::int as count from at_operations where base_id = $1 and batch_id = $2`,
        [base.id, batchId],
      )
      expect(count.count).toBe(2)
      await db.query(`select undo_at_operation_batch($1, $2, $3)`, [orgA, base.id, batchId])
      const { rows: [restoredField] } = await db.query<{ field_type: string }>(
        `select field_type from at_fields where id = $1`, [field.id],
      )
      const { rows: [restoredRecord] } = await db.query<{ cells: Record<string, unknown> }>(
        `select cells from at_records where id = $1`, [record.id],
      )
      expect(restoredField.field_type).toBe('single_line_text')
      expect(restoredRecord.cells).toEqual({ [field.id]: '8' })
      await db.query(`select redo_at_operation_batch($1, $2, $3)`, [orgA, base.id, batchId])
    } finally {
      await db.close()
    }
  })

  it('removes PUBLIC and anon execution from every new SECURITY DEFINER function', async () => {
    const db = await createP0Database()
    try {
      const { rows } = await db.query<{ public_execute: boolean; anon_execute: boolean }>(`
        select coalesce(bool_or(acl.grantee = 0 and acl.privilege_type = 'EXECUTE'), false) as public_execute,
          coalesce(bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')), false) as anon_execute
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
        where n.nspname = 'public' and p.prosecdef
      `)
      expect(rows[0]).toEqual({ public_execute: false, anon_execute: false })
    } finally {
      await db.close()
    }
  })
})
