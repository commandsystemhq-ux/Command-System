create table whatsapp_channels (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null,
  phone_number text not null,
  provider text not null default 'whatsapp',
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, phone_number)
);

create table conversations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  channel_id uuid not null references whatsapp_channels(id) on delete cascade,
  external_contact_id text not null,
  contact_name text,
  control_mode text not null default 'shadow'
    check (control_mode in ('shadow', 'autopilot', 'human_takeover')),
  human_takeover_until timestamptz,
  lead_score int not null default 0 check (lead_score between 0 and 100),
  lead_temperature text not null default 'cold'
    check (lead_temperature in ('hot', 'warm', 'cold')),
  lead_score_reasons jsonb not null default '[]'::jsonb
    check (jsonb_typeof(lead_score_reasons) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, channel_id, external_contact_id)
);

create table messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  direction text not null check (direction in ('inbound', 'outbound')),
  external_message_id text,
  content text not null,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);
create unique index messages_external_idempotency_idx
  on messages (organization_id, external_message_id) where external_message_id is not null;

create table automation_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null,
  trigger_type text not null,
  action_type text not null,
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  enabled boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table automation_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  rule_id uuid not null references automation_rules(id) on delete cascade,
  conversation_id uuid references conversations(id) on delete cascade,
  trigger_event_id text not null,
  status text not null default 'pending'
    check (status in ('pending', 'draft', 'approved', 'running', 'completed', 'failed', 'cancelled')),
  result jsonb not null default '{}'::jsonb check (jsonb_typeof(result) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, rule_id, trigger_event_id)
);

create table webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  provider text not null,
  endpoint_url text not null,
  secret_ref text,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, provider)
);

create table billing_subscriptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  provider text not null,
  external_subscription_id text not null,
  status text not null,
  plan_code text not null,
  period_end timestamptz,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  updated_at timestamptz not null default now(),
  unique (provider, external_subscription_id)
);

create table billing_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  provider text not null,
  external_event_id text not null,
  event_type text not null,
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now(),
  unique (provider, external_event_id)
);

create table manual_payment_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  amount_usd numeric(12,2) not null check (amount_usd > 0),
  reference text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  submitted_by uuid not null,
  reviewed_by uuid,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

create table token_topup_ledger (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  idempotency_key text not null,
  token_amount bigint not null check (token_amount > 0),
  budget_credit_usd numeric(12,2) not null default 0 check (budget_credit_usd >= 0),
  source text not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (organization_id, idempotency_key)
);

create index conversations_org_recent_idx on conversations (organization_id, updated_at desc);
create index messages_conversation_timeline_idx on messages (organization_id, conversation_id, created_at);
create index automation_runs_conversation_idx on automation_runs (organization_id, conversation_id, status);

