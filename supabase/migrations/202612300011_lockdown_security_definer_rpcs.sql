do $$
declare
  rpc record;
begin
  for rpc in
    select p.oid,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
      has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_execute
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
  loop
    if rpc.authenticated_execute then
      execute format('grant execute on function %s to authenticated', rpc.oid::regprocedure);
    end if;
    if rpc.service_role_execute then
      execute format('grant execute on function %s to service_role', rpc.oid::regprocedure);
    end if;
    execute format('revoke execute on function %s from public, anon', rpc.oid::regprocedure);
  end loop;
end;
$$;

revoke execute on function public.log_audit_event(
  uuid, public.audit_actor_type, text, text, text, jsonb
) from public, anon, authenticated, service_role;
