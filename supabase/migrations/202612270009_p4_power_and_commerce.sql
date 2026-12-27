create table branches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 160),
  code text not null check (length(btrim(code)) between 1 and 40),
  country_code text not null check (country_code ~ '^[A-Z]{2}$'),
  city text not null check (length(btrim(city)) between 1 and 120),
  timezone text not null check (length(btrim(timezone)) between 1 and 80),
  default_currency text not null check (default_currency ~ '^[A-Z]{3}$'),
  tax_number text,
  address jsonb not null default '{}'::jsonb check (jsonb_typeof(address) = 'object'),
  is_active boolean not null default true,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, code)
);

create table currency_rates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_currency text not null check (base_currency ~ '^[A-Z]{3}$'),
  quote_currency text not null check (quote_currency ~ '^[A-Z]{3}$'),
  rate numeric(18,8) not null check (rate > 0),
  effective_at timestamptz not null default now(),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (base_currency <> quote_currency),
  unique (organization_id, base_currency, quote_currency)
);

create table tax_profiles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  country_code text not null check (country_code ~ '^[A-Z]{2}$'),
  rate_bps integer not null check (rate_bps between 0 and 10000),
  tax_inclusive boolean not null default false,
  is_default boolean not null default false,
  is_active boolean not null default true,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, name, country_code)
);
create unique index tax_profiles_one_default_per_country_idx
  on tax_profiles (organization_id, country_code) where is_default;

create table integration_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  provider text not null check (provider in (
    'instagram', 'tiktok_leads', 'snap_leads', 'meta_leads', 'salla', 'zid',
    'shopify', 'custom_rest', 'custom_graphql'
  )),
  name text not null check (length(btrim(name)) between 1 and 120),
  secret_id uuid references organization_secrets(id) on delete set null,
  webhook_key text,
  last_schema_snapshot jsonb not null default '{}'::jsonb
    check (jsonb_typeof(last_schema_snapshot) = 'object'),
  status text not null default 'active' check (status in ('active', 'paused', 'error')),
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, provider, name)
);

create table workflow_graphs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  rule_id uuid references automation_rules(id) on delete cascade,
  nodes jsonb not null check (jsonb_typeof(nodes) = 'array'),
  edges jsonb not null check (jsonb_typeof(edges) = 'array'),
  last_sync_source text not null check (last_sync_source in ('chat', 'canvas')),
  version int not null default 1 check (version > 0),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, rule_id)
);

create table webhook_drift_incidents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  connection_id uuid references integration_connections(id) on delete set null,
  event_key text not null check (length(btrim(event_key)) between 1 and 240),
  incident_type text not null check (
    incident_type in ('api_down', 'rate_limit', 'http_5xx', 'schema_drift', 'timeout')
  ),
  status_code integer,
  diagnosis_ar text not null check (length(btrim(diagnosis_ar)) between 1 and 4000),
  original_payload_sample jsonb not null default '{}'::jsonb
    check (jsonb_typeof(original_payload_sample) = 'object'),
  proposed_patch jsonb not null default '{}'::jsonb check (jsonb_typeof(proposed_patch) = 'object'),
  retry_count integer not null default 0 check (retry_count >= 0),
  status text not null default 'open' check (status in ('open', 'retrying', 'auto_fixed', 'dismissed')),
  reported_by uuid,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (organization_id, event_key)
);

create table commerce_documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  branch_id uuid references branches(id) on delete restrict,
  record_id uuid references crm_records(id) on delete restrict,
  conversation_id uuid references conversations(id) on delete set null,
  doc_type text not null check (doc_type in ('quote', 'invoice')),
  doc_number text not null check (length(btrim(doc_number)) between 1 and 80),
  status text not null default 'draft' check (status in ('draft', 'sent', 'paid', 'void', 'expired')),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  subtotal_minor bigint not null check (subtotal_minor >= 0),
  tax_minor bigint not null check (tax_minor >= 0),
  total_minor bigint not null check (total_minor >= 0),
  tax_rate_bps integer not null check (tax_rate_bps between 0 and 10000),
  tax_inclusive boolean not null,
  line_items jsonb not null check (jsonb_typeof(line_items) = 'array'),
  branding jsonb not null default '{}'::jsonb check (jsonb_typeof(branding) = 'object'),
  due_at timestamptz,
  paid_at timestamptz,
  idempotency_key text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, doc_number),
  unique (organization_id, idempotency_key)
);

create table payment_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  document_id uuid not null references commerce_documents(id) on delete restrict,
  provider text not null check (provider in ('moyasar', 'tap', 'stripe', 'paymob')),
  external_payment_id text,
  checkout_url text,
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'expired')),
  idempotency_key text,
  expires_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  unique (organization_id, idempotency_key),
  unique (organization_id, provider, external_payment_id)
);

create table payment_webhook_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  payment_link_id uuid not null references payment_links(id) on delete restrict,
  provider text not null check (provider in ('moyasar', 'tap', 'stripe', 'paymob')),
  external_event_id text not null check (length(btrim(external_event_id)) between 1 and 240),
  event_type text not null check (
    event_type in ('paid', 'failed', 'expired', 'pending', 'cancelled', 'refunded', 'unknown')
  ),
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  processed_at timestamptz not null default now(),
  unique (provider, external_event_id)
);

create table broadcast_campaigns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 160),
  segment_filter jsonb not null default '{}'::jsonb check (jsonb_typeof(segment_filter) = 'object'),
  template_body text not null check (length(btrim(template_body)) between 1 and 10000),
  quiet_hours_start text check (
    quiet_hours_start is null or quiet_hours_start ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'
  ),
  quiet_hours_end text check (
    quiet_hours_end is null or quiet_hours_end ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'
  ),
  timezone text not null check (length(btrim(timezone)) between 1 and 80),
  max_per_minute integer not null check (max_per_minute > 0),
  status text not null default 'draft'
    check (status in ('draft', 'scheduled', 'running', 'paused', 'completed')),
  scheduled_for timestamptz,
  stats jsonb not null default '{}'::jsonb check (jsonb_typeof(stats) = 'object'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((quiet_hours_start is null) = (quiet_hours_end is null))
);

create table broadcast_recipients (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  campaign_id uuid not null references broadcast_campaigns(id) on delete cascade,
  record_id uuid not null references crm_records(id) on delete restrict,
  phone text not null check (length(btrim(phone)) between 1 and 320),
  rendered_body text not null check (length(btrim(rendered_body)) between 1 and 10000),
  scheduled_for timestamptz,
  error text,
  sent_at timestamptz,
  status text not null default 'pending'
    check (status in ('pending', 'sent', 'failed', 'skipped_opt_out', 'deferred_quiet_hours')),
  created_at timestamptz not null default now(),
  unique (campaign_id, record_id)
);