create or replace function is_org_member(p_org_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.role() = 'service_role' or exists (
    select 1 from organization_members
    where organization_id = p_org_id and user_id = auth.uid()
  );
$$;

create or replace function get_org_role(p_org_id uuid)
returns org_role language sql stable security definer set search_path = public as $$
  select case when auth.role() = 'service_role' then 'owner'::org_role
    else (
      select role from organization_members
      where organization_id = p_org_id and user_id = auth.uid()
    )
  end;
$$;

create or replace function p2_audit_actor_type()
returns audit_actor_type language sql stable security definer set search_path = public as $$
  select case when auth.role() = 'service_role' then 'system'::audit_actor_type
    else 'user'::audit_actor_type end;
$$;

alter table whatsapp_channels enable row level security;
alter table conversations enable row level security;
alter table messages enable row level security;
alter table automation_rules enable row level security;
alter table automation_runs enable row level security;
alter table webhook_endpoints enable row level security;
alter table billing_subscriptions enable row level security;
alter table billing_events enable row level security;
alter table manual_payment_requests enable row level security;
alter table token_topup_ledger enable row level security;

alter table whatsapp_channels force row level security;
alter table conversations force row level security;
alter table messages force row level security;
alter table automation_rules force row level security;
alter table automation_runs force row level security;
alter table webhook_endpoints force row level security;
alter table billing_subscriptions force row level security;
alter table billing_events force row level security;
alter table manual_payment_requests force row level security;
alter table token_topup_ledger force row level security;

create policy whatsapp_channels_select_member on whatsapp_channels for select using (is_org_member(organization_id));
create policy conversations_select_member on conversations for select using (is_org_member(organization_id));
create policy messages_select_member on messages for select using (is_org_member(organization_id));
create policy automation_rules_select_member on automation_rules for select using (is_org_member(organization_id));
create policy automation_runs_select_member on automation_runs for select using (is_org_member(organization_id));
create policy webhook_endpoints_select_member on webhook_endpoints for select using (is_org_member(organization_id));
create policy billing_subscriptions_select_member on billing_subscriptions for select using (is_org_member(organization_id));
create policy billing_events_select_member on billing_events for select using (is_org_member(organization_id));
create policy manual_payment_requests_select_member on manual_payment_requests for select using (is_org_member(organization_id));
create policy token_topup_ledger_select_member on token_topup_ledger for select using (is_org_member(organization_id));

revoke insert, update, delete, truncate, references, trigger on
  whatsapp_channels, conversations, messages, automation_rules, automation_runs,
  webhook_endpoints, billing_subscriptions, billing_events, manual_payment_requests,
  token_topup_ledger
from anon, authenticated;

create or replace function upsert_whatsapp_channel(
  p_org_id uuid, p_name text, p_phone_number text, p_config jsonb default '{}'::jsonb,
  p_enabled boolean default true
)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(coalesce(p_config, '{}'::jsonb)) <> 'object' then raise exception 'INVALID_CONFIG'; end if;
  insert into whatsapp_channels (organization_id, name, phone_number, config, enabled)
  values (p_org_id, p_name, p_phone_number, coalesce(p_config, '{}'::jsonb), p_enabled)
  on conflict (organization_id, phone_number) do update
    set name = excluded.name, config = excluded.config, enabled = excluded.enabled, updated_at = now()
  returning id into v_id;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'whatsapp.channel.upserted', 'whatsapp_channel', v_id::text, '{}'::jsonb);
  return v_id;
end;
$$;

create or replace function ingest_inbound_message(
  p_org_id uuid, p_channel_id uuid, p_external_contact_id text, p_content text,
  p_external_message_id text, p_contact_name text default null
)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_conversation_id uuid; v_message_id uuid;
begin
  if not is_org_member(p_org_id) then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from whatsapp_channels where id = p_channel_id and organization_id = p_org_id and enabled) then
    raise exception 'WHATSAPP_CHANNEL_NOT_FOUND';
  end if;
  insert into conversations (organization_id, channel_id, external_contact_id, contact_name)
  values (p_org_id, p_channel_id, p_external_contact_id, p_contact_name)
  on conflict (organization_id, channel_id, external_contact_id) do update
    set contact_name = coalesce(excluded.contact_name, conversations.contact_name), updated_at = now()
  returning id into v_conversation_id;

  insert into messages (organization_id, conversation_id, direction, external_message_id, content)
  values (p_org_id, v_conversation_id, 'inbound', p_external_message_id, p_content)
  on conflict (organization_id, external_message_id) where external_message_id is not null do nothing
  returning id into v_message_id;
  if v_message_id is null then
    select id into v_message_id from messages
    where organization_id = p_org_id and external_message_id = p_external_message_id;
    return v_message_id;
  end if;

  update conversations set updated_at = now() where id = v_conversation_id;
  update automation_runs ar set status = 'cancelled', updated_at = now()
  from automation_rules r
  where ar.rule_id = r.id and ar.organization_id = p_org_id
    and ar.conversation_id = v_conversation_id and ar.status = 'pending'
    and r.trigger_type = 'no_reply';
  perform log_audit_event(p_org_id, 'system', 'message.inbound.ingested', 'message',
    v_message_id::text, jsonb_build_object('conversation_id', v_conversation_id));
  return v_message_id;
end;
$$;

create or replace function approve_shadow_draft(p_org_id uuid, p_run_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  update automation_runs set status = 'approved', updated_at = now()
  where id = p_run_id and organization_id = p_org_id and status = 'draft';
  if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'automation.draft.approved', 'automation_run', p_run_id::text, '{}'::jsonb);
end;
$$;

