-- P4-B backend: watchdog patches, broadcast lifecycle/delivery, deterministic A/B testing.
-- Tenant writes stay RPC-only; no client INSERT/UPDATE/DELETE policies are created here.

alter table integration_connections enable row level security;
alter table integration_connections force row level security;
alter table webhook_drift_incidents enable row level security;
alter table webhook_drift_incidents force row level security;
alter table broadcast_campaigns enable row level security;
alter table broadcast_campaigns force row level security;
alter table broadcast_recipients enable row level security;
alter table broadcast_recipients force row level security;
alter table ab_experiments enable row level security;
alter table ab_experiments force row level security;
alter table ab_assignments enable row level security;
alter table ab_assignments force row level security;

-- 1. Drift incident logging: background workers (service_role) have no auth.uid().
create or replace function log_webhook_drift_incident(
  p_org_id uuid, p_connection_id uuid, p_event_key text, p_incident_type text,
  p_status_code integer, p_diagnosis_ar text, p_original_payload_sample jsonb,
  p_proposed_patch jsonb, p_retry_count integer, p_status text
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'FORBIDDEN';
  end if;
  if p_event_key is null or length(btrim(p_event_key)) not between 1 and 240
    or p_incident_type is null or p_incident_type not in ('api_down', 'rate_limit', 'http_5xx', 'schema_drift', 'timeout')
    or p_diagnosis_ar is null or length(btrim(p_diagnosis_ar)) not between 1 and 4000
    or jsonb_typeof(p_original_payload_sample) is distinct from 'object'
    or jsonb_typeof(p_proposed_patch) is distinct from 'object'
    or p_retry_count is null or p_retry_count < 0
    or p_status is null or p_status not in ('open', 'retrying', 'auto_fixed', 'dismissed') then
    raise exception 'INVALID_DRIFT_INCIDENT';
  end if;
  if p_connection_id is not null and not exists (
    select 1 from integration_connections where id = p_connection_id and organization_id = p_org_id
  ) then raise exception 'INTEGRATION_CONNECTION_NOT_FOUND'; end if;
  insert into webhook_drift_incidents (
    organization_id, connection_id, event_key, incident_type, status_code,
    diagnosis_ar, original_payload_sample, proposed_patch, retry_count, status, reported_by
  ) values (
    p_org_id, p_connection_id, btrim(p_event_key), btrim(p_incident_type),
    p_status_code, btrim(p_diagnosis_ar), p_original_payload_sample, p_proposed_patch,
    p_retry_count, p_status, auth.uid()
  )
  on conflict (organization_id, event_key) do update set event_key = excluded.event_key
  returning id into v_id;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'webhook_drift.logged', 'webhook_drift_incident',
    v_id::text, jsonb_build_object('event_key', btrim(p_event_key), 'incident_type', p_incident_type));
  return v_id;
end;
$$;

-- 2. Connection schema snapshot recording.
create or replace function record_connection_schema_snapshot(
  p_org_id uuid, p_connection_id uuid, p_snapshot jsonb
)
returns void language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'FORBIDDEN';
  end if;
  if jsonb_typeof(p_snapshot) is distinct from 'object'
    or exists (select 1 from jsonb_each(p_snapshot) as s(key, value) where jsonb_typeof(s.value) <> 'string') then
    raise exception 'INVALID_SCHEMA_SNAPSHOT';
  end if;
  update integration_connections set last_schema_snapshot = p_snapshot, updated_at = now()
    where id = p_connection_id and organization_id = p_org_id
    returning id into v_id;
  if v_id is null then raise exception 'CONNECTION_NOT_FOUND'; end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'integration_connection.schema_snapshot_recorded',
    'integration_connection', p_connection_id::text,
    jsonb_build_object('field_count', (select count(*) from jsonb_object_keys(p_snapshot))));
end;
$$;

-- 3. Apply the TRUSTED stored patch of an incident (the caller never supplies a patch).
create or replace function apply_watchdog_incident_patch(p_org_id uuid, p_incident_id uuid)
returns text language plpgsql security definer set search_path = public
as $$
declare
  v_incident webhook_drift_incidents%rowtype;
  v_connection integration_connections%rowtype;
  v_patch jsonb;
  v_kind text;
  v_config jsonb;
  v_snapshot jsonb;
  v_field_map jsonb;
  v_remap jsonb;
  v_from text;
  v_to text;
  v_max_attempts numeric;
  v_next_delay numeric;
  v_strategy text;
