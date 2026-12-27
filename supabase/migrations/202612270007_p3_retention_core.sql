create table knowledge_sources (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  source_type text not null check (source_type in ('pdf','menu','catalog','price_sheet','website_url','instagram_url')),
  title text not null check (length(btrim(title)) between 1 and 240),
  source_url text,
  file_meta jsonb not null default '{}'::jsonb check (jsonb_typeof(file_meta) = 'object'),
  extracted_items jsonb not null default '[]'::jsonb check (jsonb_typeof(extracted_items) = 'array'),
  extracted_summary text,
  status text not null default 'pending' check (status in ('pending','processing','ready','failed')),
  created_by uuid not null,
  created_at timestamptz not null default now()
);

create table memory_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  entry_type text not null check (entry_type in ('winning_reply','owner_faq','policy_note')),
  question_pattern text not null check (length(btrim(question_pattern)) between 1 and 1000),
  approved_answer text not null check (length(btrim(approved_answer)) between 1 and 4000),
  source_conversation_id uuid references conversations(id) on delete set null,
  dialect text,
  confidence numeric(4,3) not null default 0.500 check (confidence between 0 and 1),
  usage_count int not null default 0 check (usage_count >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table knowledge_gaps (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  conversation_id uuid references conversations(id) on delete set null,
  customer_question text not null check (length(btrim(customer_question)) between 1 and 2000),
  occurrences int not null default 1 check (occurrences > 0),
  status text not null default 'open' check (status in ('open','answered','dismissed')),
  answered_by uuid,
  answer_text text,
  promoted_memory_id uuid references memory_entries(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table blueprint_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  blueprint_id uuid not null references system_blueprints(id) on delete cascade,
  branch text not null check (branch in ('production','staging')),
  version_number int not null check (version_number > 0),
  parent_version_id uuid references blueprint_versions(id) on delete restrict,
  snapshot_json jsonb not null check (jsonb_typeof(snapshot_json) = 'object'),
  diff_summary jsonb not null default '{}'::jsonb check (jsonb_typeof(diff_summary) = 'object'),
  created_by uuid not null,
  deployed_at timestamptz,
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  unique (organization_id, blueprint_id, branch, version_number)
);

create table crm_relations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  source_record_id uuid not null,
  target_record_id uuid not null,
  relation_key text not null check (length(btrim(relation_key)) between 1 and 80),
  created_at timestamptz not null default now(),
  unique (organization_id, source_record_id, target_record_id, relation_key),
  check (source_record_id <> target_record_id)
);

create table duplicate_merge_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  primary_record_id uuid not null,
  merged_record_id uuid not null,
  merged_snapshot jsonb not null check (jsonb_typeof(merged_snapshot) = 'object'),
  match_reason text not null check (length(btrim(match_reason)) between 1 and 500),
  merged_by uuid not null,
  created_at timestamptz not null default now(),
  check (primary_record_id <> merged_record_id)
);

create table team_routing_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  strategy text not null check (strategy in ('round_robin','specialty','language')),
  agent_configs jsonb not null default '[]'::jsonb check (jsonb_typeof(agent_configs) = 'array'),
  last_assigned_user_id uuid,
  is_active boolean not null default true,
  updated_at timestamptz not null default now(),
  unique (organization_id)
);

create table conversation_internal_notes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  author_user_id uuid not null,
  body text not null check (length(btrim(body)) between 1 and 4000),
  mentioned_user_ids uuid[] not null default '{}',
  created_at timestamptz not null default now()
);

create table sla_policies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  first_response_minutes int not null check (first_response_minutes > 0),
  resolution_minutes int not null check (resolution_minutes > 0),
  is_active boolean not null default true,
  updated_at timestamptz not null default now(),
  unique (organization_id, name)
);

create table sla_timers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  policy_id uuid not null references sla_policies(id) on delete restrict,
  first_response_due_at timestamptz not null,
  first_responded_at timestamptz,
  resolution_due_at timestamptz not null,
  resolved_at timestamptz,
  status text not null default 'on_track' check (status in ('on_track','at_risk','breached','met')),
  updated_at timestamptz not null default now(),
  unique (organization_id, conversation_id)
);

