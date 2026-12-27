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

create table whatsapp_delivery_status_events (
  organization_id uuid not null references organizations(id) on delete cascade,
  external_message_id text not null,
  status text not null check (status in ('sent', 'delivered', 'read', 'failed')),
  status_timestamp timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (organization_id, external_message_id)
);
alter table whatsapp_delivery_status_events enable row level security;
alter table whatsapp_delivery_status_events force row level security;
create policy whatsapp_delivery_status_events_select_member
  on whatsapp_delivery_status_events for select
  using (has_min_role(organization_id, 'viewer'));

alter table manual_payment_requests
  add column payment_method text not null default 'bank_transfer'
    check (payment_method in ('instapay', 'payoneer', 'bank_transfer')),
  add column token_pack_id text,
  add column token_amount bigint,
  add column budget_credit_usd numeric(12,2) not null default 0
    check (budget_credit_usd >= 0);

create or replace function submit_manual_payment_with_topup(
  p_org_id uuid,
  p_amount_usd numeric,
  p_reference text,
  p_payment_method text,
  p_token_pack_id text,
  p_token_amount bigint,
  p_budget_credit_usd numeric
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if p_payment_method not in ('instapay', 'payoneer', 'bank_transfer')
     or p_token_pack_id not in ('tokens_500k', 'tokens_2m', 'tokens_5m')
     or p_token_amount <= 0 or p_budget_credit_usd < 0 then
    raise exception 'INVALID_MANUAL_PAYMENT';
  end if;
  insert into manual_payment_requests (
    organization_id, amount_usd, reference, submitted_by, payment_method,
    token_pack_id, token_amount, budget_credit_usd
  ) values (
    p_org_id, p_amount_usd, p_reference, auth.uid(), p_payment_method,
    p_token_pack_id, p_token_amount, p_budget_credit_usd
  ) returning id into v_id;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'manual_payment.submitted',
    'manual_payment_request', v_id::text, jsonb_build_object('payment_method', p_payment_method));
  return v_id;
end;
$$;

create or replace function update_whatsapp_delivery_status(
  p_org_id uuid,
  p_external_message_id text,
  p_status text,
  p_status_timestamp timestamptz
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if p_status not in ('sent', 'delivered', 'read', 'failed') then
    raise exception 'INVALID_DELIVERY_STATUS';
  end if;
  insert into whatsapp_delivery_status_events (
    organization_id, external_message_id, status, status_timestamp
  ) values (p_org_id, p_external_message_id, p_status, p_status_timestamp)
  on conflict (organization_id, external_message_id) do update
    set status = excluded.status, status_timestamp = excluded.status_timestamp
    where excluded.status_timestamp >= whatsapp_delivery_status_events.status_timestamp;
  update messages m
  set metadata = m.metadata || jsonb_build_object(
    'delivery_status', d.status,
    'status_timestamp', d.status_timestamp
  )
  from whatsapp_delivery_status_events d
  where d.organization_id = p_org_id
    and d.external_message_id = p_external_message_id
    and m.organization_id = d.organization_id
    and m.external_message_id = d.external_message_id
    and m.direction = 'outbound'
    and (
      m.metadata->>'status_timestamp' is null
      or (m.metadata->>'status_timestamp')::timestamptz <= d.status_timestamp
    );
  get diagnostics v_count = row_count;
  if exists (
    select 1 from messages
    where organization_id = p_org_id
      and external_message_id = p_external_message_id
      and direction = 'outbound'
  ) then
    delete from whatsapp_delivery_status_events
    where organization_id = p_org_id and external_message_id = p_external_message_id;
  end if;
  perform log_audit_event(p_org_id, 'system', 'message.delivery_status.updated', 'message',
    p_external_message_id, jsonb_build_object('status', p_status));
  return v_count;
end;
$$;

create or replace function append_outbound_message(
  p_org_id uuid, p_conversation_id uuid, p_content text,
  p_external_message_id text default null, p_metadata jsonb default '{}'::jsonb
)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_message_id uuid;
  v_delivery_status text;
  v_status_timestamp timestamptz;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if not exists (
    select 1 from conversations
    where id = p_conversation_id and organization_id = p_org_id
  ) then raise exception 'CONVERSATION_NOT_FOUND'; end if;

  insert into messages (
    organization_id, conversation_id, direction, external_message_id, content, metadata
  ) values (
    p_org_id, p_conversation_id, 'outbound', p_external_message_id, p_content,
    coalesce(p_metadata, '{}'::jsonb)
  )
  on conflict (organization_id, external_message_id)
    where external_message_id is not null do nothing
  returning id into v_message_id;
  if v_message_id is null and p_external_message_id is not null then
    select id into v_message_id from messages
    where organization_id = p_org_id and external_message_id = p_external_message_id;
  end if;
  if v_message_id is null then raise exception 'MESSAGE_NOT_RECORDED'; end if;

  if p_external_message_id is not null then
    select status, status_timestamp into v_delivery_status, v_status_timestamp
    from whatsapp_delivery_status_events
    where organization_id = p_org_id and external_message_id = p_external_message_id
    for update;
    if v_delivery_status is not null then
      update messages
      set metadata = metadata || jsonb_build_object(
        'delivery_status', v_delivery_status,
        'status_timestamp', v_status_timestamp
      )
      where id = v_message_id and organization_id = p_org_id;
      delete from whatsapp_delivery_status_events
      where organization_id = p_org_id and external_message_id = p_external_message_id;
    end if;
  end if;

  perform log_audit_event(p_org_id, 'system', 'message.outbound.appended', 'message',
    v_message_id::text, jsonb_build_object('conversation_id', p_conversation_id));
  return v_message_id;
end;
$$;
