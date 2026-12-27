alter table knowledge_sources enable row level security;
alter table knowledge_sources force row level security;
alter table memory_entries enable row level security;
alter table memory_entries force row level security;
alter table knowledge_gaps enable row level security;
alter table knowledge_gaps force row level security;
alter table blueprint_versions enable row level security;
alter table blueprint_versions force row level security;
alter table crm_relations enable row level security;
alter table crm_relations force row level security;
alter table duplicate_merge_logs enable row level security;
alter table duplicate_merge_logs force row level security;
alter table team_routing_rules enable row level security;
alter table team_routing_rules force row level security;
alter table conversation_internal_notes enable row level security;
alter table conversation_internal_notes force row level security;
alter table sla_policies enable row level security;
alter table sla_policies force row level security;
alter table sla_timers enable row level security;
alter table sla_timers force row level security;
alter table roi_metrics_daily enable row level security;
alter table roi_metrics_daily force row level security;
alter table executive_brief_configs enable row level security;
alter table executive_brief_configs force row level security;
alter table executive_brief_logs enable row level security;
alter table executive_brief_logs force row level security;
alter table crm_records enable row level security;
alter table crm_records force row level security;
alter table crm_activities enable row level security;
alter table crm_activities force row level security;
alter table conversations enable row level security;
alter table conversations force row level security;
alter table crm_relations enable row level security;
alter table crm_relations force row level security;
alter table duplicate_merge_logs enable row level security;
alter table duplicate_merge_logs force row level security;
alter table blueprint_versions enable row level security;
alter table blueprint_versions force row level security;
alter table executive_brief_logs enable row level security;
alter table executive_brief_logs force row level security;