create table ab_experiments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 160),
  goal text not null check (goal in ('reply', 'booking', 'won_deal')),
  variant_a_body text not null check (length(btrim(variant_a_body)) between 1 and 10000),
  variant_b_body text not null check (length(btrim(variant_b_body)) between 1 and 10000),
  traffic_split_pct integer not null default 50 check (traffic_split_pct between 0 and 100),
  min_sample_size integer not null check (min_sample_size > 0),
  winner text check (winner is null or winner in ('a', 'b')),
  auto_promote boolean not null default true,
  status text not null default 'draft' check (status in ('draft', 'running', 'concluded')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  concluded_at timestamptz,
  unique (organization_id, name)
);

create table ab_assignments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  experiment_id uuid not null references ab_experiments(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  variant text not null check (variant in ('a', 'b')),
  replied boolean not null default false,
  converted boolean not null default false,
  outcome jsonb check (outcome is null or jsonb_typeof(outcome) = 'object'),
  created_at timestamptz not null default now(),
  outcome_at timestamptz,
  unique (experiment_id, conversation_id)
);

create index webhook_drift_incidents_org_recent_idx
  on webhook_drift_incidents (organization_id, created_at desc);
create index commerce_documents_org_record_idx
  on commerce_documents (organization_id, record_id, created_at desc);
create index payment_webhook_events_link_idx
  on payment_webhook_events (organization_id, payment_link_id, processed_at desc);
create index broadcast_recipients_campaign_idx
  on broadcast_recipients (organization_id, campaign_id, created_at);
create index ab_assignments_experiment_idx
  on ab_assignments (organization_id, experiment_id, created_at desc);

alter table branches enable row level security;
alter table currency_rates enable row level security;
alter table tax_profiles enable row level security;
alter table integration_connections enable row level security;
alter table workflow_graphs enable row level security;
alter table webhook_drift_incidents enable row level security;
alter table commerce_documents enable row level security;
alter table payment_links enable row level security;
alter table payment_webhook_events enable row level security;
alter table broadcast_campaigns enable row level security;
alter table broadcast_recipients enable row level security;
alter table ab_experiments enable row level security;
alter table ab_assignments enable row level security;

alter table branches force row level security;
alter table currency_rates force row level security;
alter table tax_profiles force row level security;
alter table integration_connections force row level security;
alter table workflow_graphs force row level security;
alter table webhook_drift_incidents force row level security;
alter table commerce_documents force row level security;
alter table payment_links force row level security;
alter table payment_webhook_events force row level security;
alter table broadcast_campaigns force row level security;
alter table broadcast_recipients force row level security;
alter table ab_experiments force row level security;
alter table ab_assignments force row level security;

create policy branches_select_member on branches for select using (is_org_member(organization_id));
create policy currency_rates_select_member on currency_rates for select using (is_org_member(organization_id));
create policy tax_profiles_select_member on tax_profiles for select using (is_org_member(organization_id));
create policy integration_connections_select_member on integration_connections for select using (is_org_member(organization_id));
create policy workflow_graphs_select_member on workflow_graphs for select using (is_org_member(organization_id));
create policy webhook_drift_incidents_select_member on webhook_drift_incidents for select using (is_org_member(organization_id));
create policy commerce_documents_select_member on commerce_documents for select using (is_org_member(organization_id));
create policy payment_links_select_member on payment_links for select using (is_org_member(organization_id));
create policy payment_webhook_events_select_member on payment_webhook_events for select using (is_org_member(organization_id));
create policy broadcast_campaigns_select_member on broadcast_campaigns for select using (is_org_member(organization_id));
create policy broadcast_recipients_select_member on broadcast_recipients for select using (is_org_member(organization_id));
create policy ab_experiments_select_member on ab_experiments for select using (is_org_member(organization_id));
create policy ab_assignments_select_member on ab_assignments for select using (is_org_member(organization_id));

revoke insert, update, delete, truncate, references, trigger on
  branches, currency_rates, tax_profiles, integration_connections, workflow_graphs,
  webhook_drift_incidents, commerce_documents, payment_links, payment_webhook_events,
  broadcast_campaigns, broadcast_recipients, ab_experiments, ab_assignments
from anon, authenticated;

create or replace function upsert_branch(
  p_org_id uuid, p_id uuid, p_name text, p_code text, p_country_code text,
  p_city text, p_timezone text, p_default_currency text, p_tax_number text,
  p_address jsonb, p_is_active boolean
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_id uuid;
  v_country text := upper(coalesce(p_country_code, ''));
  v_currency text := upper(coalesce(p_default_currency, ''));
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 160
    or p_code is null or length(btrim(p_code)) not between 1 and 40
    or v_country !~ '^[A-Z]{2}$'
    or p_city is null or length(btrim(p_city)) not between 1 and 120
    or p_timezone is null or length(btrim(p_timezone)) not between 1 and 80
    or v_currency !~ '^[A-Z]{3}$'
    or jsonb_typeof(p_address) is distinct from 'object' then
    raise exception 'INVALID_BRANCH';
  end if;
  if p_id is not null and exists (select 1 from branches where id = p_id and organization_id <> p_org_id) then
    raise exception 'BRANCH_NOT_FOUND';
  end if;
  if p_id is null or not exists (
    select 1 from branches where id = p_id and organization_id = p_org_id
  ) then
    insert into branches (
      id, organization_id, name, code, country_code, city, timezone, default_currency,
      tax_number, address, is_active, created_by
    ) values (
      coalesce(p_id, gen_random_uuid()), p_org_id, btrim(p_name), btrim(p_code), v_country, btrim(p_city), btrim(p_timezone),
      v_currency, nullif(btrim(coalesce(p_tax_number, '')), ''), p_address,
      coalesce(p_is_active, true), coalesce(auth.uid(), gen_random_uuid())
    )
    returning id into v_id;
  else
    update branches set name = btrim(p_name), code = btrim(p_code), country_code = v_country,
      city = btrim(p_city), timezone = btrim(p_timezone), default_currency = v_currency,
      tax_number = nullif(btrim(coalesce(p_tax_number, '')), ''), address = p_address,
      is_active = coalesce(p_is_active, true),
      updated_at = now()
    where organization_id = p_org_id and id = p_id returning id into v_id;
    if v_id is null then raise exception 'BRANCH_NOT_FOUND'; end if;
  end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'branch.upserted', 'branch',
    v_id::text, jsonb_build_object('code', btrim(p_code), 'country_code', v_country));
  return v_id;
end;
$$;

create or replace function delete_branch(p_org_id uuid, p_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  delete from branches where organization_id = p_org_id and id = p_id;
  if not found then raise exception 'BRANCH_NOT_FOUND'; end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'branch.deleted', 'branch', p_id::text, '{}'::jsonb);
end;
$$;

