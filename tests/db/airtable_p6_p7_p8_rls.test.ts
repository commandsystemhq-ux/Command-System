import { describe, expect, it } from 'vitest'
import { createP0Database, setAuthUser } from '../helpers/pglite'

const orgA = '61000000-0000-4000-8000-000000000001'
const orgB = '61000000-0000-4000-8000-000000000002'
const owner = '62000000-0000-4000-8000-000000000001'
const readonlyUser = '62000000-0000-4000-8000-000000000002'
const commenter = '62000000-0000-4000-8000-000000000003'

async function seed(db: Awaited<ReturnType<typeof createP0Database>>) {
  await db.exec('reset role')
  await db.query(`insert into organizations (id,name,slug,created_by) values ($1,'A','batch3a-a',$2),($3,'B','batch3a-b',$4)`,
    [orgA,owner,orgB,'62000000-0000-4000-8000-000000000004'])
  await db.query(`insert into organization_members (organization_id,user_id,role) values ($1,$2,'owner')`,[orgA,owner])
  await setAuthUser(db,owner)
  const {rows:[workspace]}=await db.query<{id:string}>("select create_at_workspace($1,'Workspace') as id",[orgA])
  const {rows:[base]}=await db.query<{id:string}>("select create_at_base($1,$2,'Base') as id",[orgA,workspace.id])
  const {rows:[table]}=await db.query<{id:string}>("select create_at_table($1,$2,'Customers') as id",[orgA,base.id])
  const {rows:[record]}=await db.query<{id:string}>("select create_at_record($1,$2,'{}'::jsonb) as id",[orgA,table.id])
  return {baseId:base.id,tableId:table.id,recordId:record.id}
}

describe('Airtable Batch 3-A tenant security',()=>{
  it('isolates new tables and revokes PUBLIC/anon RPC execution',async()=>{
    const db=await createP0Database()
    try{
      await seed(db)
      const tables=['at_forms','at_base_members','at_table_permissions','at_field_permissions','at_invites','at_view_shares','at_base_snapshots','at_record_comments','at_automations','at_automation_runs']
      for(const table of tables){
        await db.exec(`reset role`)
        await setAuthUser(db,readonlyUser)
        const result=await db.query(`select * from ${table}`)
        expect(result.rows).toEqual([])
        await db.exec('reset role')
      }
      const {rows}=await db.query<{name:string;anon:boolean;public:boolean}>(`
        select p.proname as name,
          has_function_privilege('anon',p.oid,'EXECUTE') as anon,
          has_function_privilege('public',p.oid,'EXECUTE') as public
        from pg_proc p
        where p.proname in (
          'create_at_form','submit_at_public_form','add_at_base_member','create_at_record_comment',
          'create_at_snapshot','restore_at_snapshot','run_at_automation','create_at_invite',
          'create_at_view_share','create_at_automation','update_at_automation'
        )
      `)
      expect(rows.every((row)=>row.anon===false&&row.public===false)).toBe(true)
    }finally{await db.close()}
  })

  it('enforces read_only/commenter roles and field edit permissions',async()=>{
    const db=await createP0Database()
    try{
      const ids=await seed(db)
      await db.exec('reset role')
      await db.query(`insert into organization_members (organization_id,user_id,role) values ($1,$2,'viewer'),($1,$3,'viewer')`,[orgA,readonlyUser,commenter])
      await db.query(`select add_at_base_member($1,$2,$3,'read_only')`,[orgA,ids.baseId,readonlyUser])
      await db.query(`select add_at_base_member($1,$2,$3,'commenter')`,[orgA,ids.baseId,commenter])
      await setAuthUser(db,readonlyUser)
      await expect(db.query(`select patch_at_record_cells($1,$2,'{"name":"blocked"}'::jsonb)`,[orgA,ids.recordId])).rejects.toThrow()
      await expect(db.query(`select create_at_record_comment($1,$2,$3,'blocked')`,[orgA,ids.baseId,ids.recordId])).rejects.toThrow()

      await setAuthUser(db,commenter)
      const {rows:[comment]}=await db.query<{id:string}>(`select create_at_record_comment($1,$2,$3,'ملاحظتي') as id`,
        [orgA,ids.baseId,ids.recordId])
      expect(comment.id).toBeTruthy()
      await expect(db.query(`select patch_at_record_cells($1,$2,'{"name":"blocked"}'::jsonb)`,[orgA,ids.recordId])).rejects.toThrow()

      await setAuthUser(db,owner)
      await db.query(`select create_at_snapshot($1,$2,'قبل التعديل')`,[orgA,ids.baseId])
      await db.query(`select delete_at_record($1,$2,$3)`,[orgA,ids.recordId,crypto.randomUUID()])
      await db.query(`select restore_at_record($1,$2,$3)`,[orgA,ids.recordId,crypto.randomUUID()])
    }finally{await db.close()}
  })

  it('submits public forms and rejects honeypot submissions',async()=>{
    const db=await createP0Database()
    try{
      const ids=await seed(db)
      const hash='a'.repeat(64)
      const {rows:[form]}=await db.query<{id:string}>(`select create_at_form($1,$2,$3,'طلب','وصف','شكر','', '', '{}'::jsonb,$4) as id`,
        [orgA,ids.baseId,ids.tableId,hash])
      expect(form.id).toBeTruthy()
      await db.exec('reset role')
      await setAuthUser(db,null)
      await expect(db.query(`select submit_at_public_form($1,'{"name":"عميل"}'::jsonb,'bot')`,[hash])).rejects.toThrow()
      await db.query(`reset role`)
      await setAuthUser(db,owner)
      const {rows:[submission]}=await db.query<{id:string}>(`select submit_at_public_form($1,'{"name":"عميل"}'::jsonb,null) as id`,
        [hash])
      expect(submission.id).toBeTruthy()
    }finally{await db.close()}
  })
})
