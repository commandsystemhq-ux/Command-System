alter table profiles enable row level security;
alter table organizations enable row level security;
alter table organization_members enable row level security;
alter table organization_secrets enable row level security;
alter table audit_logs enable row level security;
alter table organization_usage_limits enable row level security;
alter table ai_usage_events enable row level security;

alter table profiles force row level security;
alter table organizations force row level security;
alter table organization_members force row level security;
alter table organization_secrets force row level security;
alter table audit_logs force row level security;
alter table organization_usage_limits force row level security;
alter table ai_usage_events force row level security;

create or replace function is_org_member(p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from organization_members
    where organization_id = p_org_id and user_id = auth.uid()
  );
$$;

create or replace function get_org_role(p_org_id uuid)
returns org_role
language sql
stable
security definer
set search_path = public
as $$
  select role from organization_members
  where organization_id = p_org_id and user_id = auth.uid();
$$;

create or replace function has_min_role(p_org_id uuid, p_min_role org_role)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when get_org_role(p_org_id) = 'owner' then p_min_role in ('owner','manager','agent','viewer')
    when get_org_role(p_org_id) = 'manager' then p_min_role in ('manager','agent','viewer')
    when get_org_role(p_org_id) = 'agent' then p_min_role in ('agent','viewer')
    when get_org_role(p_org_id) = 'viewer' then p_min_role = 'viewer'
    else false
  end;
$$;

create policy profiles_select_own on profiles
for select using (id = auth.uid());

create policy organizations_select_member on organizations
for select using (is_org_member(id));

create policy members_select_member on organization_members
for select using (is_org_member(organization_id));

create policy secrets_select_manager on organization_secrets
for select using (is_org_member(organization_id) and has_min_role(organization_id, 'manager'));

create policy audit_select_member on audit_logs
for select using (is_org_member(organization_id));

create policy usage_limits_select_member on organization_usage_limits
for select using (is_org_member(organization_id));

create policy ai_usage_select_member on ai_usage_events
for select using (is_org_member(organization_id));

revoke insert, update, delete on profiles,
  organizations,
  organization_members,
  organization_secrets,
  audit_logs,
  organization_usage_limits,
  ai_usage_events
from anon, authenticated;