create or replace function upsert_currency_rate(
  p_org_id uuid, p_id uuid, p_base_currency text, p_quote_currency text,
  p_rate numeric, p_effective_at timestamptz default now()
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid; v_base text := upper(coalesce(p_base_currency, ''));
  v_quote text := upper(coalesce(p_quote_currency, '')); v_effective timestamptz := coalesce(p_effective_at, now());
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if v_base !~ '^[A-Z]{3}$' or v_quote !~ '^[A-Z]{3}$'
    or v_base = v_quote or p_rate is null or p_rate <= 0 then raise exception 'INVALID_CURRENCY_RATE'; end if;
  if p_id is not null and exists (select 1 from currency_rates where id = p_id and organization_id <> p_org_id) then
    raise exception 'CURRENCY_RATE_NOT_FOUND';
  end if;
  if p_id is null or not exists (
    select 1 from currency_rates where id = p_id and organization_id = p_org_id
  ) then
    insert into currency_rates (id, organization_id, base_currency, quote_currency, rate, effective_at, created_by)
    values (coalesce(p_id, gen_random_uuid()), p_org_id, v_base, v_quote, p_rate, v_effective, coalesce(auth.uid(), gen_random_uuid()))
    returning id into v_id;
  else
    update currency_rates set base_currency = v_base, quote_currency = v_quote, rate = p_rate,
      effective_at = v_effective, updated_at = now()
    where organization_id = p_org_id and id = p_id returning id into v_id;
    if v_id is null then raise exception 'CURRENCY_RATE_NOT_FOUND'; end if;
  end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'currency_rate.upserted', 'currency_rate',
    v_id::text, jsonb_build_object('base_currency', v_base, 'quote_currency', v_quote));
  return v_id;
end;
$$;

create or replace function delete_currency_rate(p_org_id uuid, p_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  delete from currency_rates where organization_id = p_org_id and id = p_id;
  if not found then raise exception 'CURRENCY_RATE_NOT_FOUND'; end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'currency_rate.deleted', 'currency_rate', p_id::text, '{}'::jsonb);
end;
$$;

create or replace function upsert_tax_profile(
  p_org_id uuid, p_id uuid, p_name text, p_country_code text, p_rate_bps integer,
  p_tax_inclusive boolean, p_is_default boolean, p_is_active boolean
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid; v_country text := upper(coalesce(p_country_code, ''));
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 120
    or v_country !~ '^[A-Z]{2}$'
    or p_rate_bps is null or p_rate_bps < 0 or p_rate_bps > 10000
    or p_tax_inclusive is null or p_is_default is null then raise exception 'INVALID_TAX_PROFILE'; end if;
  if p_id is not null and exists (select 1 from tax_profiles where id = p_id and organization_id <> p_org_id) then
    raise exception 'TAX_PROFILE_NOT_FOUND';
  end if;
  if p_is_default then
    update tax_profiles set is_default = false, updated_at = now()
    where organization_id = p_org_id and country_code = v_country
      and is_default and id is distinct from p_id;
  end if;
  if p_id is null or not exists (
    select 1 from tax_profiles where id = p_id and organization_id = p_org_id
  ) then
    insert into tax_profiles (
      id, organization_id, name, country_code, rate_bps, tax_inclusive, is_default, is_active, created_by
    ) values (
      coalesce(p_id, gen_random_uuid()), p_org_id, btrim(p_name), v_country, p_rate_bps, p_tax_inclusive, p_is_default,
      coalesce(p_is_active, true), coalesce(auth.uid(), gen_random_uuid())
    ) returning id into v_id;
  else
    update tax_profiles set name = btrim(p_name), country_code = v_country,
      rate_bps = p_rate_bps, tax_inclusive = p_tax_inclusive, is_default = p_is_default,
      is_active = coalesce(p_is_active, true), updated_at = now()
    where organization_id = p_org_id and id = p_id returning id into v_id;
    if v_id is null then raise exception 'TAX_PROFILE_NOT_FOUND'; end if;
  end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'tax_profile.upserted', 'tax_profile',
    v_id::text, jsonb_build_object('country_code', v_country, 'rate_bps', p_rate_bps,
      'tax_inclusive', p_tax_inclusive, 'is_default', p_is_default));
  return v_id;
end;
$$;

create or replace function delete_tax_profile(p_org_id uuid, p_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  delete from tax_profiles where organization_id = p_org_id and id = p_id;
  if not found then raise exception 'TAX_PROFILE_NOT_FOUND'; end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'tax_profile.deleted', 'tax_profile', p_id::text, '{}'::jsonb);
end;
$$;

create or replace function upsert_integration_connection(
  p_org_id uuid, p_id uuid, p_provider text, p_name text, p_config jsonb,
  p_secret_id uuid, p_webhook_key text, p_last_schema_snapshot jsonb, p_status text
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if p_provider is null or p_provider not in (
      'instagram', 'tiktok_leads', 'snap_leads', 'meta_leads', 'salla', 'zid',
      'shopify', 'custom_rest', 'custom_graphql')
    or p_name is null or length(btrim(p_name)) not between 1 and 120
    or p_status is null or p_status not in ('active', 'paused', 'error')
    or jsonb_typeof(p_config) is distinct from 'object'
    or jsonb_typeof(p_last_schema_snapshot) is distinct from 'object' then
    raise exception 'INVALID_INTEGRATION_CONNECTION';
  end if;
  if p_secret_id is not null and not exists (
    select 1 from organization_secrets where id = p_secret_id and organization_id = p_org_id
  ) then raise exception 'ORGANIZATION_SECRET_NOT_FOUND'; end if;
  if p_id is not null and exists (
    select 1 from integration_connections where id = p_id and organization_id <> p_org_id
  ) then raise exception 'INTEGRATION_CONNECTION_NOT_FOUND'; end if;
  if p_id is null or not exists (
    select 1 from integration_connections where id = p_id and organization_id = p_org_id
  ) then
    insert into integration_connections (
      id, organization_id, provider, name, status, config, secret_id, webhook_key,
      last_schema_snapshot, created_by
    ) values (
      coalesce(p_id, gen_random_uuid()), p_org_id, btrim(p_provider), btrim(p_name), p_status, p_config, p_secret_id,
      nullif(btrim(coalesce(p_webhook_key, '')), ''), p_last_schema_snapshot,
      coalesce(auth.uid(), gen_random_uuid())
    ) returning id into v_id;
  else
    update integration_connections set provider = btrim(p_provider), name = btrim(p_name),
      status = p_status, config = p_config, secret_id = p_secret_id,
      webhook_key = nullif(btrim(coalesce(p_webhook_key, '')), ''),
      last_schema_snapshot = p_last_schema_snapshot, updated_at = now()
    where organization_id = p_org_id and id = p_id returning id into v_id;
    if v_id is null then raise exception 'INTEGRATION_CONNECTION_NOT_FOUND'; end if;
  end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'integration_connection.upserted',
    'integration_connection', v_id::text, jsonb_build_object('provider', btrim(p_provider), 'status', p_status));
  return v_id;