begin
  if coalesce(auth.role(), '') = 'service_role' or not has_min_role(p_org_id, 'manager') then
    raise exception 'FORBIDDEN';
  end if;
  select * into v_incident from webhook_drift_incidents
    where id = p_incident_id and organization_id = p_org_id and status in ('open', 'retrying')
    for update;
  if not found then raise exception 'OPEN_DRIFT_INCIDENT_NOT_FOUND'; end if;
  if v_incident.connection_id is null then raise exception 'INCIDENT_CONNECTION_REQUIRED'; end if;
  select * into v_connection from integration_connections
    where id = v_incident.connection_id and organization_id = p_org_id for update;
  if not found then raise exception 'INTEGRATION_CONNECTION_NOT_FOUND'; end if;

  v_patch := v_incident.proposed_patch;
  v_kind := case when jsonb_typeof(v_patch -> 'kind') = 'string' then v_patch ->> 'kind' end;
  v_config := v_connection.config;
  v_snapshot := v_connection.last_schema_snapshot;

  if v_kind = 'field_remap' then
    if jsonb_typeof(v_patch -> 'remaps') is distinct from 'array'
      or jsonb_array_length(v_patch -> 'remaps') not between 1 and 200 then
      raise exception 'INVALID_WATCHDOG_PATCH';
    end if;
    v_field_map := case when jsonb_typeof(v_config -> 'field_map') = 'object'
      then v_config -> 'field_map' else '{}'::jsonb end;
    for v_remap in select value from jsonb_array_elements(v_patch -> 'remaps')
    loop
      if jsonb_typeof(v_remap) is distinct from 'object'
        or jsonb_typeof(v_remap -> 'from') is distinct from 'string'
        or jsonb_typeof(v_remap -> 'to') is distinct from 'string' then
        raise exception 'INVALID_WATCHDOG_PATCH';
      end if;
      v_from := btrim(v_remap ->> 'from');
      v_to := btrim(v_remap ->> 'to');
      if length(v_from) not between 1 and 240 or length(v_to) not between 1 and 240 then
        raise exception 'INVALID_WATCHDOG_PATCH';
      end if;
      v_field_map := v_field_map || jsonb_build_object(v_from, v_to);
      if v_from <> v_to and v_snapshot ? v_from then
        v_snapshot := (v_snapshot - v_from) || jsonb_build_object(v_to, v_snapshot -> v_from);
      end if;
    end loop;
    v_config := v_config || jsonb_build_object('field_map', v_field_map);
    update integration_connections set config = v_config, last_schema_snapshot = v_snapshot,
      updated_at = now()
    where id = v_connection.id and organization_id = p_org_id;
  elsif v_kind = 'retry_policy' then
    if jsonb_typeof(v_patch -> 'maxAttempts') is distinct from 'number'
      or jsonb_typeof(v_patch -> 'nextDelayMs') is distinct from 'number'
      or jsonb_typeof(v_patch -> 'strategy') is distinct from 'string' then
      raise exception 'INVALID_WATCHDOG_PATCH';
    end if;
    v_max_attempts := (v_patch ->> 'maxAttempts')::numeric;
    v_next_delay := (v_patch ->> 'nextDelayMs')::numeric;
    v_strategy := btrim(v_patch ->> 'strategy');
    if v_max_attempts <> trunc(v_max_attempts) or v_max_attempts not between 1 and 10
      or v_next_delay <> trunc(v_next_delay) or v_next_delay not between 0 and 3600000
      or length(v_strategy) not between 1 and 40 then
      raise exception 'INVALID_WATCHDOG_PATCH';
    end if;
    v_config := v_config || jsonb_build_object('retry_policy', jsonb_build_object(
      'maxAttempts', v_max_attempts::integer,
      'nextDelayMs', v_next_delay::integer,
      'strategy', v_strategy));
    update integration_connections set config = v_config, updated_at = now()
    where id = v_connection.id and organization_id = p_org_id;
  elsif v_kind = 'pause_node' then
    update integration_connections set status = 'paused', updated_at = now()
    where id = v_connection.id and organization_id = p_org_id;
  else
    raise exception 'INVALID_WATCHDOG_PATCH';
  end if;

  update webhook_drift_incidents set status = 'auto_fixed', resolved_at = now(),
    retry_count = retry_count + 1
  where id = p_incident_id and organization_id = p_org_id;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'watchdog.patch_applied',
    'webhook_drift_incident', p_incident_id::text,
    jsonb_build_object('kind', v_kind, 'connection_id', v_incident.connection_id));
  return v_kind;