create or replace function switch_conversation_control_mode(
  p_org_id uuid, p_conversation_id uuid, p_mode text, p_human_takeover_until timestamptz default null
)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if p_mode not in ('shadow', 'autopilot', 'human_takeover') then raise exception 'INVALID_CONTROL_MODE'; end if;
  update conversations set control_mode = p_mode,
    human_takeover_until = case when p_mode = 'human_takeover' then p_human_takeover_until else null end,
    updated_at = now()
  where id = p_conversation_id and organization_id = p_org_id;
  if not found then raise exception 'CONVERSATION_NOT_FOUND'; end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'conversation.control_mode.changed', 'conversation',
    p_conversation_id::text, jsonb_build_object('mode', p_mode));
end;
$$;

create or replace function update_conversation_lead_score(
  p_org_id uuid, p_conversation_id uuid, p_score int, p_temperature text, p_reasons jsonb
)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if p_score < 0 or p_score > 100 or p_temperature not in ('hot', 'warm', 'cold')
     or jsonb_typeof(p_reasons) <> 'array' then raise exception 'INVALID_LEAD_SCORE'; end if;
  update conversations set lead_score = p_score, lead_temperature = p_temperature,
    lead_score_reasons = p_reasons, updated_at = now()
  where id = p_conversation_id and organization_id = p_org_id;
  if not found then raise exception 'CONVERSATION_NOT_FOUND'; end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'conversation.lead_score.updated', 'conversation',
    p_conversation_id::text, jsonb_build_object('score', p_score, 'temperature', p_temperature));
end;
$$;

create or replace function upsert_automation_rule(
  p_org_id uuid, p_name text, p_trigger_type text, p_action_type text,
  p_config jsonb default '{}'::jsonb, p_rule_id uuid default null, p_enabled boolean default true
)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(coalesce(p_config, '{}'::jsonb)) <> 'object' then raise exception 'INVALID_CONFIG'; end if;
  if p_rule_id is null then
    insert into automation_rules (organization_id, name, trigger_type, action_type, config, enabled, created_by)
    values (p_org_id, p_name, p_trigger_type, p_action_type, coalesce(p_config, '{}'::jsonb), p_enabled,
      auth.uid())
    returning id into v_id;
  else
    update automation_rules set name = p_name, trigger_type = p_trigger_type, action_type = p_action_type,
      config = coalesce(p_config, '{}'::jsonb), enabled = p_enabled, updated_at = now()
    where id = p_rule_id and organization_id = p_org_id returning id into v_id;
    if v_id is null then raise exception 'AUTOMATION_RULE_NOT_FOUND'; end if;
  end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'automation.rule.upserted', 'automation_rule', v_id::text, '{}'::jsonb);
  return v_id;
end;
$$;

create or replace function create_automation_run(
  p_org_id uuid, p_rule_id uuid, p_trigger_event_id text, p_conversation_id uuid default null,
  p_status text default 'pending', p_result jsonb default '{}'::jsonb
)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from automation_rules where id = p_rule_id and organization_id = p_org_id) then
    raise exception 'AUTOMATION_RULE_NOT_FOUND';
  end if;
  insert into automation_runs (organization_id, rule_id, conversation_id, trigger_event_id, status, result)
  values (p_org_id, p_rule_id, p_conversation_id, p_trigger_event_id, p_status, coalesce(p_result, '{}'::jsonb))
  on conflict (organization_id, rule_id, trigger_event_id) do update set id = automation_runs.id
  returning id into v_id;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'automation.run.created', 'automation_run', v_id::text, '{}'::jsonb);
  return v_id;
end;
$$;

create or replace function transition_automation_run(
  p_org_id uuid, p_run_id uuid, p_status text, p_result jsonb default '{}'::jsonb
)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if p_status not in ('pending', 'draft', 'approved', 'running', 'completed', 'failed', 'cancelled') then
    raise exception 'INVALID_RUN_STATUS';
  end if;
  update automation_runs set status = p_status, result = coalesce(p_result, '{}'::jsonb), updated_at = now()
  where id = p_run_id and organization_id = p_org_id;
  if not found then raise exception 'AUTOMATION_RUN_NOT_FOUND'; end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'automation.run.transitioned', 'automation_run',
    p_run_id::text, jsonb_build_object('status', p_status));
end;
$$;