end;
$$;

create or replace function delete_integration_connection(p_org_id uuid, p_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  delete from integration_connections where organization_id = p_org_id and id = p_id;
  if not found then raise exception 'INTEGRATION_CONNECTION_NOT_FOUND'; end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'integration_connection.deleted',
    'integration_connection', p_id::text, '{}'::jsonb);
end;
$$;

create or replace function save_workflow_graph(
  p_org_id uuid, p_id uuid, p_rule_id uuid, p_nodes jsonb, p_edges jsonb,
  p_last_sync_source text, p_version integer
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid; v_current_version integer;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(p_nodes) is distinct from 'array'
    or jsonb_typeof(p_edges) is distinct from 'array'
    or p_last_sync_source is null or btrim(p_last_sync_source) not in ('chat', 'canvas')
    or p_version is null or p_version < 1 then raise exception 'INVALID_WORKFLOW_GRAPH'; end if;
  if p_rule_id is not null and not exists (
    select 1 from automation_rules where id = p_rule_id and organization_id = p_org_id
  ) then
    raise exception 'AUTOMATION_RULE_NOT_FOUND';
  end if;
  if p_id is not null and exists (
    select 1 from workflow_graphs where id = p_id and organization_id <> p_org_id
  ) then raise exception 'WORKFLOW_GRAPH_NOT_FOUND'; end if;
  if p_id is null or not exists (
    select 1 from workflow_graphs where id = p_id and organization_id = p_org_id
  ) then
    if p_version <> 1 then raise exception 'INVALID_INITIAL_WORKFLOW_VERSION'; end if;
    insert into workflow_graphs (
      id, organization_id, rule_id, nodes, edges, last_sync_source, version, created_by
    ) values (coalesce(p_id, gen_random_uuid()), p_org_id, p_rule_id, p_nodes, p_edges, btrim(p_last_sync_source), p_version,
      coalesce(auth.uid(), gen_random_uuid())) returning id into v_id;
  else
    select version into v_current_version from workflow_graphs
      where organization_id = p_org_id and id = p_id and rule_id is not distinct from p_rule_id for update;
    if not found then raise exception 'WORKFLOW_GRAPH_NOT_FOUND'; end if;
    if p_version <> v_current_version + 1 then raise exception 'WORKFLOW_VERSION_CONFLICT'; end if;
    update workflow_graphs set nodes = p_nodes, edges = p_edges,
      last_sync_source = btrim(p_last_sync_source), version = p_version, updated_at = now()
    where organization_id = p_org_id and id = p_id returning id into v_id;
  end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'workflow_graph.saved', 'workflow_graph',
    v_id::text, jsonb_build_object('rule_id', p_rule_id, 'version', p_version,
      'last_sync_source', btrim(p_last_sync_source)));
  return v_id;
end;
$$;

create or replace function log_webhook_drift_incident(
  p_org_id uuid, p_connection_id uuid, p_event_key text, p_incident_type text,
  p_status_code integer, p_diagnosis_ar text, p_original_payload_sample jsonb,
  p_proposed_patch jsonb, p_retry_count integer, p_status text
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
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

create or replace function apply_webhook_drift_auto_fix(
  p_org_id uuid, p_incident_id uuid, p_applied_patch jsonb, p_diagnosis_ar text
)
returns void language plpgsql security definer set search_path = public
as $$
declare v_status text;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if jsonb_typeof(p_applied_patch) is distinct from 'object'
    or p_diagnosis_ar is null or length(btrim(p_diagnosis_ar)) not between 1 and 4000 then
    raise exception 'INVALID_AUTO_FIX';
  end if;
  update webhook_drift_incidents set status = 'auto_fixed', proposed_patch = p_applied_patch,
    diagnosis_ar = btrim(p_diagnosis_ar), retry_count = retry_count + 1, resolved_at = now()
  where organization_id = p_org_id and id = p_incident_id and status in ('open', 'retrying')
  returning status into v_status;
  if v_status is null then raise exception 'OPEN_DRIFT_INCIDENT_NOT_FOUND'; end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'webhook_drift.auto_fixed',
    'webhook_drift_incident', p_incident_id::text, jsonb_build_object('retry_count_incremented', true));
end;
$$;