end;
$$;

-- 4. Recipient staging with optional per-recipient status.
create or replace function stage_broadcast_recipients(
  p_org_id uuid, p_campaign_id uuid, p_recipients jsonb
)
returns integer language plpgsql security definer set search_path = public
as $$
declare
  v_item jsonb; v_record_id uuid; v_phone text; v_rendered_body text; v_status text;
  v_campaign_scheduled_for timestamptz; v_item_scheduled_for timestamptz; v_count integer := 0;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(p_recipients) is distinct from 'array' or jsonb_array_length(p_recipients) > 10000 then
    raise exception 'INVALID_RECIPIENTS';
  end if;
  select scheduled_for into v_campaign_scheduled_for from broadcast_campaigns
    where id = p_campaign_id and organization_id = p_org_id for update;
  if not found then raise exception 'BROADCAST_CAMPAIGN_NOT_FOUND'; end if;
  for v_item in select value from jsonb_array_elements(p_recipients)
  loop
    if jsonb_typeof(v_item) <> 'object'
      or coalesce(v_item ->> 'record_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or length(btrim(coalesce(v_item ->> 'phone', ''))) not between 1 and 320
      or length(btrim(coalesce(v_item ->> 'rendered_body', ''))) not between 1 and 10000
      or jsonb_typeof(v_item -> 'status') not in ('string', 'null') then
      raise exception 'INVALID_RECIPIENT';
    end if;
    v_status := coalesce(v_item ->> 'status', 'pending');
    if v_status not in ('pending', 'skipped_opt_out', 'deferred_quiet_hours') then
      raise exception 'INVALID_RECIPIENT';
    end if;
    v_record_id := (v_item ->> 'record_id')::uuid;
    v_phone := btrim(v_item ->> 'phone');
    v_rendered_body := btrim(v_item ->> 'rendered_body');
    begin
      v_item_scheduled_for := coalesce((v_item ->> 'scheduled_for')::timestamptz, v_campaign_scheduled_for);
    exception when others then
      raise exception 'INVALID_RECIPIENT';
    end;
    if not exists (select 1 from crm_records where id = v_record_id and organization_id = p_org_id) then
      raise exception 'CRM_RECORD_NOT_FOUND';
    end if;
    insert into broadcast_recipients (
      organization_id, campaign_id, record_id, phone, rendered_body,
      scheduled_for, error, sent_at, status
    ) values (
      p_org_id, p_campaign_id, v_record_id, v_phone, v_rendered_body,
      v_item_scheduled_for, null, null, v_status
    )
    on conflict (campaign_id, record_id) do nothing;
    if found then v_count := v_count + 1; end if;
  end loop;
  update broadcast_campaigns set stats = stats || jsonb_build_object('staged_recipients',
      (select count(*) from broadcast_recipients
        where organization_id = p_org_id and campaign_id = p_campaign_id)), updated_at = now()
    where id = p_campaign_id and organization_id = p_org_id;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'broadcast_recipients.staged',
    'broadcast_campaign', p_campaign_id::text, jsonb_build_object('inserted_count', v_count));
  return v_count;
end;
$$;

