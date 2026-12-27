create type onboarding_session_status as enum ('in_progress', 'completed', 'cancelled');
create type onboarding_message_role as enum ('user', 'assistant', 'system');
create type sandbox_run_status as enum ('queued', 'running', 'succeeded', 'failed', 'cancelled');
create type crm_record_stage as enum ('lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost');
create type crm_activity_type as enum ('note', 'stage_changed', 'created', 'updated');

create table onboarding_sessions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  created_by uuid not null,
  status onboarding_session_status not null default 'in_progress',
  context jsonb not null default '{}'::jsonb check (jsonb_typeof(context) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table onboarding_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  session_id uuid not null references onboarding_sessions(id) on delete cascade,
  role onboarding_message_role not null,
  content text not null check (length(btrim(content)) > 0),
  created_by uuid not null,
  created_at timestamptz not null default now()
);

create table system_blueprints (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  created_by uuid not null,
  version int not null check (version > 0),
  blueprint jsonb not null check (jsonb_typeof(blueprint) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, version)
);

create table sandbox_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  blueprint_id uuid not null references system_blueprints(id) on delete restrict,
  created_by uuid not null,
  status sandbox_run_status not null default 'queued',
  input jsonb not null default '{}'::jsonb check (jsonb_typeof(input) = 'object'),
  result jsonb check (result is null or jsonb_typeof(result) = 'object'),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  check (finished_at is null or started_at is not null)
);

create table sandbox_steps (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  sandbox_run_id uuid not null references sandbox_runs(id) on delete cascade,
  sequence_number int not null check (sequence_number > 0),
  step_type text not null check (length(btrim(step_type)) > 0),
  input jsonb not null default '{}'::jsonb check (jsonb_typeof(input) = 'object'),
  output jsonb check (output is null or jsonb_typeof(output) = 'object'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (sandbox_run_id, sequence_number)
);

create table stress_test_results (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  sandbox_run_id uuid not null references sandbox_runs(id) on delete cascade,
  created_by uuid not null,
  passed boolean not null,
  metrics jsonb not null default '{}'::jsonb check (jsonb_typeof(metrics) = 'object'),
  created_at timestamptz not null default now()
);

create table crm_entities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  entity_key text not null check (length(btrim(entity_key)) > 0),
  display_name text not null check (length(btrim(display_name)) > 0),
  blueprint_id uuid not null references system_blueprints(id) on delete restrict,
  definition jsonb not null default '{}'::jsonb check (jsonb_typeof(definition) = 'object'),
  synced_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, entity_key)
);

create table crm_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  entity_id uuid not null references crm_entities(id) on delete restrict,
  created_by uuid not null,
  updated_by uuid not null,
  stage crm_record_stage not null default 'lead',
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table crm_activities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  record_id uuid not null references crm_records(id) on delete cascade,
  sequence_number int not null check (sequence_number > 0),
  actor_id uuid not null,
  activity_type crm_activity_type not null,
  body text,
  from_stage crm_record_stage,
  to_stage crm_record_stage,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  check (
    (activity_type = 'stage_changed' and from_stage is not null and to_stage is not null)
    or (activity_type <> 'stage_changed' and from_stage is null and to_stage is null)
  ),
  unique (record_id, sequence_number)
);

create index onboarding_sessions_org_recent_idx on onboarding_sessions (organization_id, created_at desc);
create index onboarding_messages_session_idx on onboarding_messages (organization_id, session_id, created_at);
create index system_blueprints_org_recent_idx on system_blueprints (organization_id, version desc);
create index sandbox_runs_org_recent_idx on sandbox_runs (organization_id, created_at desc);
create index sandbox_steps_run_idx on sandbox_steps (organization_id, sandbox_run_id, sequence_number);
create index stress_test_results_run_idx on stress_test_results (organization_id, sandbox_run_id, created_at);
create index crm_entities_org_idx on crm_entities (organization_id);
create index crm_records_org_stage_idx on crm_records (organization_id, stage, updated_at desc);
create index crm_records_entity_idx on crm_records (organization_id, entity_id);
create index crm_activities_record_timeline_idx on crm_activities (organization_id, record_id, created_at);

alter table onboarding_sessions enable row level security;
alter table onboarding_messages enable row level security;
alter table system_blueprints enable row level security;
alter table sandbox_runs enable row level security;
alter table sandbox_steps enable row level security;
alter table stress_test_results enable row level security;
alter table crm_entities enable row level security;
alter table crm_records enable row level security;
alter table crm_activities enable row level security;