create or replace function create_commerce_document(
  p_org_id uuid, p_id uuid, p_branch_id uuid, p_record_id uuid, p_conversation_id uuid,
  p_doc_type text, p_doc_number text, p_currency text, p_subtotal_minor bigint,
  p_tax_minor bigint, p_total_minor bigint, p_tax_rate_bps integer,
  p_tax_inclusive boolean, p_line_items jsonb, p_branding jsonb, p_status text,
  p_due_at timestamptz, p_idempotency_key text
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_id uuid; v_existing commerce_documents%rowtype;
  v_currency text := upper(coalesce(p_currency, ''));
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if p_doc_type is null or p_doc_type not in ('quote', 'invoice')
    or p_doc_number is null or length(btrim(p_doc_number)) not between 1 and 80
    or v_currency !~ '^[A-Z]{3}$'
    or p_subtotal_minor is null or p_subtotal_minor < 0
    or p_tax_minor is null or p_tax_minor < 0
    or p_total_minor is null or p_total_minor < 0
    or p_tax_rate_bps is null or p_tax_rate_bps not between 0 and 10000
    or p_tax_inclusive is null
    or (p_tax_inclusive and (p_tax_minor > p_subtotal_minor or p_total_minor <> p_subtotal_minor))
    or (not p_tax_inclusive and p_total_minor <> p_subtotal_minor + p_tax_minor)
    or (p_tax_inclusive and p_tax_minor <> round(
      p_subtotal_minor::numeric * p_tax_rate_bps / (10000 + p_tax_rate_bps)
    ))
    or (not p_tax_inclusive and p_tax_minor <> round(
      p_subtotal_minor::numeric * p_tax_rate_bps / 10000
    ))
    or jsonb_typeof(p_line_items) is distinct from 'array' or jsonb_array_length(p_line_items) = 0
    or jsonb_typeof(p_branding) is distinct from 'object'
    or p_status is null or p_status not in ('draft', 'sent')
    or (p_idempotency_key is not null and length(btrim(p_idempotency_key)) not between 1 and 240) then
    raise exception 'INVALID_COMMERCE_DOCUMENT';
  end if;
  if p_branch_id is not null and not exists (
    select 1 from branches where id = p_branch_id and organization_id = p_org_id
  ) then raise exception 'BRANCH_NOT_FOUND'; end if;
  if p_record_id is not null and not exists (
    select 1 from crm_records where id = p_record_id and organization_id = p_org_id
  ) then
    raise exception 'CRM_RECORD_NOT_FOUND';
  end if;
  if p_conversation_id is not null and not exists (
    select 1 from conversations where id = p_conversation_id and organization_id = p_org_id
  ) then raise exception 'CONVERSATION_NOT_FOUND'; end if;
  if p_idempotency_key is not null then
    select * into v_existing from commerce_documents
    where organization_id = p_org_id and idempotency_key = btrim(p_idempotency_key) for update;
    if found then
      if (p_id is not null and v_existing.id is distinct from p_id)
        or v_existing.branch_id is distinct from p_branch_id
        or v_existing.record_id is distinct from p_record_id
        or v_existing.conversation_id is distinct from p_conversation_id
        or v_existing.doc_type is distinct from p_doc_type
        or v_existing.doc_number is distinct from btrim(p_doc_number)
        or v_existing.currency is distinct from v_currency
        or v_existing.subtotal_minor is distinct from p_subtotal_minor
        or v_existing.tax_minor is distinct from p_tax_minor
        or v_existing.total_minor is distinct from p_total_minor
        or v_existing.tax_rate_bps is distinct from p_tax_rate_bps
        or v_existing.tax_inclusive is distinct from p_tax_inclusive
        or v_existing.line_items is distinct from p_line_items
        or v_existing.branding is distinct from p_branding
        or v_existing.status is distinct from p_status
        or v_existing.due_at is distinct from p_due_at then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
      return v_existing.id;
    end if;
  end if;
  insert into commerce_documents (
    id, organization_id, branch_id, record_id, conversation_id, doc_type, doc_number, currency,
    subtotal_minor, tax_minor, total_minor, tax_rate_bps, tax_inclusive, line_items, branding,
    status, due_at, idempotency_key, created_by
  ) values (
    coalesce(p_id, gen_random_uuid()), p_org_id, p_branch_id, p_record_id, p_conversation_id,
    p_doc_type, btrim(p_doc_number), v_currency, p_subtotal_minor, p_tax_minor, p_total_minor,
    p_tax_rate_bps, p_tax_inclusive, p_line_items, p_branding, p_status, p_due_at,
    nullif(btrim(p_idempotency_key), ''), coalesce(auth.uid(), gen_random_uuid())
  ) returning id into v_id;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'commerce_document.created',
    'commerce_document', v_id::text, jsonb_build_object(
      'doc_type', p_doc_type, 'record_id', p_record_id, 'total_minor', p_total_minor
    ));
  return v_id;
end;
$$;

create or replace function create_payment_link(
  p_org_id uuid, p_id uuid, p_document_id uuid, p_provider text,
  p_external_payment_id text, p_checkout_url text, p_amount_minor bigint, p_currency text,
  p_status text, p_idempotency_key text, p_expires_at timestamptz
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid; v_doc commerce_documents%rowtype; v_existing payment_links%rowtype;
  v_currency text := upper(coalesce(p_currency, ''));
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  if p_id is null or p_provider is null or btrim(p_provider) not in ('moyasar', 'tap', 'stripe', 'paymob')
    or p_external_payment_id is null or length(btrim(p_external_payment_id)) not between 1 and 240
    or p_checkout_url is null or length(btrim(p_checkout_url)) not between 1 and 2048
    or p_amount_minor is null or p_amount_minor <= 0 or v_currency !~ '^[A-Z]{3}$'
    or p_status is distinct from 'pending'
    or p_idempotency_key is null or length(btrim(p_idempotency_key)) not between 1 and 240 then
    raise exception 'INVALID_PAYMENT_LINK';
  end if;
  select * into v_doc from commerce_documents
  where id = p_document_id and organization_id = p_org_id for update;
  if not found then raise exception 'COMMERCE_DOCUMENT_NOT_FOUND'; end if;
  if v_doc.status not in ('draft', 'sent') or v_doc.total_minor <= 0 then raise exception 'DOCUMENT_NOT_PAYABLE'; end if;
  if v_doc.total_minor <> p_amount_minor or v_doc.currency <> v_currency then
    raise exception 'PAYMENT_AMOUNT_CURRENCY_MISMATCH';
  end if;
  select * into v_existing from payment_links
    where organization_id = p_org_id and idempotency_key = btrim(p_idempotency_key) for update;
  if found then
    if v_existing.id <> p_id or v_existing.document_id <> p_document_id
      or v_existing.provider <> btrim(p_provider)
      or v_existing.external_payment_id is distinct from btrim(p_external_payment_id)
      or v_existing.checkout_url is distinct from btrim(p_checkout_url)
      or v_existing.amount_minor <> p_amount_minor or v_existing.currency <> v_currency then
      raise exception 'IDEMPOTENCY_CONFLICT';
    end if;
    return v_existing.id;
  end if;
  insert into payment_links (
    id, organization_id, document_id, provider, external_payment_id, checkout_url,
    amount_minor, currency, status, idempotency_key, expires_at, created_by
  ) values (
    p_id, p_org_id, p_document_id, btrim(p_provider), btrim(p_external_payment_id),
    btrim(p_checkout_url), p_amount_minor, v_currency, p_status, btrim(p_idempotency_key),
    p_expires_at, coalesce(auth.uid(), gen_random_uuid())
  )
  returning id into v_id;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'payment_link.created', 'payment_link',
    v_id::text, jsonb_build_object('document_id', p_document_id,
      'provider', btrim(p_provider), 'external_payment_id', btrim(p_external_payment_id)));
  return v_id;
end;
$$;