-- 5. Campaign lifecycle.
create or replace function set_broadcast_campaign_status(
  p_org_id uuid, p_campaign_id uuid, p_status text, p_stats jsonb default null
)
returns void language plpgsql security definer set search_path = public
as $$
declare v_current text;
begin
  if not has_min_role(p_org_id, 'manager') and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'FORBIDDEN';
  end if;
  if p_status is null or p_status not in ('draft', 'scheduled', 'running', 'paused', 'completed') then
    raise exception 'INVALID_CAMPAIGN_STATUS';
  end if;
  if p_stats is not null and jsonb_typeof(p_stats) <> 'object' then
    raise exception 'INVALID_CAMPAIGN_STATS';
  end if;
  select status into v_current from broadcast_campaigns
    where id = p_campaign_id and organization_id = p_org_id for update;
  if not found then raise exception 'BROADCAST_CAMPAIGN_NOT_FOUND'; end if;
  if v_current = p_status then return; end if;
  if (v_current, p_status) not in (
    ('draft', 'scheduled'), ('scheduled', 'running'), ('running', 'paused'),
    ('paused', 'running'), ('running', 'completed'), ('scheduled', 'completed')
  ) then
    raise exception 'INVALID_CAMPAIGN_TRANSITION';
  end if;
  update broadcast_campaigns set status = p_status,
    stats = stats || coalesce(p_stats, '{}'::jsonb), updated_at = now()
  where id = p_campaign_id and organization_id = p_org_id;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'broadcast_campaign.status_changed',
    'broadcast_campaign', p_campaign_id::text, jsonb_build_object('from', v_current, 'to', p_status));
end;
$$;

-- 6. Delivery recording; terminal recipient states are protected.
create or replace function record_broadcast_delivery(
  p_org_id uuid, p_recipient_id uuid, p_status text, p_error text default null,
  p_scheduled_for timestamptz default null
)
returns void language plpgsql security definer set search_path = public
as $$
declare
  v_campaign_id uuid; v_recipient broadcast_recipients%rowtype; v_completed boolean := false;
begin
  if not has_min_role(p_org_id, 'manager') and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'FORBIDDEN';
  end if;
  if p_status is null
    or p_status not in ('sent', 'failed', 'pending', 'deferred_quiet_hours', 'skipped_opt_out') then
    raise exception 'INVALID_DELIVERY_STATUS';
  end if;
  select campaign_id into v_campaign_id from broadcast_recipients
    where id = p_recipient_id and organization_id = p_org_id;
  if not found then raise exception 'BROADCAST_RECIPIENT_NOT_FOUND'; end if;
  -- Campaign first, then recipient: the same lock order as staging, and it serializes completion checks.
  perform 1 from broadcast_campaigns where id = v_campaign_id and organization_id = p_org_id for update;
  select * into v_recipient from broadcast_recipients
    where id = p_recipient_id and organization_id = p_org_id for update;
  if not found then raise exception 'BROADCAST_RECIPIENT_NOT_FOUND'; end if;
  if v_recipient.status in ('sent', 'failed', 'skipped_opt_out') then
    if v_recipient.status = 'sent' and p_status = 'sent' then return; end if;
    raise exception 'RECIPIENT_ALREADY_FINAL';
  end if;

  update broadcast_recipients set
    status = p_status,
    sent_at = case when p_status = 'sent' then now() else sent_at end,
    error = case when p_status = 'sent' then null
      when p_status = 'failed' then left(p_error, 500) else error end,
    scheduled_for = case when p_status in ('pending', 'deferred_quiet_hours')
      then coalesce(p_scheduled_for, scheduled_for) else scheduled_for end
  where id = p_recipient_id and organization_id = p_org_id;

  if not exists (
    select 1 from broadcast_recipients
    where organization_id = p_org_id and campaign_id = v_campaign_id
      and status in ('pending', 'deferred_quiet_hours')
  ) then
    update broadcast_campaigns set status = 'completed', updated_at = now(),
      stats = stats || (
        select jsonb_build_object(
          'sent', count(*) filter (where status = 'sent'),
          'failed', count(*) filter (where status = 'failed'),
          'skipped_opt_out', count(*) filter (where status = 'skipped_opt_out'))
        from broadcast_recipients
        where organization_id = p_org_id and campaign_id = v_campaign_id)
    where id = v_campaign_id and organization_id = p_org_id and status = 'running';
    v_completed := found;
  end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'broadcast_recipient.delivery_recorded',
    'broadcast_recipient', p_recipient_id::text,
    jsonb_build_object('campaign_id', v_campaign_id, 'status', p_status, 'campaign_completed', v_completed));
