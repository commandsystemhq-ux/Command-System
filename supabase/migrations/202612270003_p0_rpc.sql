create or replace function log_audit_event(
  p_org_id uuid,
  p_actor_type audit_actor_type,
  p_action text,
  p_resource_type text,
  p_resource_id text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_clean jsonb;
begin
  v_clean := p_metadata
    - 'ciphertext' - 'iv' - 'auth_tag' - 'authTag' - 'secret' - 'api_key'
    - 'password' - 'token' - 'vault';
  insert into audit_logs (
    organization_id, actor_type, actor_id, action,
    resource_type, resource_id, metadata
  ) values (
    p_org_id, p_actor_type, auth.uid(), p_action,
    p_resource_type, p_resource_id, coalesce(v_clean, '{}'::jsonb)
  ) returning id into v_id;
  return v_id;
end;
$$;

create or replace function create_organization(p_name text, p_slug text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org_id uuid;
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then raise exception 'AUTH_REQUIRED'; end if;
  insert into organizations (name, slug, created_by)
  values (p_name, p_slug, v_user_id)
  returning id into v_org_id;
  insert into organization_members (organization_id, user_id, role)
  values (v_org_id, v_user_id, 'owner');
  insert into organization_usage_limits (
    organization_id, monthly_token_limit, monthly_budget_usd,
    current_period_start
  ) values (
    v_org_id, 1000000, 50.000000, now()
  );
  perform log_audit_event(v_org_id, 'user', 'organization.created', 'organization', v_org_id::text,
    jsonb_build_object('name', p_name, 'slug', p_slug));
  return v_org_id;
end;
$$;

create or replace function add_or_update_member(
  p_org_id uuid,
  p_target_user_id uuid,
  p_role org_role
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing org_role;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  select role into v_existing from organization_members
  where organization_id = p_org_id and user_id = p_target_user_id;
  if v_existing = 'owner' and get_org_role(p_org_id) <> 'owner' then
    raise exception 'FORBIDDEN';
  end if;
  if p_role = 'owner' and get_org_role(p_org_id) <> 'owner' then
    raise exception 'FORBIDDEN';
  end if;
  insert into organization_members (organization_id, user_id, role)
  values (p_org_id, p_target_user_id, p_role)
  on conflict (organization_id, user_id) do update set role = excluded.role;
  perform log_audit_event(p_org_id, 'user', 'member.upserted', 'organization_member',
    p_target_user_id::text, jsonb_build_object('role', p_role::text));
end;
$$;

create or replace function remove_member(p_org_id uuid, p_target_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target_role org_role;
  v_owner_count int;
begin
  if get_org_role(p_org_id) <> 'owner' then raise exception 'FORBIDDEN'; end if;
  select role into v_target_role from organization_members
  where organization_id = p_org_id and user_id = p_target_user_id;
  if v_target_role = 'owner' then
    select count(*) into v_owner_count from organization_members
    where organization_id = p_org_id and role = 'owner';
    if v_owner_count <= 1 then raise exception 'LAST_OWNER'; end if;
  end if;
  delete from organization_members
  where organization_id = p_org_id and user_id = p_target_user_id;
  perform log_audit_event(p_org_id, 'user', 'member.removed', 'organization_member',
    p_target_user_id::text, '{}'::jsonb);
end;
$$;

create or replace function upsert_organization_secret(
  p_org_id uuid,
  p_provider text,
  p_label text,
  p_ciphertext text,
  p_iv text,
  p_auth_tag text,
  p_key_version int,
  p_masked_preview text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  insert into organization_secrets (
    organization_id, provider, label, ciphertext, iv, auth_tag,
    key_version, masked_preview, created_by
  ) values (
    p_org_id, p_provider, p_label, p_ciphertext, p_iv, p_auth_tag,
    p_key_version, p_masked_preview, auth.uid()
  )
  on conflict (organization_id, provider, label) do update set
    ciphertext = excluded.ciphertext,
    iv = excluded.iv,
    auth_tag = excluded.auth_tag,
    key_version = excluded.key_version,
    masked_preview = excluded.masked_preview,
    updated_at = now()
  returning id into v_id;
  perform log_audit_event(p_org_id, 'user', 'secret.upserted', 'organization_secret',
    v_id::text, jsonb_build_object('provider', p_provider, 'label', p_label));
  return v_id;
end;
$$;

create or replace function delete_organization_secret(p_org_id uuid, p_secret_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  delete from organization_secrets
  where organization_id = p_org_id and id = p_secret_id;
  perform log_audit_event(p_org_id, 'user', 'secret.deleted', 'organization_secret',
    p_secret_id::text, '{}'::jsonb);
end;
$$;

create or replace function list_organization_secrets(p_org_id uuid)
returns table (
  id uuid,
  provider text,
  label text,
  key_version int,
  masked_preview text,
  created_by uuid,
  created_at timestamptz,
  updated_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select s.id, s.provider, s.label, s.key_version, s.masked_preview,
         s.created_by, s.created_at, s.updated_at
  from organization_secrets s
  where s.organization_id = p_org_id
    and has_min_role(p_org_id, 'manager');
$$;

create or replace function update_usage_limits(
  p_org_id uuid,
  p_monthly_token_limit bigint,
  p_monthly_budget_usd numeric,
  p_warning_threshold_pct int,
  p_hard_stop_enabled boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if get_org_role(p_org_id) <> 'owner' then raise exception 'FORBIDDEN'; end if;
  if p_warning_threshold_pct < 1 or p_warning_threshold_pct > 100 then
    raise exception 'INVALID_THRESHOLD';
  end if;
  update organization_usage_limits
  set monthly_token_limit = p_monthly_token_limit,
      monthly_budget_usd = p_monthly_budget_usd,
      warning_threshold_pct = p_warning_threshold_pct,
      hard_stop_enabled = p_hard_stop_enabled,
      updated_at = now()
  where organization_id = p_org_id;
  perform log_audit_event(p_org_id, 'user', 'usage_limits.updated', 'organization_usage_limits',
    p_org_id::text, jsonb_build_object(
      'monthly_token_limit', p_monthly_token_limit,
      'warning_threshold_pct', p_warning_threshold_pct,
      'hard_stop_enabled', p_hard_stop_enabled
    ));
end;
$$;

create or replace function record_ai_usage(
  p_org_id uuid,
  p_task_type text,
  p_model_tier model_tier,
  p_model_id text,
  p_input_tokens int,
  p_output_tokens int,
  p_cost_usd numeric
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limits organization_usage_limits%rowtype;
  v_tokens bigint;
  v_cost numeric(12,6);
  v_event_id uuid;
  v_total_tokens bigint;
  v_total_cost numeric(12,6);
  v_token_pct numeric;
  v_cost_pct numeric;
begin
  if not is_org_member(p_org_id) then raise exception 'FORBIDDEN'; end if;
  select * into v_limits
  from organization_usage_limits
  where organization_id = p_org_id
  for update;

  if v_limits.organization_id is null then raise exception 'LIMITS_NOT_FOUND'; end if;
  if v_limits.current_period_start is null
     or v_limits.current_period_start < date_trunc('month', now()) then
    update organization_usage_limits
    set current_period_start = date_trunc('month', now()),
        current_period_tokens = 0,
        current_period_cost_usd = 0,
        updated_at = now()
    where organization_id = p_org_id;
    v_limits.current_period_tokens := 0;
    v_limits.current_period_cost_usd := 0;
  end if;

  v_tokens := p_input_tokens + p_output_tokens;
  v_cost := p_cost_usd::numeric(12,6);
  v_total_tokens := v_limits.current_period_tokens + v_tokens;
  v_total_cost := v_limits.current_period_cost_usd + v_cost;

  if v_limits.hard_stop_enabled
     and (v_total_tokens > v_limits.monthly_token_limit
          or v_total_cost > v_limits.monthly_budget_usd) then
    raise exception 'QUOTA_EXCEEDED';
  end if;

  update organization_usage_limits
  set current_period_tokens = v_total_tokens,
      current_period_cost_usd = v_total_cost,
      updated_at = now()
  where organization_id = p_org_id;

  insert into ai_usage_events (
    organization_id, actor_user_id, task_type, model_tier,
    model_id, input_tokens, output_tokens, cost_usd, status
  ) values (
    p_org_id, auth.uid(), p_task_type, p_model_tier,
    p_model_id, p_input_tokens, p_output_tokens, v_cost, 'completed'
  ) returning id into v_event_id;

  v_token_pct := 100.0 * v_total_tokens / nullif(v_limits.monthly_token_limit, 0);
  v_cost_pct := 100.0 * v_total_cost / nullif(v_limits.monthly_budget_usd, 0);
  if coalesce(v_token_pct, 0) >= v_limits.warning_threshold_pct
     or coalesce(v_cost_pct, 0) >= v_limits.warning_threshold_pct then
    perform log_audit_event(p_org_id, 'system', 'usage.warning', 'organization_usage_limits',
      p_org_id::text, jsonb_build_object(
        'threshold_pct', v_limits.warning_threshold_pct,
        'current_period_tokens', v_total_tokens,
        'current_period_cost_usd', v_total_cost
      ));
  end if;
  return v_event_id;
end;
$$;