alter table onboarding_sessions force row level security;
alter table onboarding_messages force row level security;
alter table system_blueprints force row level security;
alter table sandbox_runs force row level security;
alter table sandbox_steps force row level security;
alter table stress_test_results force row level security;
alter table crm_entities force row level security;
alter table crm_records force row level security;
alter table crm_activities force row level security;

create policy onboarding_sessions_select_member on onboarding_sessions
for select using (is_org_member(organization_id));
create policy onboarding_messages_select_member on onboarding_messages
for select using (is_org_member(organization_id));
create policy system_blueprints_select_member on system_blueprints
for select using (is_org_member(organization_id));
create policy sandbox_runs_select_member on sandbox_runs
for select using (is_org_member(organization_id));
create policy sandbox_steps_select_member on sandbox_steps
for select using (is_org_member(organization_id));
create policy stress_test_results_select_member on stress_test_results
for select using (is_org_member(organization_id));
create policy crm_entities_select_member on crm_entities
for select using (is_org_member(organization_id));
create policy crm_records_select_member on crm_records
for select using (is_org_member(organization_id));
create policy crm_activities_select_member on crm_activities
for select using (is_org_member(organization_id));

revoke insert, update, delete, truncate, references, trigger on
  onboarding_sessions, onboarding_messages, system_blueprints, sandbox_runs,
  sandbox_steps, stress_test_results, crm_entities, crm_records, crm_activities
from anon, authenticated;