end;
$$;

-- 7. Deterministic, sticky A/B assignment (same bucket formula as the TypeScript library).
create or replace function assign_ab_experiment_variant(
  p_org_id uuid, p_experiment_id uuid, p_conversation_id uuid
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_experiment ab_experiments%rowtype; v_assignment_id uuid;
  v_variant text; v_bucket numeric; v_promoted boolean;
begin
  if not has_min_role(p_org_id, 'agent') and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'FORBIDDEN';
  end if;
  select * into v_experiment from ab_experiments
    where id = p_experiment_id and organization_id = p_org_id
      and (status = 'running'
        or (status = 'concluded' and winner is not null and auto_promote))
    for share;
  if not found then raise exception 'RUNNING_AB_EXPERIMENT_NOT_FOUND'; end if;
  if not exists (select 1 from conversations where id = p_conversation_id and organization_id = p_org_id) then
    raise exception 'CONVERSATION_NOT_FOUND';
  end if;
  select id into v_assignment_id from ab_assignments
    where experiment_id = p_experiment_id and conversation_id = p_conversation_id;
  if v_assignment_id is not null then return v_assignment_id; end if;
  v_promoted := v_experiment.winner is not null and v_experiment.auto_promote;
  if v_promoted then
    v_variant := v_experiment.winner;
  else
    v_bucket := (
      (('x' || substr(md5(p_experiment_id::text || ':' || p_conversation_id::text), 1, 8))::bit(32)::bigint)
      % 10000
    ) / 100.0;
    v_variant := case when v_bucket < v_experiment.traffic_split_pct then 'a' else 'b' end;
  end if;
  insert into ab_assignments (organization_id, experiment_id, conversation_id, variant)
    values (p_org_id, p_experiment_id, p_conversation_id, v_variant)
    on conflict (experiment_id, conversation_id) do nothing
    returning id into v_assignment_id;
  if v_assignment_id is null then
    select id into v_assignment_id from ab_assignments
      where experiment_id = p_experiment_id and conversation_id = p_conversation_id;
    return v_assignment_id;
  end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'ab_experiment.variant_assigned',
    'ab_assignment', v_assignment_id::text,
    jsonb_build_object('experiment_id', p_experiment_id, 'variant', v_variant, 'promoted', v_promoted));
  return v_assignment_id;
end;
$$;

-- 8. Conclude with a minimum-sample guard per variant.
create or replace function conclude_ab_experiment(
  p_org_id uuid, p_experiment_id uuid, p_winner text
)
returns void language plpgsql security definer set search_path = public
as $$
declare v_experiment ab_experiments%rowtype; v_a_count integer; v_b_count integer;
begin
  if not has_min_role(p_org_id, 'manager') and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'FORBIDDEN';
  end if;
  if p_winner is null or p_winner not in ('a', 'b') then raise exception 'INVALID_AB_WINNER'; end if;
  select * into v_experiment from ab_experiments
    where id = p_experiment_id and organization_id = p_org_id for update;
  if not found then raise exception 'AB_EXPERIMENT_NOT_FOUND'; end if;
  if v_experiment.status <> 'running' then raise exception 'EXPERIMENT_NOT_RUNNING'; end if;
  select count(*) filter (where variant = 'a'), count(*) filter (where variant = 'b')
    into v_a_count, v_b_count
    from ab_assignments where organization_id = p_org_id and experiment_id = p_experiment_id;
  if v_a_count < v_experiment.min_sample_size or v_b_count < v_experiment.min_sample_size then
    raise exception 'EXPERIMENT_SAMPLE_TOO_SMALL';
  end if;
  update ab_experiments set winner = p_winner, status = 'concluded',
    concluded_at = now(), updated_at = now()
  where id = p_experiment_id and organization_id = p_org_id;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'ab_experiment.concluded',
    'ab_experiment', p_experiment_id::text,
    jsonb_build_object('winner', p_winner, 'variant_a_count', v_a_count, 'variant_b_count', v_b_count));