create or replace function upsert_webhook_endpoint(
  p_org_id uuid, p_provider text, p_endpoint_url text, p_secret_ref text default null, p_enabled boolean default true
)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  insert into webhook_endpoints (organization_id, provider, endpoint_url, secret_ref, enabled)
  values (p_org_id, p_provider, p_endpoint_url, p_secret_ref, p_enabled)
  on conflict (organization_id, provider) do update set endpoint_url = excluded.endpoint_url,
    secret_ref = excluded.secret_ref, enabled = excluded.enabled, updated_at = now()
  returning id into v_id;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'webhook.endpoint.upserted', 'webhook_endpoint', v_id::text, '{}'::jsonb);
  return v_id;
end;
$$;

create or replace function upsert_billing_subscription(
  p_org_id uuid, p_provider text, p_external_subscription_id text, p_status text,
  p_plan_code text, p_period_end timestamptz default null, p_metadata jsonb default '{}'::jsonb
)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'owner') then raise exception 'FORBIDDEN'; end if;
  insert into billing_subscriptions (organization_id, provider, external_subscription_id, status, plan_code, period_end, metadata)
  values (p_org_id, p_provider, p_external_subscription_id, p_status, p_plan_code, p_period_end, coalesce(p_metadata, '{}'::jsonb))
  on conflict (provider, external_subscription_id) do update set status = excluded.status,
    plan_code = excluded.plan_code, period_end = excluded.period_end, metadata = excluded.metadata, updated_at = now()
  where billing_subscriptions.organization_id = p_org_id
  returning id into v_id;
  if v_id is null then raise exception 'BILLING_SUBSCRIPTION_CONFLICT'; end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'billing.subscription.upserted', 'billing_subscription', v_id::text, '{}'::jsonb);
  return v_id;
end;
$$;

create or replace function record_billing_event(
  p_org_id uuid, p_provider text, p_external_event_id text, p_event_type text, p_payload jsonb default '{}'::jsonb
)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'owner') then raise exception 'FORBIDDEN'; end if;
  insert into billing_events (organization_id, provider, external_event_id, event_type, payload)
  values (p_org_id, p_provider, p_external_event_id, p_event_type, coalesce(p_payload, '{}'::jsonb))
  on conflict (provider, external_event_id) do nothing returning id into v_id;
  if v_id is null then
    select id into v_id from billing_events
    where provider = p_provider and external_event_id = p_external_event_id and organization_id = p_org_id;
    if v_id is null then raise exception 'BILLING_EVENT_CONFLICT'; end if;
    return v_id;
  end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'billing.event.recorded', 'billing_event', v_id::text, '{}'::jsonb);
  return v_id;
end;
$$;

create or replace function submit_manual_payment(p_org_id uuid, p_amount_usd numeric, p_reference text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  insert into manual_payment_requests (organization_id, amount_usd, reference, submitted_by)
  values (p_org_id, p_amount_usd, p_reference, auth.uid()) returning id into v_id;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'manual_payment.submitted', 'manual_payment_request', v_id::text, '{}'::jsonb);
  return v_id;
end;
$$;

create or replace function approve_manual_payment(p_org_id uuid, p_request_id uuid, p_approve boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if get_org_role(p_org_id) <> 'owner' then raise exception 'FORBIDDEN'; end if;
  update manual_payment_requests set status = case when p_approve then 'approved' else 'rejected' end,
    reviewed_by = auth.uid(), reviewed_at = now()
  where id = p_request_id and organization_id = p_org_id and status = 'pending';
  if not found then raise exception 'PAYMENT_REQUEST_NOT_FOUND'; end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'manual_payment.reviewed', 'manual_payment_request',
    p_request_id::text, jsonb_build_object('approved', p_approve));
end;
$$;