create table roi_metrics_daily (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  metric_date date not null,
  hours_saved numeric(10,2) not null default 0 check (hours_saved >= 0),
  carts_recovered int not null default 0 check (carts_recovered >= 0),
  appointments_booked int not null default 0 check (appointments_booked >= 0),
  deals_won int not null default 0 check (deals_won >= 0),
  estimated_revenue_usd numeric(12,2) not null default 0 check (estimated_revenue_usd >= 0),
  updated_at timestamptz not null default now(),
  unique (organization_id, metric_date)
);

create table executive_brief_configs (
  organization_id uuid primary key references organizations(id) on delete cascade,
  owner_phone text not null check (length(btrim(owner_phone)) between 3 and 40),
  schedule_time_utc text not null check (schedule_time_utc ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'),
  format text not null check (format in ('text','voice')),
  dialect text,
  is_active boolean not null default true,
  updated_at timestamptz not null default now()
);

create table executive_brief_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  brief_date date not null,
  format text not null check (format in ('text','voice')),
  summary_text text not null check (length(btrim(summary_text)) between 1 and 10000),
  audio_meta jsonb not null default '{}'::jsonb check (jsonb_typeof(audio_meta) = 'object'),
  delivery_status text not null check (length(btrim(delivery_status)) between 1 and 60),
  created_at timestamptz not null default now()
);

alter table conversations add column crm_record_id uuid references crm_records(id) on delete set null;
alter table conversations add column assigned_user_id uuid;

create index knowledge_sources_org_recent_idx on knowledge_sources (organization_id, created_at desc);
create index memory_entries_active_idx on memory_entries (organization_id, is_active, confidence desc);
create index knowledge_gaps_open_idx on knowledge_gaps (organization_id, status, updated_at desc);
create unique index knowledge_gaps_open_normalized_idx on knowledge_gaps (
  organization_id,
  (lower(regexp_replace(btrim(customer_question), '[[:space:][:punct:]]+', '', 'g')))
) where status = 'open';
create index blueprint_versions_branch_idx on blueprint_versions (organization_id, blueprint_id, branch, version_number desc);
create unique index blueprint_versions_one_active_idx on blueprint_versions
  (organization_id, blueprint_id, branch) where is_active;
create index internal_notes_conversation_idx on conversation_internal_notes (organization_id, conversation_id, created_at);

alter table knowledge_sources enable row level security;
alter table memory_entries enable row level security;
alter table knowledge_gaps enable row level security;
alter table blueprint_versions enable row level security;
alter table crm_relations enable row level security;
alter table duplicate_merge_logs enable row level security;
alter table team_routing_rules enable row level security;
alter table conversation_internal_notes enable row level security;
alter table sla_policies enable row level security;
alter table sla_timers enable row level security;
alter table roi_metrics_daily enable row level security;
alter table executive_brief_configs enable row level security;
alter table executive_brief_logs enable row level security;

alter table knowledge_sources force row level security;
alter table memory_entries force row level security;
alter table knowledge_gaps force row level security;
alter table blueprint_versions force row level security;
alter table crm_relations force row level security;
alter table duplicate_merge_logs force row level security;
alter table team_routing_rules force row level security;
alter table conversation_internal_notes force row level security;
alter table sla_policies force row level security;
alter table sla_timers force row level security;
alter table roi_metrics_daily force row level security;
alter table executive_brief_configs force row level security;
alter table executive_brief_logs force row level security;