create or replace function merge_crm_records(
  p_org_id uuid, p_primary_id uuid, p_merged_id uuid, p_match_reason text
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_primary crm_records%rowtype; v_merged crm_records%rowtype; v_log uuid; v_offset int; v_data jsonb;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  select * into v_primary from crm_records
    where id = p_primary_id and organization_id = p_org_id for update;
  select * into v_merged from crm_records
    where id = p_merged_id and organization_id = p_org_id for update;
  if v_primary.id is null or v_merged.id is null or p_primary_id = p_merged_id then
    raise exception 'CRM_RECORD_NOT_FOUND';
  end if;
  if v_primary.entity_id <> v_merged.entity_id then raise exception 'CRM_ENTITY_MISMATCH'; end if;
  insert into duplicate_merge_logs (
    organization_id, primary_record_id, merged_record_id, merged_snapshot, match_reason, merged_by
  )
  values (
    p_org_id, p_primary_id, p_merged_id,
    jsonb_build_object(
      'id', v_merged.id, 'entity_id', v_merged.entity_id, 'stage', v_merged.stage,
      'data', v_merged.data, 'created_at', v_merged.created_at, 'updated_at', v_merged.updated_at
    ),
    left(coalesce(p_match_reason, ''), 500), auth.uid()
  ) returning id into v_log;

  select coalesce(jsonb_object_agg(key,
    case
      when v_primary.data -> key is null
        or v_primary.data -> key = 'null'::jsonb
        or v_primary.data ->> key = ''
      then coalesce(v_merged.data -> key, 'null'::jsonb)
      else v_primary.data -> key
    end
  ), '{}'::jsonb)
  into v_data
  from jsonb_object_keys(v_primary.data || v_merged.data) as merged_keys(key);
  update crm_records set data = v_data, updated_at = now()
    where id = p_primary_id and organization_id = p_org_id;

  select coalesce(max(sequence_number), 0) into v_offset
    from crm_activities where record_id = p_primary_id;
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
  delete from crm_relations
    where organization_id = p_org_id and source_record_id = target_record_id;
  delete from crm_records where id = p_merged_id and organization_id = p_org_id;
  perform log_audit_event(p_org_id, 'user', 'crm.record.merged', 'crm_record', p_primary_id::text,
    jsonb_build_object('merged_record_id', p_merged_id, 'merge_log_id', v_log));
  return v_log;
end;
$$;

drop function if exists deploy_staging_blueprint(uuid, uuid);
create function deploy_staging_blueprint(
  p_org_id uuid,
  p_version_id uuid,
  p_readiness_score int,
  p_readiness_override boolean default false
)
returns void language plpgsql security definer set search_path = public
as $$
declare v_version blueprint_versions%rowtype; v_prod_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if p_readiness_score is null or p_readiness_score < 0 or p_readiness_score > 100 then
    raise exception 'INVALID_READINESS_SCORE';
  end if;
  if p_readiness_score < 80 and not coalesce(p_readiness_override, false) then
    raise exception 'READINESS_SCORE_BELOW_DEPLOY_THRESHOLD';
  end if;
  select * into v_version from blueprint_versions
    where id = p_version_id and organization_id = p_org_id and branch = 'staging' for update;
  if not found then raise exception 'STAGING_VERSION_NOT_FOUND'; end if;
  if jsonb_typeof(v_version.snapshot_json) <> 'object' then raise exception 'INVALID_BLUEPRINT_VERSION'; end if;
  update blueprint_versions set is_active = false where organization_id = p_org_id
    and blueprint_id = v_version.blueprint_id and branch = 'production';
  v_prod_id := create_blueprint_snapshot(p_org_id, v_version.blueprint_id, 'production',
    v_version.snapshot_json, v_version.diff_summary, p_version_id);
  perform log_audit_event(p_org_id, 'user', 'blueprint.staging.deployed', 'blueprint_version',
    v_prod_id::text, jsonb_build_object('staging_version_id', p_version_id,
      'blueprint_id', v_version.blueprint_id));
end;
$$;

revoke all on function deploy_staging_blueprint(uuid, uuid, int, boolean) from public, anon;
grant execute on function deploy_staging_blueprint(uuid, uuid, int, boolean) to authenticated;

create function assign_conversation_by_team_rule(
  p_org_id uuid,
  p_conversation_id uuid,
  p_specialty text default null,
  p_language text default null
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_rule team_routing_rules%rowtype;
  v_agent jsonb;
  v_user_id uuid;
  v_first_user_id uuid;
  v_next_user_id uuid;
  v_after_cursor boolean;
  v_has_match boolean := false;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if not exists (
    select 1 from conversations where id = p_conversation_id and organization_id = p_org_id
  ) then raise exception 'CONVERSATION_NOT_FOUND'; end if;
  select * into v_rule from team_routing_rules
    where organization_id = p_org_id and is_active for update;
  if not found then raise exception 'ACTIVE_ROUTING_RULE_NOT_FOUND'; end if;
  if jsonb_typeof(v_rule.agent_configs) <> 'array' then raise exception 'INVALID_AGENT_CONFIGS'; end if;

  v_after_cursor := v_rule.last_assigned_user_id is null;
  for v_agent in select value from jsonb_array_elements(v_rule.agent_configs)
  loop
    if coalesce(v_agent ->> 'is_active', 'true') = 'true'
      and (v_agent ->> 'user_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      v_user_id := (v_agent ->> 'user_id')::uuid;
      if exists (
        select 1 from organization_members
        where organization_id = p_org_id and user_id = v_user_id
      ) and (
        (v_rule.strategy = 'round_robin')
        or (v_rule.strategy = 'specialty' and p_specialty is not null and exists (
          select 1 from jsonb_array_elements_text(coalesce(v_agent -> 'specialties', '[]'::jsonb)) as value
          where value = p_specialty
        ))
        or (v_rule.strategy = 'language' and p_language is not null and exists (
          select 1 from jsonb_array_elements_text(coalesce(v_agent -> 'languages', '[]'::jsonb)) as value
          where value = p_language
        ))
      ) then
        v_has_match := true;
        if v_first_user_id is null then v_first_user_id := v_user_id; end if;
        if v_after_cursor and v_next_user_id is null then v_next_user_id := v_user_id; end if;
        if v_user_id = v_rule.last_assigned_user_id then v_after_cursor := true; end if;
      end if;
    end if;
  end loop;
  if not v_has_match then raise exception 'NO_MATCHING_ACTIVE_AGENT'; end if;
  v_user_id := coalesce(v_next_user_id, v_first_user_id);
  update conversations set assigned_user_id = v_user_id, updated_at = now()
    where id = p_conversation_id and organization_id = p_org_id;
  update team_routing_rules set last_assigned_user_id = v_user_id, updated_at = now()
    where organization_id = p_org_id;
  perform log_audit_event(p_org_id, 'user', 'conversation.assigned', 'conversation',
    p_conversation_id::text, jsonb_build_object('assignee_id', v_user_id, 'strategy', v_rule.strategy));
  return v_user_id;
end;
$$;

revoke all on function assign_conversation_by_team_rule(uuid, uuid, text, text) from public, anon;
grant execute on function assign_conversation_by_team_rule(uuid, uuid, text, text) to authenticated;

create or replace function record_executive_brief(
  p_org_id uuid, p_brief_date date, p_format text, p_summary text, p_audio_meta jsonb,
  p_delivery_status text
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'manager')
    and coalesce(auth.role(), '') <> 'service_role' then raise exception 'FORBIDDEN'; end if;
  insert into executive_brief_logs (organization_id, brief_date, format, summary_text, audio_meta, delivery_status)
  values (p_org_id, p_brief_date, p_format, p_summary, coalesce(p_audio_meta, '{}'::jsonb), p_delivery_status)
  returning id into v_id;
  perform log_audit_event(p_org_id,
    case when coalesce(auth.role(), '') = 'service_role' then 'system'::audit_actor_type
      else 'user'::audit_actor_type end,
    'executive_brief.recorded', 'executive_brief_log', v_id::text, '{}'::jsonb);
  return v_id;
end;
$$;

grant execute on function record_executive_brief(uuid, date, text, text, jsonb, text) to service_role;
