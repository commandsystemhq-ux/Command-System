create type org_role as enum ('owner', 'manager', 'agent', 'viewer');
create type audit_actor_type as enum ('user', 'ai_agent', 'system');
create type model_tier as enum ('fast', 'balanced', 'reasoning');

create table profiles (
  id uuid primary key,
  full_name text,
  locale text not null default 'ar',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table organization_members (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  user_id uuid not null,
  role org_role not null,
  created_at timestamptz not null default now(),
  unique (organization_id, user_id)
);

create table organization_secrets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  provider text not null,
  label text not null,
  ciphertext text not null,
  iv text not null,
  auth_tag text not null,
  key_version int not null,
  masked_preview text not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, provider, label)
);

create table audit_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  actor_type audit_actor_type not null,
  actor_id uuid,
  action text not null,
  resource_type text not null,
  resource_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table organization_usage_limits (
  organization_id uuid primary key references organizations(id) on delete cascade,
  monthly_token_limit bigint not null,
  monthly_budget_usd numeric(12,6) not null,
  warning_threshold_pct int not null default 80,
  current_period_start timestamptz,
  current_period_tokens bigint not null default 0,
  current_period_cost_usd numeric(12,6) not null default 0,
  hard_stop_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);

create table ai_usage_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  actor_user_id uuid,
  task_type text not null,
  model_tier model_tier not null,
  model_id text not null,
  input_tokens int not null,
  output_tokens int not null,
  cost_usd numeric(12,6) not null,
  status text not null,
  created_at timestamptz not null default now()
);

create or replace function prevent_audit_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'audit_logs is immutable';
end;
$$;

create trigger audit_logs_immutable
before update or delete on audit_logs
for each row execute function prevent_audit_mutation();