create or replace function mark_payment_link_paid_and_win_deal(
  p_org_id uuid, p_payment_link_id uuid, p_provider text,
  p_external_event_id text, p_payload jsonb default '{}'::jsonb
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_link payment_links%rowtype; v_doc commerce_documents%rowtype; v_record crm_records%rowtype;
  v_event_id uuid; v_old_stage crm_record_stage; v_sequence int;
  v_usd_rate numeric; v_revenue_usd numeric;
begin
  if not has_min_role(p_org_id, 'agent')
    and coalesce(auth.role(), '') <> 'service_role' then raise exception 'FORBIDDEN'; end if;
  if p_provider is null or btrim(p_provider) not in ('moyasar', 'tap', 'stripe', 'paymob')
    or p_external_event_id is null or length(btrim(p_external_event_id)) not between 1 and 240
    or jsonb_typeof(coalesce(p_payload, '{}'::jsonb)) <> 'object' then raise exception 'INVALID_PAYMENT_EVENT'; end if;
  select * into v_link from payment_links
  where id = p_payment_link_id and organization_id = p_org_id for update;
  if not found then raise exception 'PAYMENT_LINK_NOT_FOUND'; end if;
  if v_link.provider <> btrim(p_provider) then raise exception 'PAYMENT_PROVIDER_MISMATCH'; end if;
  insert into payment_webhook_events (
    organization_id, payment_link_id, provider, external_event_id, event_type, payload, processed_at
  ) values (
    p_org_id, p_payment_link_id, btrim(p_provider), btrim(p_external_event_id),
    'paid', coalesce(p_payload, '{}'::jsonb), now()
  ) on conflict (provider, external_event_id) do nothing
  returning id into v_event_id;
  if v_event_id is null then
    select id into v_event_id from payment_webhook_events
    where provider = btrim(p_provider) and external_event_id = btrim(p_external_event_id);
    if not exists (select 1 from payment_webhook_events
      where id = v_event_id and organization_id = p_org_id
        and payment_link_id = p_payment_link_id and event_type = 'paid') then
      raise exception 'PAYMENT_EVENT_IDEMPOTENCY_CONFLICT';
    end if;
    return v_event_id;
  end if;

  if v_link.status = 'paid' then
    perform log_audit_event(p_org_id, p2_audit_actor_type(), 'payment.event.recorded',
      'payment_webhook_event', v_event_id::text, jsonb_build_object('payment_link_id', p_payment_link_id));
    return v_event_id;
  end if;
  if v_link.status <> 'pending' then raise exception 'PAYMENT_LINK_NOT_PAYABLE'; end if;

  select * into v_doc from commerce_documents
  where id = v_link.document_id and organization_id = p_org_id for update;
  if not found then raise exception 'COMMERCE_DOCUMENT_NOT_FOUND'; end if;
  if v_doc.record_id is not null then
    select * into v_record from crm_records
    where id = v_doc.record_id and organization_id = p_org_id for update;
    if not found then raise exception 'CRM_RECORD_NOT_FOUND'; end if;
  end if;
  if v_doc.currency = 'USD' then
    v_revenue_usd := v_link.amount_minor::numeric / 100;
  else
    select rate into v_usd_rate from currency_rates
    where organization_id = p_org_id and base_currency = v_doc.currency
      and quote_currency = 'USD' and effective_at <= now()
    order by effective_at desc limit 1;
    if v_usd_rate is null then raise exception 'USD_CONVERSION_RATE_NOT_FOUND'; end if;
    v_revenue_usd := round((v_link.amount_minor::numeric / 100) * v_usd_rate, 2);
  end if;

  update payment_links set status = 'paid', paid_at = now()
    where id = p_payment_link_id and organization_id = p_org_id;
  update commerce_documents set status = 'paid', paid_at = now(), updated_at = now()
    where id = v_doc.id and organization_id = p_org_id;
  if v_record.id is not null then
    v_old_stage := v_record.stage;
    update crm_records set stage = 'won', updated_by = coalesce(auth.uid(), v_record.updated_by), updated_at = now()
      where id = v_record.id and organization_id = p_org_id;
    select coalesce(max(sequence_number), 0) + 1 into v_sequence
      from crm_activities where organization_id = p_org_id and record_id = v_record.id;
    insert into crm_activities (
      organization_id, record_id, sequence_number, actor_id, activity_type, body, metadata
    ) values (
      p_org_id, v_record.id, v_sequence, coalesce(auth.uid(), v_record.updated_by), 'note',
      'Payment received for commerce document ' || v_doc.doc_number,
      jsonb_build_object('payment_link_id', p_payment_link_id, 'document_id', v_doc.id,
        'event_id', v_event_id, 'from_stage', v_old_stage, 'to_stage', 'won')
    );
  end if;
  insert into roi_metrics_daily (
    organization_id, metric_date, deals_won, estimated_revenue_usd, updated_at
  ) values (
    p_org_id, current_date,
    case when v_record.id is not null and v_old_stage <> 'won' then 1 else 0 end,
    v_revenue_usd, now()
  ) on conflict (organization_id, metric_date) do update set
    deals_won = roi_metrics_daily.deals_won + excluded.deals_won,
    estimated_revenue_usd = roi_metrics_daily.estimated_revenue_usd + excluded.estimated_revenue_usd,
    updated_at = now();
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'payment_link.paid', 'payment_link',
    p_payment_link_id::text, jsonb_build_object('event_id', v_event_id, 'document_id', v_doc.id,
      'doc_number', v_doc.doc_number, 'total_minor', v_doc.total_minor));
  return v_event_id;
end;
$$;

create or replace function record_payment_webhook_event(
  p_org_id uuid, p_payment_link_id uuid, p_provider text, p_external_event_id text,
  p_event_type text, p_payload jsonb default '{}'::jsonb
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_event_id uuid; v_existing payment_webhook_events%rowtype;
begin
  if not has_min_role(p_org_id, 'agent')
    and coalesce(auth.role(), '') <> 'service_role' then raise exception 'FORBIDDEN'; end if;
  if p_provider is null or btrim(p_provider) not in ('moyasar', 'tap', 'stripe', 'paymob')
    or p_external_event_id is null or length(btrim(p_external_event_id)) not between 1 and 240
    or p_event_type not in ('failed', 'expired', 'pending', 'cancelled', 'refunded', 'unknown')
    or jsonb_typeof(coalesce(p_payload, '{}'::jsonb)) <> 'object' then
    raise exception 'INVALID_PAYMENT_WEBHOOK_EVENT';
  end if;
  if not exists (select 1 from payment_links
    where id = p_payment_link_id and organization_id = p_org_id) then
    raise exception 'PAYMENT_LINK_NOT_FOUND';
  end if;
  insert into payment_webhook_events (
    organization_id, payment_link_id, provider, external_event_id, event_type, payload, processed_at
  ) values (
    p_org_id, p_payment_link_id, btrim(p_provider), btrim(p_external_event_id),
    p_event_type, coalesce(p_payload, '{}'::jsonb), now()
  ) on conflict (provider, external_event_id) do nothing
  returning id into v_event_id;
  if v_event_id is null then
    select * into v_existing from payment_webhook_events
    where provider = btrim(p_provider) and external_event_id = btrim(p_external_event_id);
    if v_existing.organization_id <> p_org_id or v_existing.payment_link_id <> p_payment_link_id
      or v_existing.event_type <> p_event_type then
      raise exception 'PAYMENT_EVENT_IDEMPOTENCY_CONFLICT';
    end if;
    return v_existing.id;
  end if;
  update payment_links set status = p_event_type
    where id = p_payment_link_id and organization_id = p_org_id
      and status = 'pending' and p_event_type in ('failed', 'expired');
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'payment_webhook_event.recorded',
    'payment_webhook_event', v_event_id::text,
    jsonb_build_object('payment_link_id', p_payment_link_id, 'provider', btrim(p_provider),
      'event_type', p_event_type));
  return v_event_id;
end;
$$;