create policy knowledge_sources_select_member on knowledge_sources for select using (is_org_member(organization_id));
create policy memory_entries_select_member on memory_entries for select using (is_org_member(organization_id));
create policy knowledge_gaps_select_member on knowledge_gaps for select using (is_org_member(organization_id));
create policy blueprint_versions_select_member on blueprint_versions for select using (is_org_member(organization_id));
create policy crm_relations_select_member on crm_relations for select using (is_org_member(organization_id));
create policy duplicate_merge_logs_select_member on duplicate_merge_logs for select using (is_org_member(organization_id));
create policy team_routing_rules_select_member on team_routing_rules for select using (is_org_member(organization_id));
create policy conversation_internal_notes_select_member on conversation_internal_notes for select using (is_org_member(organization_id));
create policy sla_policies_select_member on sla_policies for select using (is_org_member(organization_id));
create policy sla_timers_select_member on sla_timers for select using (is_org_member(organization_id));
create policy roi_metrics_daily_select_member on roi_metrics_daily for select using (is_org_member(organization_id));
create policy executive_brief_configs_select_member on executive_brief_configs for select using (is_org_member(organization_id));
create policy executive_brief_logs_select_member on executive_brief_logs for select using (is_org_member(organization_id));

revoke insert, update, delete, truncate, references, trigger on
  knowledge_sources, memory_entries, knowledge_gaps, blueprint_versions, crm_relations,
  duplicate_merge_logs, team_routing_rules, conversation_internal_notes, sla_policies,
  sla_timers, roi_metrics_daily, executive_brief_configs, executive_brief_logs
from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on conversations from anon, authenticated;

