import { describe, expect, it } from 'vitest'
import { createP0Database } from '../helpers/pglite'

type RpcGrant = {
  signature: string
  authenticated_execute: boolean
  service_role_execute: boolean
}

async function readRoleGrants(db: Awaited<ReturnType<typeof createP0Database>>) {
  return (await db.query<RpcGrant>(`
    select p.oid::regprocedure::text as signature,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
      has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_execute
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
    order by signature
  `)).rows
}

describe('SECURITY DEFINER RPC lockdown', () => {
  it('removes PUBLIC and anon execution while preserving authenticated and service grants', async () => {
    const before = await createP0Database({ includeSecurityDefinerLockdown: false })
    const after = await createP0Database()
    try {
      const beforeGrants = await readRoleGrants(before)
      const afterGrants = await readRoleGrants(after)
      const auditFunction = 'log_audit_event(uuid,audit_actor_type,text,text,text,jsonb)'

      expect(afterGrants.map(({ signature }) => signature)).toEqual(beforeGrants.map(({ signature }) => signature))
      expect(afterGrants.filter(({ signature }) => signature !== auditFunction))
        .toEqual(beforeGrants.filter(({ signature }) => signature !== auditFunction))
      expect(afterGrants.find(({ signature }) => signature === auditFunction)).toMatchObject({
        authenticated_execute: false,
        service_role_execute: false,
      })

      const exposure = await after.query<{ public_execute: boolean; anon_execute: boolean }>(`
        select coalesce(bool_or(acl.grantee = 0 and acl.privilege_type = 'EXECUTE'), false) as public_execute,
          bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')) as anon_execute
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
        where n.nspname = 'public' and p.prosecdef
      `)
      expect(exposure.rows[0]).toEqual({ public_execute: false, anon_execute: false })
    } finally {
      await before.close()
      await after.close()
    }
  })
})