create or replace function create_onboarding_session(p_org_id uuid, p_context jsonb default '{}'::jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_session_id uuid;
begin
  if v_user_id is null then raise exception 'AUTH_REQUIRED'; end if;
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(coalesce(p_context, '{}'::jsonb)) <> 'object' then raise exception 'INVALID_CONTEXT'; end if;
  insert into onboarding_sessions (organization_id, created_by, context)
  values (p_org_id, v_user_id, coalesce(p_context, '{}'::jsonb))
  returning id into v_session_id;
  perform log_audit_event(p_org_id, 'user', 'onboarding.session.created', 'onboarding_session',
    v_session_id::text, '{}'::jsonb);
  return v_session_id;
end;
$$;

create or replace function append_onboarding_message(
  p_org_id uuid, p_session_id uuid, p_role onboarding_message_role, p_content text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_owner_id uuid;
  v_message_id uuid;
begin
  if v_user_id is null then raise exception 'AUTH_REQUIRED'; end if;
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  select created_by into v_owner_id from onboarding_sessions
  where id = p_session_id and organization_id = p_org_id and status = 'in_progress';
  if not found then raise exception 'SESSION_NOT_FOUND'; end if;
  if v_owner_id <> v_user_id and not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if p_role <> 'user' and not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  insert into onboarding_messages (organization_id, session_id, role, content, created_by)
  values (p_org_id, p_session_id, p_role, p_content, v_user_id)
  returning id into v_message_id;
  perform log_audit_event(p_org_id, 'user', 'onboarding.message.appended', 'onboarding_message',
    v_message_id::text, jsonb_build_object('session_id', p_session_id));
  return v_message_id;
end;
$$;

create or replace function save_system_blueprint(p_org_id uuid, p_blueprint jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_version int;
  v_blueprint_id uuid;
begin
  if v_user_id is null then raise exception 'AUTH_REQUIRED'; end if;
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(p_blueprint) <> 'object' then raise exception 'INVALID_BLUEPRINT'; end if;
  select coalesce(max(version), 0) + 1 into v_version
  from system_blueprints where organization_id = p_org_id;
  insert into system_blueprints (organization_id, created_by, version, blueprint)
  values (p_org_id, v_user_id, v_version, p_blueprint)
  returning id into v_blueprint_id;
  perform log_audit_event(p_org_id, 'user', 'blueprint.saved', 'system_blueprint',
    v_blueprint_id::text, jsonb_build_object('version', v_version));
  return v_blueprint_id;
end;
$$;

create or replace function patch_system_blueprint(p_org_id uuid, p_blueprint_id uuid, p_patch jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_creator uuid;
begin
  if v_user_id is null then raise exception 'AUTH_REQUIRED'; end if;
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(p_patch) <> 'object' then raise exception 'INVALID_PATCH'; end if;
  select created_by into v_creator from system_blueprints
  where id = p_blueprint_id and organization_id = p_org_id for update;
  if not found then raise exception 'BLUEPRINT_NOT_FOUND'; end if;
  if v_creator <> v_user_id and get_org_role(p_org_id) <> 'owner' then raise exception 'FORBIDDEN'; end if;
  update system_blueprints set blueprint = blueprint || p_patch, updated_at = now()
  where id = p_blueprint_id and organization_id = p_org_id;
  perform log_audit_event(p_org_id, 'user', 'blueprint.patched', 'system_blueprint',
    p_blueprint_id::text, jsonb_build_object(
      'patch_keys', (select jsonb_agg(key) from jsonb_object_keys(p_patch) as keys(key))
    ));
end;
$$;

create or replace function create_sandbox_run(
  p_org_id uuid, p_blueprint_id uuid, p_input jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_run_id uuid;
begin
  if v_user_id is null then raise exception 'AUTH_REQUIRED'; end if;
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(coalesce(p_input, '{}'::jsonb)) <> 'object' then raise exception 'INVALID_INPUT'; end if;
  if not exists (select 1 from system_blueprints where id = p_blueprint_id and organization_id = p_org_id) then
    raise exception 'BLUEPRINT_NOT_FOUND';
  end if;
  insert into sandbox_runs (organization_id, blueprint_id, created_by, input)
  values (p_org_id, p_blueprint_id, v_user_id, coalesce(p_input, '{}'::jsonb))
  returning id into v_run_id;
  perform log_audit_event(p_org_id, 'user', 'sandbox.run.created', 'sandbox_run', v_run_id::text, '{}'::jsonb);
  return v_run_id;
end;
$$;

create or replace function record_sandbox_step(
  p_org_id uuid, p_sandbox_run_id uuid, p_sequence_number int, p_step_type text,
  p_input jsonb default '{}'::jsonb, p_output jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_creator uuid;
  v_step_id uuid;
begin
  if v_user_id is null then raise exception 'AUTH_REQUIRED'; end if;
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  select created_by into v_creator from sandbox_runs
  where id = p_sandbox_run_id and organization_id = p_org_id and status in ('queued', 'running')
  for update;
  if not found then raise exception 'SANDBOX_RUN_NOT_FOUND'; end if;
  if v_creator <> v_user_id and not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  insert into sandbox_steps (organization_id, sandbox_run_id, sequence_number, step_type, input, output, created_by)
  values (p_org_id, p_sandbox_run_id, p_sequence_number, p_step_type, coalesce(p_input, '{}'::jsonb), p_output, v_user_id)
  returning id into v_step_id;
  update sandbox_runs set status = 'running', started_at = coalesce(started_at, now())
  where id = p_sandbox_run_id and organization_id = p_org_id;
  perform log_audit_event(p_org_id, 'user', 'sandbox.step.recorded', 'sandbox_step', v_step_id::text,
    jsonb_build_object('sandbox_run_id', p_sandbox_run_id, 'sequence_number', p_sequence_number));
  return v_step_id;
end;
$$;

create or replace function save_stress_test_result(
  p_org_id uuid, p_sandbox_run_id uuid, p_passed boolean, p_metrics jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_creator uuid;
  v_result_id uuid;
begin
  if v_user_id is null then raise exception 'AUTH_REQUIRED'; end if;
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  select created_by into v_creator from sandbox_runs
  where id = p_sandbox_run_id and organization_id = p_org_id
  for update;
  if not found then raise exception 'SANDBOX_RUN_NOT_FOUND'; end if;
  if v_creator <> v_user_id and not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(coalesce(p_metrics, '{}'::jsonb)) <> 'object' then raise exception 'INVALID_METRICS'; end if;
  insert into stress_test_results (organization_id, sandbox_run_id, created_by, passed, metrics)
  values (p_org_id, p_sandbox_run_id, v_user_id, p_passed, coalesce(p_metrics, '{}'::jsonb))
  returning id into v_result_id;
  perform log_audit_event(p_org_id, 'user', 'sandbox.stress_test.saved', 'stress_test_result',
    v_result_id::text, jsonb_build_object('sandbox_run_id', p_sandbox_run_id, 'passed', p_passed));
  return v_result_id;
end;
$$;

create or replace function finalize_sandbox_run(
  p_org_id uuid, p_sandbox_run_id uuid, p_status sandbox_run_status, p_result jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_creator uuid;
begin
  if v_user_id is null then raise exception 'AUTH_REQUIRED'; end if;
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if p_status not in ('succeeded', 'failed', 'cancelled') then raise exception 'INVALID_FINAL_STATUS'; end if;
  if jsonb_typeof(coalesce(p_result, '{}'::jsonb)) <> 'object' then raise exception 'INVALID_RESULT'; end if;
  select created_by into v_creator from sandbox_runs
  where id = p_sandbox_run_id and organization_id = p_org_id and status in ('queued', 'running')
  for update;
  if not found then raise exception 'SANDBOX_RUN_NOT_FOUND'; end if;
  if v_creator <> v_user_id and not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  update sandbox_runs
  set status = p_status, result = coalesce(p_result, '{}'::jsonb),
      started_at = coalesce(started_at, now()), finished_at = now()
  where id = p_sandbox_run_id and organization_id = p_org_id;
  perform log_audit_event(p_org_id, 'user', 'sandbox.run.finalized', 'sandbox_run', p_sandbox_run_id::text,
    jsonb_build_object('status', p_status::text));
end;
$$;

create or replace function sync_crm_entities_from_blueprint(p_org_id uuid, p_blueprint_id uuid)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_blueprint jsonb;
  v_entity jsonb;
  v_key text;
  v_count int := 0;
begin
  if v_user_id is null then raise exception 'AUTH_REQUIRED'; end if;
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  select blueprint into v_blueprint from system_blueprints
  where id = p_blueprint_id and organization_id = p_org_id;
  if not found then raise exception 'BLUEPRINT_NOT_FOUND'; end if;
  if jsonb_typeof(coalesce(v_blueprint->'crm_entities', '[]'::jsonb)) <> 'array' then
    raise exception 'INVALID_CRM_ENTITIES';
  end if;
  for v_entity in select value from jsonb_array_elements(coalesce(v_blueprint->'crm_entities', '[]'::jsonb))
  loop
    v_key := coalesce(v_entity->>'key', v_entity->>'name');
    if v_key is null or length(btrim(v_key)) = 0 then raise exception 'INVALID_CRM_ENTITY'; end if;
    insert into crm_entities (organization_id, entity_key, display_name, blueprint_id, definition, synced_by)
    values (p_org_id, v_key, coalesce(v_entity->>'display_name', v_entity->>'name', v_key),
      p_blueprint_id, v_entity, v_user_id)
    on conflict (organization_id, entity_key) do update set
      display_name = excluded.display_name, blueprint_id = excluded.blueprint_id,
      definition = excluded.definition, synced_by = excluded.synced_by, updated_at = now();
    v_count := v_count + 1;
  end loop;
  perform log_audit_event(p_org_id, 'user', 'crm.entities.synced', 'system_blueprint',
    p_blueprint_id::text, jsonb_build_object('count', v_count));
  return v_count;
end;
$$;

create or replace function upsert_crm_record(
  p_org_id uuid, p_entity_id uuid, p_data jsonb, p_record_id uuid default null,
  p_stage crm_record_stage default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_record_id uuid := p_record_id;
  v_creator uuid;
  v_prior_stage crm_record_stage;
begin
  if v_user_id is null then raise exception 'AUTH_REQUIRED'; end if;
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(p_data) <> 'object' then raise exception 'INVALID_RECORD_DATA'; end if;
  if not exists (select 1 from crm_entities where id = p_entity_id and organization_id = p_org_id) then
    raise exception 'CRM_ENTITY_NOT_FOUND';
  end if;
  if p_record_id is null then
    insert into crm_records (organization_id, entity_id, created_by, updated_by, stage, data)
    values (p_org_id, p_entity_id, v_user_id, v_user_id, coalesce(p_stage, 'lead'), p_data)
    returning id into v_record_id;
    perform log_audit_event(p_org_id, 'user', 'crm.record.created', 'crm_record', v_record_id::text, '{}'::jsonb);
    insert into crm_activities (
      organization_id, record_id, sequence_number, actor_id, activity_type, metadata
    ) values (p_org_id, v_record_id, 1, v_user_id, 'created', '{}'::jsonb);
  else
    select created_by, stage into v_creator, v_prior_stage from crm_records
    where id = p_record_id and organization_id = p_org_id and entity_id = p_entity_id for update;
    if not found then raise exception 'CRM_RECORD_NOT_FOUND'; end if;
    if v_creator <> v_user_id and not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
    update crm_records set data = p_data, stage = coalesce(p_stage, stage),
      updated_by = v_user_id, updated_at = now()
    where id = p_record_id and organization_id = p_org_id;
    if p_stage is not null and p_stage <> v_prior_stage then
      insert into crm_activities (
        organization_id, record_id, sequence_number, actor_id, activity_type, from_stage, to_stage
      ) values (
        p_org_id, p_record_id,
        (select coalesce(max(sequence_number), 0) + 1 from crm_activities where record_id = p_record_id),
        v_user_id, 'stage_changed', v_prior_stage, p_stage
      );
    end if;
    perform log_audit_event(p_org_id, 'user', 'crm.record.updated', 'crm_record', v_record_id::text, '{}'::jsonb);
  end if;
  return v_record_id;
end;
$$;

create or replace function move_crm_record_stage(
  p_org_id uuid, p_record_id uuid, p_stage crm_record_stage, p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_creator uuid;
  v_from_stage crm_record_stage;
  v_activity_id uuid;
begin
  if v_user_id is null then raise exception 'AUTH_REQUIRED'; end if;
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  select created_by, stage into v_creator, v_from_stage from crm_records
  where id = p_record_id and organization_id = p_org_id for update;
  if not found then raise exception 'CRM_RECORD_NOT_FOUND'; end if;
  if v_creator <> v_user_id and not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if p_stage = v_from_stage then raise exception 'STAGE_UNCHANGED'; end if;
  update crm_records set stage = p_stage, updated_by = v_user_id, updated_at = now()
  where id = p_record_id and organization_id = p_org_id;
  insert into crm_activities (
    organization_id, record_id, sequence_number, actor_id, activity_type, body, from_stage, to_stage
  ) values (
    p_org_id, p_record_id,
    (select coalesce(max(sequence_number), 0) + 1 from crm_activities where record_id = p_record_id),
    v_user_id, 'stage_changed', p_note, v_from_stage, p_stage
  )
  returning id into v_activity_id;
  perform log_audit_event(p_org_id, 'user', 'crm.record.stage_changed', 'crm_record', p_record_id::text,
    jsonb_build_object('from_stage', v_from_stage::text, 'to_stage', p_stage::text));
  return v_activity_id;
end;
$$;

create or replace function append_crm_activity(
  p_org_id uuid, p_record_id uuid, p_body text, p_metadata jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_creator uuid;
  v_activity_id uuid;
begin
  if v_user_id is null and auth.role() <> 'service_role' then raise exception 'AUTH_REQUIRED'; end if;
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  select created_by into v_creator from crm_records
  where id = p_record_id and organization_id = p_org_id for update;
  if not found then raise exception 'CRM_RECORD_NOT_FOUND'; end if;
  if v_creator <> v_user_id and not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(coalesce(p_metadata, '{}'::jsonb)) <> 'object' then raise exception 'INVALID_METADATA'; end if;
  insert into crm_activities (
    organization_id, record_id, sequence_number, actor_id, activity_type, body, metadata
  ) values (
    p_org_id, p_record_id,
    (select coalesce(max(sequence_number), 0) + 1 from crm_activities where record_id = p_record_id),
    coalesce(v_user_id, (select created_by from organizations where id = p_org_id)),
    'note', p_body, coalesce(p_metadata, '{}'::jsonb)
  )
  returning id into v_activity_id;
  perform log_audit_event(p_org_id,
    case when v_user_id is null then 'system'::audit_actor_type else 'user'::audit_actor_type end,
    'crm.activity.appended', 'crm_activity',
    v_activity_id::text, jsonb_build_object('record_id', p_record_id));
  return v_activity_id;
end;
$$;

revoke execute on function create_onboarding_session(uuid, jsonb),
  append_onboarding_message(uuid, uuid, onboarding_message_role, text),
  save_system_blueprint(uuid, jsonb),
  patch_system_blueprint(uuid, uuid, jsonb),
  create_sandbox_run(uuid, uuid, jsonb),
  record_sandbox_step(uuid, uuid, int, text, jsonb, jsonb),
  save_stress_test_result(uuid, uuid, boolean, jsonb),
  finalize_sandbox_run(uuid, uuid, sandbox_run_status, jsonb),
  sync_crm_entities_from_blueprint(uuid, uuid),
  upsert_crm_record(uuid, uuid, jsonb, uuid, crm_record_stage),
  move_crm_record_stage(uuid, uuid, crm_record_stage, text),
  append_crm_activity(uuid, uuid, text, jsonb)
from public, anon;
grant execute on function create_onboarding_session(uuid, jsonb),
  append_onboarding_message(uuid, uuid, onboarding_message_role, text),
  save_system_blueprint(uuid, jsonb),
  patch_system_blueprint(uuid, uuid, jsonb),
  create_sandbox_run(uuid, uuid, jsonb),
  record_sandbox_step(uuid, uuid, int, text, jsonb, jsonb),
  save_stress_test_result(uuid, uuid, boolean, jsonb),
  finalize_sandbox_run(uuid, uuid, sandbox_run_status, jsonb),
  sync_crm_entities_from_blueprint(uuid, uuid),
  upsert_crm_record(uuid, uuid, jsonb, uuid, crm_record_stage),
  move_crm_record_stage(uuid, uuid, crm_record_stage, text),
  append_crm_activity(uuid, uuid, text, jsonb)
to authenticated;