end;
$$;

-- 9. Outcome recording is also allowed for background workers.
create or replace function record_ab_experiment_outcome(
  p_org_id uuid, p_assignment_id uuid, p_replied boolean, p_converted boolean
)
returns void language plpgsql security definer set search_path = public
as $$
declare v_outcome jsonb;
begin
  if not has_min_role(p_org_id, 'agent') and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'FORBIDDEN';
  end if;
  if p_replied is null or p_converted is null then raise exception 'INVALID_AB_OUTCOME'; end if;
  v_outcome := jsonb_build_object('replied', p_replied, 'converted', p_converted);
  update ab_assignments set replied = p_replied, converted = p_converted,
    outcome = v_outcome, outcome_at = now()
  where organization_id = p_org_id and id = p_assignment_id and outcome is null;
  if not found then
    if exists (select 1 from ab_assignments where organization_id = p_org_id and id = p_assignment_id) then
      raise exception 'AB_OUTCOME_ALREADY_RECORDED';
    end if;
    raise exception 'AB_ASSIGNMENT_NOT_FOUND';
  end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'ab_experiment.outcome_recorded',
    'ab_assignment', p_assignment_id::text, v_outcome);
end;
$$;

create or replace function record_ab_experiment_outcome(
  p_org_id uuid, p_assignment_id uuid, p_outcome jsonb
)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not has_min_role(p_org_id, 'agent') and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'FORBIDDEN';
  end if;
  if jsonb_typeof(p_outcome) is distinct from 'object'
    or jsonb_typeof(p_outcome -> 'replied') is distinct from 'boolean'
    or jsonb_typeof(p_outcome -> 'converted') is distinct from 'boolean' then
    raise exception 'INVALID_AB_OUTCOME';
  end if;
  perform record_ab_experiment_outcome(
    p_org_id, p_assignment_id,
    (p_outcome ->> 'replied')::boolean, (p_outcome ->> 'converted')::boolean
  );
end;
$$;

revoke all on function log_webhook_drift_incident(uuid, uuid, text, text, integer, text, jsonb, jsonb, integer, text),
  record_connection_schema_snapshot(uuid, uuid, jsonb),
  apply_watchdog_incident_patch(uuid, uuid),
  stage_broadcast_recipients(uuid, uuid, jsonb),
  set_broadcast_campaign_status(uuid, uuid, text, jsonb),
  record_broadcast_delivery(uuid, uuid, text, text, timestamptz),
  assign_ab_experiment_variant(uuid, uuid, uuid),
  conclude_ab_experiment(uuid, uuid, text),
  record_ab_experiment_outcome(uuid, uuid, boolean, boolean),
  record_ab_experiment_outcome(uuid, uuid, jsonb)
from public, anon;

grant execute on function log_webhook_drift_incident(uuid, uuid, text, text, integer, text, jsonb, jsonb, integer, text),
  record_connection_schema_snapshot(uuid, uuid, jsonb),
  apply_watchdog_incident_patch(uuid, uuid),
  stage_broadcast_recipients(uuid, uuid, jsonb),
  set_broadcast_campaign_status(uuid, uuid, text, jsonb),
  record_broadcast_delivery(uuid, uuid, text, text, timestamptz),
  assign_ab_experiment_variant(uuid, uuid, uuid),
  conclude_ab_experiment(uuid, uuid, text),
  record_ab_experiment_outcome(uuid, uuid, boolean, boolean),
  record_ab_experiment_outcome(uuid, uuid, jsonb)
to authenticated;

grant execute on function log_webhook_drift_incident(uuid, uuid, text, text, integer, text, jsonb, jsonb, integer, text),
  record_connection_schema_snapshot(uuid, uuid, jsonb),
  set_broadcast_campaign_status(uuid, uuid, text, jsonb),
  record_broadcast_delivery(uuid, uuid, text, text, timestamptz),
  assign_ab_experiment_variant(uuid, uuid, uuid),
  conclude_ab_experiment(uuid, uuid, text),
  record_ab_experiment_outcome(uuid, uuid, boolean, boolean),
  record_ab_experiment_outcome(uuid, uuid, jsonb)
to service_role;