create or replace function register_knowledge_source(
  p_org_id uuid, p_source_type text, p_title text, p_source_url text default null,
  p_file_meta jsonb default '{}'::jsonb
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  insert into knowledge_sources (organization_id, source_type, title, source_url, file_meta, created_by)
  values (p_org_id, p_source_type, p_title, p_source_url, coalesce(p_file_meta, '{}'::jsonb), auth.uid())
  returning id into v_id;
  perform log_audit_event(p_org_id, 'user', 'knowledge.source.registered', 'knowledge_source', v_id::text,
    jsonb_build_object('source_type', p_source_type));
  return v_id;
end;
$$;

create or replace function complete_knowledge_source(
  p_org_id uuid, p_source_id uuid, p_status text, p_items jsonb default '[]'::jsonb,
  p_summary text default null
)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if p_status not in ('processing','ready','failed') or jsonb_typeof(coalesce(p_items, '[]'::jsonb)) <> 'array' then
    raise exception 'INVALID_SOURCE_RESULT';
  end if;
  update knowledge_sources set status = p_status, extracted_items = coalesce(p_items, '[]'::jsonb),
    extracted_summary = p_summary where id = p_source_id and organization_id = p_org_id;
  if not found then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  perform log_audit_event(p_org_id, 'user', 'knowledge.source.completed', 'knowledge_source', p_source_id::text,
    jsonb_build_object('status', p_status));
end;
$$;

create or replace function log_knowledge_gap(
  p_org_id uuid, p_question text, p_conversation_id uuid default null
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if p_conversation_id is not null and not exists (
    select 1 from conversations where id = p_conversation_id and organization_id = p_org_id
  ) then raise exception 'CONVERSATION_NOT_FOUND'; end if;
  insert into knowledge_gaps (organization_id, conversation_id, customer_question)
  values (p_org_id, p_conversation_id, btrim(p_question))
  on conflict (organization_id,
    (lower(regexp_replace(btrim(customer_question), '[[:space:][:punct:]]+', '', 'g'))))
  where status = 'open'
  do update set occurrences = knowledge_gaps.occurrences + 1, updated_at = now(),
    conversation_id = coalesce(excluded.conversation_id, knowledge_gaps.conversation_id)
  returning id into v_id;
  perform log_audit_event(p_org_id, 'user', 'knowledge.gap.logged', 'knowledge_gap', v_id::text, '{}'::jsonb);
  return v_id;
end;
$$;

create or replace function answer_knowledge_gap_and_promote_memory(
  p_org_id uuid, p_gap_id uuid, p_answer text, p_entry_type text default 'owner_faq',
  p_dialect text default null
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_memory_id uuid; v_question text;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  select customer_question into v_question from knowledge_gaps
    where id = p_gap_id and organization_id = p_org_id and status = 'open' for update;
  if not found then raise exception 'KNOWLEDGE_GAP_NOT_OPEN'; end if;
  insert into memory_entries (organization_id, entry_type, question_pattern, approved_answer, dialect, confidence)
  values (p_org_id, p_entry_type, v_question, btrim(p_answer), p_dialect, 1)
  returning id into v_memory_id;
  update knowledge_gaps set status = 'answered', answered_by = auth.uid(),
    answer_text = btrim(p_answer), promoted_memory_id = v_memory_id, updated_at = now()
  where id = p_gap_id and organization_id = p_org_id;
  perform log_audit_event(p_org_id, 'user', 'knowledge.gap.answered', 'knowledge_gap', p_gap_id::text,
    jsonb_build_object('promoted_memory_id', v_memory_id));
  return v_memory_id;
end;
$$;

create or replace function create_blueprint_snapshot(
  p_org_id uuid, p_blueprint_id uuid, p_branch text, p_snapshot jsonb,
  p_diff jsonb default '{}'::jsonb, p_parent_version_id uuid default null
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid; v_number int;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if p_branch not in ('production','staging') or jsonb_typeof(p_snapshot) <> 'object' then raise exception 'INVALID_BLUEPRINT_VERSION'; end if;
  if not exists (select 1 from system_blueprints where id = p_blueprint_id and organization_id = p_org_id) then
    raise exception 'BLUEPRINT_NOT_FOUND';
  end if;
  if p_parent_version_id is not null and not exists (
    select 1 from blueprint_versions where id = p_parent_version_id and organization_id = p_org_id and blueprint_id = p_blueprint_id
  ) then raise exception 'PARENT_VERSION_NOT_FOUND'; end if;
  select coalesce(max(version_number), 0) + 1 into v_number from blueprint_versions
    where organization_id = p_org_id and blueprint_id = p_blueprint_id and branch = p_branch;
  insert into blueprint_versions (organization_id, blueprint_id, branch, version_number,
    parent_version_id, snapshot_json, diff_summary, created_by, deployed_at, is_active)
  values (p_org_id, p_blueprint_id, p_branch, v_number, p_parent_version_id,
    p_snapshot, coalesce(p_diff, '{}'::jsonb), auth.uid(),
    case when p_branch = 'production' and not exists (
      select 1 from blueprint_versions where organization_id = p_org_id
        and blueprint_id = p_blueprint_id and branch = 'production' and is_active
    ) then now() else null end,
    p_branch = 'production' and not exists (
      select 1 from blueprint_versions where organization_id = p_org_id
        and blueprint_id = p_blueprint_id and branch = 'production' and is_active
    )
  ) returning id into v_id;
  perform log_audit_event(p_org_id, 'user', 'blueprint.version.created', 'blueprint_version', v_id::text,
    jsonb_build_object('branch', p_branch, 'version_number', v_number));
  return v_id;
end;
$$;

create or replace function create_staging_branch(p_org_id uuid, p_blueprint_id uuid)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_parent blueprint_versions%rowtype;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  select * into v_parent from blueprint_versions where organization_id = p_org_id
    and blueprint_id = p_blueprint_id and branch = 'production' and is_active for update;
  if not found then raise exception 'ACTIVE_PRODUCTION_VERSION_NOT_FOUND'; end if;
  return create_blueprint_snapshot(p_org_id, p_blueprint_id, 'staging',
    v_parent.snapshot_json, jsonb_build_object('branch_created_from', v_parent.id),
    v_parent.id);
end;
$$;

create or replace function deploy_staging_blueprint(p_org_id uuid, p_version_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare v_version blueprint_versions%rowtype; v_prod_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  select * into v_version from blueprint_versions where id = p_version_id
    and organization_id = p_org_id and branch = 'staging' for update;
  if not found then raise exception 'STAGING_VERSION_NOT_FOUND'; end if;
  update blueprint_versions set is_active = false where organization_id = p_org_id
    and blueprint_id = v_version.blueprint_id and branch = 'production';
  v_prod_id := create_blueprint_snapshot(p_org_id, v_version.blueprint_id, 'production',
    v_version.snapshot_json, v_version.diff_summary, p_version_id);
  perform log_audit_event(p_org_id, 'user', 'blueprint.staging.deployed', 'blueprint_version',
    v_prod_id::text, jsonb_build_object('staging_version_id', p_version_id,
      'blueprint_id', v_version.blueprint_id));
end;
$$;

create or replace function rollback_blueprint_version(p_org_id uuid, p_version_id uuid)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_version blueprint_versions%rowtype; v_rollback_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  select * into v_version from blueprint_versions where id = p_version_id
    and organization_id = p_org_id and branch = 'production' for update;
  if not found then raise exception 'BLUEPRINT_VERSION_NOT_FOUND'; end if;
  update blueprint_versions set is_active = false where organization_id = p_org_id
    and blueprint_id = v_version.blueprint_id and branch = 'production';
  v_rollback_id := create_blueprint_snapshot(p_org_id, v_version.blueprint_id, 'production',
    v_version.snapshot_json, jsonb_build_object('rollback_to', p_version_id), p_version_id);
  update blueprint_versions set is_active = true, deployed_at = now()
    where id = v_rollback_id and organization_id = p_org_id;
  perform log_audit_event(p_org_id, 'user', 'blueprint.version.rolled_back', 'blueprint_version',
    v_rollback_id::text, jsonb_build_object('rollback_to', p_version_id));
  return v_rollback_id;
end;
$$;

create or replace function link_crm_relation(
  p_org_id uuid, p_source_id uuid, p_target_id uuid, p_relation_key text
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from crm_records where id = p_source_id and organization_id = p_org_id)
    or not exists (select 1 from crm_records where id = p_target_id and organization_id = p_org_id) then
    raise exception 'CRM_RECORD_NOT_FOUND';
  end if;
  insert into crm_relations (organization_id, source_record_id, target_record_id, relation_key)
  values (p_org_id, p_source_id, p_target_id, p_relation_key)
  on conflict (organization_id, source_record_id, target_record_id, relation_key)
  do update set relation_key = excluded.relation_key returning id into v_id;
  perform log_audit_event(p_org_id, 'user', 'crm.relation.linked', 'crm_relation', v_id::text, '{}'::jsonb);
  return v_id;
end;
$$;

create or replace function link_conversation_to_crm_record(
  p_org_id uuid, p_conversation_id uuid, p_record_id uuid
)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from conversations where id = p_conversation_id and organization_id = p_org_id)
    or not exists (select 1 from crm_records where id = p_record_id and organization_id = p_org_id) then
    raise exception 'CRM_OR_CONVERSATION_NOT_FOUND';
  end if;
  update conversations set crm_record_id = p_record_id, updated_at = now()
    where id = p_conversation_id and organization_id = p_org_id;
  perform log_audit_event(p_org_id, 'user', 'conversation.crm_record.linked', 'conversation',
    p_conversation_id::text, jsonb_build_object('crm_record_id', p_record_id));
end;
$$;

create or replace function merge_crm_records(
  p_org_id uuid, p_primary_id uuid, p_merged_id uuid, p_match_reason text
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_primary crm_records%rowtype; v_merged crm_records%rowtype; v_log uuid; v_offset int;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  select * into v_primary from crm_records where id = p_primary_id and organization_id = p_org_id for update;
  select * into v_merged from crm_records where id = p_merged_id and organization_id = p_org_id for update;
  if v_primary.id is null or v_merged.id is null or p_primary_id = p_merged_id then raise exception 'CRM_RECORD_NOT_FOUND'; end if;
  if v_primary.entity_id <> v_merged.entity_id then raise exception 'CRM_ENTITY_MISMATCH'; end if;
  insert into duplicate_merge_logs (organization_id, primary_record_id, merged_record_id,
    merged_snapshot, match_reason, merged_by)
  values (p_org_id, p_primary_id, p_merged_id,
    jsonb_build_object('id', v_merged.id, 'entity_id', v_merged.entity_id, 'stage', v_merged.stage,
      'data', v_merged.data, 'created_at', v_merged.created_at, 'updated_at', v_merged.updated_at),
    p_match_reason, auth.uid()) returning id into v_log;

  select coalesce(max(sequence_number), 0) into v_offset from crm_activities where record_id = p_primary_id;
  update crm_activities set record_id = p_primary_id, sequence_number = sequence_number + v_offset
    where organization_id = p_org_id and record_id = p_merged_id;
  update conversations set crm_record_id = p_primary_id
    where organization_id = p_org_id and crm_record_id = p_merged_id;
  insert into crm_relations (organization_id, source_record_id, target_record_id, relation_key)
  select organization_id,
    case when source_record_id = p_merged_id then p_primary_id else source_record_id end,
    case when target_record_id = p_merged_id then p_primary_id else target_record_id end,
    relation_key
  from crm_relations
  where organization_id = p_org_id
    and (source_record_id = p_merged_id or target_record_id = p_merged_id)
    and case when source_record_id = p_merged_id then p_primary_id else source_record_id end
      <> case when target_record_id = p_merged_id then p_primary_id else target_record_id end
  on conflict (organization_id, source_record_id, target_record_id, relation_key) do nothing;
  delete from crm_relations where organization_id = p_org_id
    and (source_record_id = p_merged_id or target_record_id = p_merged_id);
  delete from crm_relations where source_record_id = target_record_id;
  delete from crm_records where id = p_merged_id and organization_id = p_org_id;
  perform log_audit_event(p_org_id, 'user', 'crm.record.merged', 'crm_record', p_primary_id::text,
    jsonb_build_object('merged_record_id', p_merged_id, 'merge_log_id', v_log));
  return v_log;
end;
$$;

create or replace function upsert_team_routing_rule(
  p_org_id uuid, p_strategy text, p_agent_configs jsonb, p_is_active boolean default true
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(p_agent_configs) <> 'array' then raise exception 'INVALID_AGENT_CONFIGS'; end if;
  insert into team_routing_rules (organization_id, strategy, agent_configs, is_active)
  values (p_org_id, p_strategy, p_agent_configs, p_is_active)
  on conflict (organization_id) do update set strategy = excluded.strategy,
    agent_configs = excluded.agent_configs, is_active = excluded.is_active, updated_at = now()
  returning id into v_id;
  perform log_audit_event(p_org_id, 'user', 'team.routing.updated', 'team_routing_rule', v_id::text, '{}'::jsonb);
  return v_id;
end;
$$;

create or replace function assign_conversation_to_user(
  p_org_id uuid, p_conversation_id uuid, p_user_id uuid
)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from organization_members where organization_id = p_org_id and user_id = p_user_id) then
    raise exception 'ASSIGNEE_NOT_IN_ORGANIZATION';
  end if;
  update conversations set assigned_user_id = p_user_id, updated_at = now()
    where id = p_conversation_id and organization_id = p_org_id;
  if not found then raise exception 'CONVERSATION_NOT_FOUND'; end if;
  update team_routing_rules set last_assigned_user_id = p_user_id, updated_at = now()
    where organization_id = p_org_id and is_active;
  perform log_audit_event(p_org_id, 'user', 'conversation.assigned', 'conversation',
    p_conversation_id::text, jsonb_build_object('assignee_id', p_user_id));
end;
$$;

create or replace function create_conversation_internal_note(
  p_org_id uuid, p_conversation_id uuid, p_body text, p_mentions uuid[] default '{}'
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid; v_mention uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from conversations where id = p_conversation_id and organization_id = p_org_id) then
    raise exception 'CONVERSATION_NOT_FOUND';
  end if;
  foreach v_mention in array coalesce(p_mentions, '{}') loop
    if not exists (select 1 from organization_members where organization_id = p_org_id and user_id = v_mention) then
      raise exception 'MENTION_NOT_IN_ORGANIZATION';
    end if;
  end loop;
  insert into conversation_internal_notes (organization_id, conversation_id, author_user_id, body, mentioned_user_ids)
  values (p_org_id, p_conversation_id, auth.uid(), btrim(p_body), coalesce(p_mentions, '{}'))
  returning id into v_id;
  perform log_audit_event(p_org_id, 'user', 'conversation.internal_note.created', 'conversation_internal_note',
    v_id::text, jsonb_build_object('conversation_id', p_conversation_id));
  return v_id;
end;
$$;

create or replace function upsert_sla_policy(
  p_org_id uuid, p_name text, p_first_response_minutes int, p_resolution_minutes int,
  p_is_active boolean default true
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  insert into sla_policies (organization_id, name, first_response_minutes, resolution_minutes, is_active)
  values (p_org_id, p_name, p_first_response_minutes, p_resolution_minutes, p_is_active)
  on conflict (organization_id, name) do update set first_response_minutes = excluded.first_response_minutes,
    resolution_minutes = excluded.resolution_minutes, is_active = excluded.is_active, updated_at = now()
  returning id into v_id;
  perform log_audit_event(p_org_id, 'user', 'sla.policy.upserted', 'sla_policy', v_id::text, '{}'::jsonb);
  return v_id;
end;
$$;

create or replace function upsert_sla_timer(
  p_org_id uuid, p_conversation_id uuid, p_policy_id uuid, p_first_response_due_at timestamptz,
  p_resolution_due_at timestamptz, p_status text default 'on_track',
  p_first_responded_at timestamptz default null, p_resolved_at timestamptz default null
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from conversations where id = p_conversation_id and organization_id = p_org_id)
    or not exists (select 1 from sla_policies where id = p_policy_id and organization_id = p_org_id) then
    raise exception 'SLA_REFERENCE_NOT_FOUND';
  end if;
  insert into sla_timers (organization_id, conversation_id, policy_id, first_response_due_at,
    first_responded_at, resolution_due_at, resolved_at, status)
  values (p_org_id, p_conversation_id, p_policy_id, p_first_response_due_at,
    p_first_responded_at, p_resolution_due_at, p_resolved_at, p_status)
  on conflict (organization_id, conversation_id) do update set policy_id = excluded.policy_id,
    first_response_due_at = excluded.first_response_due_at, resolution_due_at = excluded.resolution_due_at,
    first_responded_at = excluded.first_responded_at, resolved_at = excluded.resolved_at,
    status = excluded.status, updated_at = now() returning id into v_id;
  perform log_audit_event(p_org_id, 'user', 'sla.timer.upserted', 'sla_timer', v_id::text, '{}'::jsonb);
  return v_id;
end;
$$;

create or replace function accumulate_roi_metrics_daily(
  p_org_id uuid, p_metric_date date, p_hours_saved numeric default 0, p_carts_recovered int default 0,
  p_appointments_booked int default 0, p_deals_won int default 0, p_revenue_usd numeric default 0
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  insert into roi_metrics_daily (organization_id, metric_date, hours_saved, carts_recovered,
    appointments_booked, deals_won, estimated_revenue_usd)
  values (p_org_id, p_metric_date, p_hours_saved, p_carts_recovered, p_appointments_booked,
    p_deals_won, p_revenue_usd)
  on conflict (organization_id, metric_date) do update set
    hours_saved = roi_metrics_daily.hours_saved + excluded.hours_saved,
    carts_recovered = roi_metrics_daily.carts_recovered + excluded.carts_recovered,
    appointments_booked = roi_metrics_daily.appointments_booked + excluded.appointments_booked,
    deals_won = roi_metrics_daily.deals_won + excluded.deals_won,
    estimated_revenue_usd = roi_metrics_daily.estimated_revenue_usd + excluded.estimated_revenue_usd,
    updated_at = now() returning id into v_id;
  perform log_audit_event(p_org_id, 'user', 'roi.metrics.accumulated', 'roi_metrics_daily', v_id::text,
    jsonb_build_object('metric_date', p_metric_date));
  return v_id;
end;
$$;

create or replace function upsert_executive_brief_config(
  p_org_id uuid, p_owner_phone text, p_schedule_time_utc text, p_format text,
  p_dialect text default null, p_is_active boolean default true
)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  insert into executive_brief_configs (organization_id, owner_phone, schedule_time_utc, format, dialect, is_active)
  values (p_org_id, p_owner_phone, p_schedule_time_utc, p_format, p_dialect, p_is_active)
  on conflict (organization_id) do update set owner_phone = excluded.owner_phone,
    schedule_time_utc = excluded.schedule_time_utc, format = excluded.format, dialect = excluded.dialect,
    is_active = excluded.is_active, updated_at = now();
  perform log_audit_event(p_org_id, 'user', 'executive_brief.config.updated', 'executive_brief_config',
    p_org_id::text, '{}'::jsonb);
end;
$$;

create or replace function record_executive_brief(
  p_org_id uuid, p_brief_date date, p_format text, p_summary text, p_audio_meta jsonb,
  p_delivery_status text
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  insert into executive_brief_logs (organization_id, brief_date, format, summary_text, audio_meta, delivery_status)
  values (p_org_id, p_brief_date, p_format, p_summary, coalesce(p_audio_meta, '{}'::jsonb), p_delivery_status)
  returning id into v_id;
  perform log_audit_event(p_org_id, 'user', 'executive_brief.recorded', 'executive_brief_log', v_id::text, '{}'::jsonb);
  return v_id;
end;
$$;

revoke execute on function register_knowledge_source(uuid,text,text,text,jsonb),
  complete_knowledge_source(uuid,uuid,text,jsonb,text), log_knowledge_gap(uuid,text,uuid),
  answer_knowledge_gap_and_promote_memory(uuid,uuid,text,text,text),
  create_blueprint_snapshot(uuid,uuid,text,jsonb,jsonb,uuid), create_staging_branch(uuid,uuid),
  deploy_staging_blueprint(uuid,uuid), rollback_blueprint_version(uuid,uuid),
  link_crm_relation(uuid,uuid,uuid,text), link_conversation_to_crm_record(uuid,uuid,uuid),
  merge_crm_records(uuid,uuid,uuid,text),
  upsert_team_routing_rule(uuid,text,jsonb,boolean), assign_conversation_to_user(uuid,uuid,uuid),
  create_conversation_internal_note(uuid,uuid,text,uuid[]),
  upsert_sla_policy(uuid,text,int,int,boolean),
  upsert_sla_timer(uuid,uuid,uuid,timestamptz,timestamptz,text,timestamptz,timestamptz),
  accumulate_roi_metrics_daily(uuid,date,numeric,int,int,int,numeric),
  upsert_executive_brief_config(uuid,text,text,text,text,boolean),
  record_executive_brief(uuid,date,text,text,jsonb,text)
from public, anon;
grant execute on function register_knowledge_source(uuid,text,text,text,jsonb),
  complete_knowledge_source(uuid,uuid,text,jsonb,text), log_knowledge_gap(uuid,text,uuid),
  answer_knowledge_gap_and_promote_memory(uuid,uuid,text,text,text),
  create_blueprint_snapshot(uuid,uuid,text,jsonb,jsonb,uuid), create_staging_branch(uuid,uuid),
  deploy_staging_blueprint(uuid,uuid), rollback_blueprint_version(uuid,uuid),
  link_crm_relation(uuid,uuid,uuid,text), link_conversation_to_crm_record(uuid,uuid,uuid),
  merge_crm_records(uuid,uuid,uuid,text),
  upsert_team_routing_rule(uuid,text,jsonb,boolean), assign_conversation_to_user(uuid,uuid,uuid),
  create_conversation_internal_note(uuid,uuid,text,uuid[]),
  upsert_sla_policy(uuid,text,int,int,boolean),
  upsert_sla_timer(uuid,uuid,uuid,timestamptz,timestamptz,text,timestamptz,timestamptz),
  accumulate_roi_metrics_daily(uuid,date,numeric,int,int,int,numeric),
  upsert_executive_brief_config(uuid,text,text,text,text,boolean),
  record_executive_brief(uuid,date,text,text,jsonb,text)
to authenticated;