create or replace function apply_token_topup(
  p_org_id uuid, p_idempotency_key text, p_token_amount bigint, p_source text,
  p_budget_credit_usd numeric default 0
)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_limits organization_usage_limits%rowtype; v_applied boolean := false; v_new_limit bigint;
begin
  if get_org_role(p_org_id) <> 'owner' then raise exception 'FORBIDDEN'; end if;
  if p_budget_credit_usd < 0 then raise exception 'INVALID_BUDGET_CREDIT'; end if;
  select * into v_limits from organization_usage_limits where organization_id = p_org_id for update;
  if not found then raise exception 'LIMITS_NOT_FOUND'; end if;
  insert into token_topup_ledger (
    organization_id, idempotency_key, token_amount, budget_credit_usd, source, created_by
  ) values (
    p_org_id, p_idempotency_key, p_token_amount, p_budget_credit_usd, p_source, auth.uid()
  )
  on conflict (organization_id, idempotency_key) do nothing returning true into v_applied;
  if coalesce(v_applied, false) then
    update organization_usage_limits
    set monthly_token_limit = monthly_token_limit + p_token_amount,
        monthly_budget_usd = monthly_budget_usd + p_budget_credit_usd,
        updated_at = now()
    where organization_id = p_org_id returning monthly_token_limit into v_new_limit;
    perform log_audit_event(p_org_id, p2_audit_actor_type(), 'token_topup.applied', 'organization_usage_limits',
      p_org_id::text, jsonb_build_object(
        'token_amount', p_token_amount,
        'budget_credit_usd', p_budget_credit_usd,
        'source', p_source
      ));
    return v_new_limit;
  end if;
  select monthly_token_limit into v_new_limit from organization_usage_limits where organization_id = p_org_id;
  return v_new_limit;
end;
$$;

create or replace function approve_manual_payment_with_topup(
  p_org_id uuid, p_request_id uuid, p_idempotency_key text,
  p_token_amount bigint, p_budget_credit_usd numeric
)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_status text; v_limit bigint;
begin
  if get_org_role(p_org_id) <> 'owner' then raise exception 'FORBIDDEN'; end if;
  if p_idempotency_key <> 'manual-payment:' || p_request_id::text then
    raise exception 'INVALID_PAYMENT_IDEMPOTENCY_KEY';
  end if;
  select status into v_status from manual_payment_requests
  where id = p_request_id and organization_id = p_org_id for update;
  if not found then raise exception 'PAYMENT_REQUEST_NOT_FOUND'; end if;
  if v_status = 'pending' then
    update manual_payment_requests set status = 'approved',
      reviewed_by = auth.uid(), reviewed_at = now()
    where id = p_request_id and organization_id = p_org_id;
    perform log_audit_event(p_org_id, p2_audit_actor_type(), 'manual_payment.reviewed',
      'manual_payment_request', p_request_id::text, jsonb_build_object('approved', true));
  elsif v_status <> 'approved' then
    raise exception 'PAYMENT_REQUEST_NOT_FOUND';
  end if;
  v_limit := apply_token_topup(
    p_org_id, p_idempotency_key, p_token_amount, 'manual_payment', p_budget_credit_usd
  );
  return v_limit;
end;
$$;

create or replace function expire_human_takeovers(p_org_id uuid)
returns int language plpgsql security definer set search_path = public as $$
declare v_count int;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  update conversations set control_mode = 'shadow', human_takeover_until = null, updated_at = now()
  where organization_id = p_org_id and control_mode = 'human_takeover'
    and human_takeover_until is not null and human_takeover_until <= now();
  get diagnostics v_count = row_count;
  if v_count > 0 then
    perform log_audit_event(p_org_id, 'system', 'conversation.human_takeover.expired', 'conversation',
      null, jsonb_build_object('count', v_count));
  end if;
  return v_count;
end;
$$;

create or replace function append_outbound_message(
  p_org_id uuid, p_conversation_id uuid, p_content text,
  p_external_message_id text default null, p_metadata jsonb default '{}'::jsonb
)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_message_id uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if not exists (select 1 from conversations where id = p_conversation_id and organization_id = p_org_id) then
    raise exception 'CONVERSATION_NOT_FOUND';
  end if;
  insert into messages (organization_id, conversation_id, direction, external_message_id, content, metadata)
  values (p_org_id, p_conversation_id, 'outbound', p_external_message_id, p_content, coalesce(p_metadata, '{}'::jsonb))
  on conflict (organization_id, external_message_id) where external_message_id is not null do nothing
  returning id into v_message_id;
  if v_message_id is null and p_external_message_id is not null then
    select id into v_message_id from messages
    where organization_id = p_org_id and external_message_id = p_external_message_id;
  end if;
  if v_message_id is null then raise exception 'MESSAGE_NOT_RECORDED'; end if;
  perform log_audit_event(p_org_id, 'system', 'message.outbound.appended', 'message',
    v_message_id::text, jsonb_build_object('conversation_id', p_conversation_id));
  return v_message_id;
end;
$$;