create or replace function upsert_broadcast_campaign(
  p_org_id uuid, p_id uuid, p_name text, p_segment_filter jsonb, p_template_body text,
  p_quiet_hours_start text, p_quiet_hours_end text, p_timezone text,
  p_max_per_minute integer, p_status text, p_scheduled_for timestamptz, p_stats jsonb
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 160

    or p_template_body is null or length(btrim(p_template_body)) not between 1 and 10000
    or (p_quiet_hours_start is not null and p_quiet_hours_start !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$')
    or (p_quiet_hours_end is not null and p_quiet_hours_end !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$')
    or jsonb_typeof(p_segment_filter) is distinct from 'object'
    or ((p_quiet_hours_start is null) <> (p_quiet_hours_end is null))
    or p_timezone is null or length(btrim(p_timezone)) not between 1 and 80
    or p_max_per_minute is null or p_max_per_minute < 1
    or p_status is null or p_status not in ('draft', 'scheduled', 'running', 'paused', 'completed')
    or jsonb_typeof(p_stats) is distinct from 'object' then
    raise exception 'INVALID_BROADCAST_CAMPAIGN';
  end if;
  if p_id is not null and exists (
    select 1 from broadcast_campaigns where id = p_id and organization_id <> p_org_id
  ) then raise exception 'BROADCAST_CAMPAIGN_NOT_FOUND'; end if;
  if p_id is null or not exists (
    select 1 from broadcast_campaigns where id = p_id and organization_id = p_org_id
  ) then
    insert into broadcast_campaigns (
      id, organization_id, name, segment_filter, template_body, quiet_hours_start, quiet_hours_end,
      timezone, max_per_minute, status, scheduled_for, stats, created_by
    ) values (
      coalesce(p_id, gen_random_uuid()), p_org_id, btrim(p_name), p_segment_filter,
      btrim(p_template_body), p_quiet_hours_start, p_quiet_hours_end, btrim(p_timezone),
      p_max_per_minute, p_status, p_scheduled_for, p_stats,
      coalesce(auth.uid(), gen_random_uuid())
    ) returning id into v_id;
  else
    update broadcast_campaigns set name = btrim(p_name),
      segment_filter = p_segment_filter, template_body = btrim(p_template_body),
      quiet_hours_start = p_quiet_hours_start,
      quiet_hours_end = p_quiet_hours_end, timezone = btrim(p_timezone),
      max_per_minute = p_max_per_minute, status = p_status,
      scheduled_for = p_scheduled_for, stats = p_stats, updated_at = now()
    where organization_id = p_org_id and id = p_id returning id into v_id;
    if v_id is null then raise exception 'BROADCAST_CAMPAIGN_NOT_FOUND'; end if;
  end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'broadcast_campaign.upserted',
    'broadcast_campaign', v_id::text, jsonb_build_object('status', p_status,
      'scheduled_for', p_scheduled_for));
  return v_id;
end;
$$;

create or replace function stage_broadcast_recipients(
  p_org_id uuid, p_campaign_id uuid, p_recipients jsonb
)
returns integer language plpgsql security definer set search_path = public
as $$
declare
  v_item jsonb; v_record_id uuid; v_phone text; v_rendered_body text;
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
      or length(btrim(coalesce(v_item ->> 'rendered_body', ''))) not between 1 and 10000 then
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
      scheduled_for, error, sent_at
    ) values (
      p_org_id, p_campaign_id, v_record_id, v_phone, v_rendered_body,
      v_item_scheduled_for, null, null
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

create or replace function save_ab_experiment(
  p_org_id uuid, p_id uuid, p_name text, p_goal text, p_variant_a_body text,
  p_variant_b_body text, p_traffic_split_pct integer, p_min_sample_size integer,
  p_winner text, p_auto_promote boolean, p_status text
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_id uuid; v_existing ab_experiments%rowtype;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN'; end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 160
    or p_goal is null or btrim(p_goal) not in ('reply', 'booking', 'won_deal')
    or p_variant_a_body is null or length(btrim(p_variant_a_body)) not between 1 and 10000
    or p_variant_b_body is null or length(btrim(p_variant_b_body)) not between 1 and 10000
    or p_traffic_split_pct is null or p_traffic_split_pct < 0 or p_traffic_split_pct > 100
    or p_min_sample_size is null or p_min_sample_size < 1
    or p_auto_promote is null
    or p_status is null or p_status not in ('draft', 'running', 'concluded') then
    raise exception 'INVALID_AB_EXPERIMENT';
  end if;
  if p_winner is not null and p_winner not in ('a', 'b') then
    raise exception 'AB_WINNER_NOT_FOUND';
  end if;
  if p_id is not null and exists (
    select 1 from ab_experiments where id = p_id and organization_id <> p_org_id
  ) then raise exception 'AB_EXPERIMENT_NOT_FOUND'; end if;
  select * into v_existing from ab_experiments
    where organization_id = p_org_id and id = p_id for update;
  if not found then
    insert into ab_experiments (
      id, organization_id, name, goal, variant_a_body, variant_b_body,
      traffic_split_pct, min_sample_size, winner,
      auto_promote, status, concluded_at, created_by
    ) values (
      coalesce(p_id, gen_random_uuid()), p_org_id, btrim(p_name), btrim(p_goal),
      btrim(p_variant_a_body), btrim(p_variant_b_body), p_traffic_split_pct,
      p_min_sample_size, p_winner, p_auto_promote, p_status,
      case when p_status = 'concluded' then now() else null end,
      coalesce(auth.uid(), gen_random_uuid())
    ) returning id into v_id;
  else
    if (v_existing.variant_a_body is distinct from btrim(p_variant_a_body)
        or v_existing.variant_b_body is distinct from btrim(p_variant_b_body)
        or v_existing.traffic_split_pct is distinct from p_traffic_split_pct)
      and exists (select 1 from ab_assignments where organization_id = p_org_id and experiment_id = p_id) then
      raise exception 'AB_VARIANTS_ALREADY_ASSIGNED';
    end if;
    update ab_experiments set name = btrim(p_name), goal = btrim(p_goal),
      variant_a_body = btrim(p_variant_a_body), variant_b_body = btrim(p_variant_b_body),
      traffic_split_pct = p_traffic_split_pct, min_sample_size = p_min_sample_size, winner = p_winner,
      auto_promote = p_auto_promote, status = p_status,
      concluded_at = case when p_status = 'concluded' then coalesce(concluded_at, now()) else null end,
      updated_at = now()
    where organization_id = p_org_id and id = p_id returning id into v_id;
    if v_id is null then raise exception 'AB_EXPERIMENT_NOT_FOUND'; end if;
  end if;
  perform log_audit_event(p_org_id, p2_audit_actor_type(), 'ab_experiment.saved',
    'ab_experiment', v_id::text, jsonb_build_object('name', btrim(p_name),
      'goal', btrim(p_goal), 'status', p_status, 'auto_promote', p_auto_promote));
  return v_id;
end;
$$;

create or replace function save_ab_experiment(
  p_org_id uuid, p_id uuid, p_name text, p_goal text, p_variant_bodies jsonb,
  p_split_pct integer, p_sample_size integer, p_winner text,
  p_auto_promote boolean, p_status text
)
returns uuid language plpgsql security definer set search_path = public
as $$
begin
  if jsonb_typeof(p_variant_bodies) is distinct from 'object'
    or (select count(*) from jsonb_object_keys(p_variant_bodies)) <> 2
    or jsonb_typeof(p_variant_bodies -> 'a') is distinct from 'string'
    or jsonb_typeof(p_variant_bodies -> 'b') is distinct from 'string' then
    raise exception 'INVALID_AB_VARIANT_BODIES';
  end if;
  return save_ab_experiment(
    p_org_id, p_id, p_name, p_goal, p_variant_bodies ->> 'a',
    p_variant_bodies ->> 'b',     p_split_pct, p_sample_size, p_winner,
    p_auto_promote, p_status
  );
end;
$$;

create or replace function assign_ab_experiment_variant(
  p_org_id uuid, p_experiment_id uuid, p_conversation_id uuid
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_experiment ab_experiments%rowtype; v_assignment_id uuid;
  v_variant text; v_pick numeric;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
  select * into v_experiment from ab_experiments
    where id = p_experiment_id and organization_id = p_org_id and status = 'running' for update;
  if not found then raise exception 'RUNNING_AB_EXPERIMENT_NOT_FOUND'; end if;
  if not exists (select 1 from conversations where id = p_conversation_id and organization_id = p_org_id) then
    raise exception 'CONVERSATION_NOT_FOUND';
  end if;
  select id into v_assignment_id from ab_assignments
    where experiment_id = p_experiment_id and conversation_id = p_conversation_id;
  if v_assignment_id is not null then return v_assignment_id; end if;
  v_pick := random() * 100;
  v_variant := case when v_pick < v_experiment.traffic_split_pct then 'a' else 'b' end;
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
    'ab_assignment', v_assignment_id::text, jsonb_build_object('experiment_id', p_experiment_id, 'variant', v_variant));
  return v_assignment_id;
end;
$$;

create or replace function record_ab_experiment_outcome(
  p_org_id uuid, p_assignment_id uuid, p_replied boolean, p_converted boolean
)
returns void language plpgsql security definer set search_path = public
as $$
declare v_outcome jsonb;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN'; end if;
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

revoke all on function upsert_branch(uuid, uuid, text, text, text, text, text, text, text, jsonb, boolean),
  delete_branch(uuid, uuid),
  upsert_currency_rate(uuid, uuid, text, text, numeric, timestamptz),
  delete_currency_rate(uuid, uuid),
  upsert_tax_profile(uuid, uuid, text, text, integer, boolean, boolean, boolean),
  delete_tax_profile(uuid, uuid),
  upsert_integration_connection(uuid, uuid, text, text, jsonb, uuid, text, jsonb, text),
  delete_integration_connection(uuid, uuid),
  save_workflow_graph(uuid, uuid, uuid, jsonb, jsonb, text, integer),
  log_webhook_drift_incident(uuid, uuid, text, text, integer, text, jsonb, jsonb, integer, text),
  apply_webhook_drift_auto_fix(uuid, uuid, jsonb, text),
  create_commerce_document(uuid, uuid, uuid, uuid, uuid, text, text, text,
    bigint, bigint, bigint, integer, boolean, jsonb, jsonb, text, timestamptz, text),
  create_payment_link(uuid, uuid, uuid, text, text, text, bigint, text, text, text, timestamptz),
  mark_payment_link_paid_and_win_deal(uuid, uuid, text, text, jsonb),
  record_payment_webhook_event(uuid, uuid, text, text, text, jsonb),
  upsert_broadcast_campaign(uuid, uuid, text, jsonb, text, text, text, text, integer, text, timestamptz, jsonb),
  stage_broadcast_recipients(uuid, uuid, jsonb),
  save_ab_experiment(uuid, uuid, text, text, text, text, integer, integer, text, boolean, text),
  save_ab_experiment(uuid, uuid, text, text, jsonb, integer, integer, text, boolean, text),
  assign_ab_experiment_variant(uuid, uuid, uuid),
  record_ab_experiment_outcome(uuid, uuid, boolean, boolean),
  record_ab_experiment_outcome(uuid, uuid, jsonb)
from public, anon;

grant execute on function upsert_branch(uuid, uuid, text, text, text, text, text, text, text, jsonb, boolean),
  delete_branch(uuid, uuid),
  upsert_currency_rate(uuid, uuid, text, text, numeric, timestamptz),
  delete_currency_rate(uuid, uuid),
  upsert_tax_profile(uuid, uuid, text, text, integer, boolean, boolean, boolean),
  delete_tax_profile(uuid, uuid),
  upsert_integration_connection(uuid, uuid, text, text, jsonb, uuid, text, jsonb, text),
  delete_integration_connection(uuid, uuid),
  save_workflow_graph(uuid, uuid, uuid, jsonb, jsonb, text, integer),
  log_webhook_drift_incident(uuid, uuid, text, text, integer, text, jsonb, jsonb, integer, text),
  apply_webhook_drift_auto_fix(uuid, uuid, jsonb, text),
  create_commerce_document(uuid, uuid, uuid, uuid, uuid, text, text, text,
    bigint, bigint, bigint, integer, boolean, jsonb, jsonb, text, timestamptz, text),
  create_payment_link(uuid, uuid, uuid, text, text, text, bigint, text, text, text, timestamptz),
  mark_payment_link_paid_and_win_deal(uuid, uuid, text, text, jsonb),
  record_payment_webhook_event(uuid, uuid, text, text, text, jsonb),
  upsert_broadcast_campaign(uuid, uuid, text, jsonb, text, text, text, text, integer, text, timestamptz, jsonb),
  stage_broadcast_recipients(uuid, uuid, jsonb),
  save_ab_experiment(uuid, uuid, text, text, text, text, integer, integer, text, boolean, text),
  save_ab_experiment(uuid, uuid, text, text, jsonb, integer, integer, text, boolean, text),
  assign_ab_experiment_variant(uuid, uuid, uuid),
  record_ab_experiment_outcome(uuid, uuid, boolean, boolean),
  record_ab_experiment_outcome(uuid, uuid, jsonb)
to authenticated;

grant execute on function create_payment_link(uuid, uuid, uuid, text, text, text, bigint, text, text, text, timestamptz),
  mark_payment_link_paid_and_win_deal(uuid, uuid, text, text, jsonb),
  record_payment_webhook_event(uuid, uuid, text, text, text, jsonb)
to service_role;
