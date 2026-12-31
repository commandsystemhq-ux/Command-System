create table at_workspaces (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (id, organization_id)
);

create table at_bases (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  workspace_id uuid not null,
  name text not null check (length(trim(name)) between 1 and 120),
  icon text not null default 'grid',
  color text not null default '#00d4ff',
  default_currency text not null default 'SAR',
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (workspace_id, organization_id)
    references at_workspaces(id, organization_id) on delete cascade
);

create table at_tables (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid not null,
  name text not null check (length(trim(name)) between 1 and 120),
  description text,
  icon text not null default 'table',
  color text not null default '#00d4ff',
  position text not null default 'a0',
  is_hidden boolean not null default false,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (base_id, organization_id)
    references at_bases(id, organization_id) on delete cascade
);

create table at_fields (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  table_id uuid not null,
  name text not null check (length(trim(name)) between 1 and 120),
  description text,
  field_type text not null,
  options jsonb not null default '{}'::jsonb,
  default_value jsonb,
  is_primary boolean not null default false,
  position text not null default 'a0',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (table_id, organization_id)
    references at_tables(id, organization_id) on delete cascade
);

create table at_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  table_id uuid not null,
  cells jsonb not null default '{}'::jsonb check (jsonb_typeof(cells) = 'object'),
  position text not null default 'a0',
  autonumber bigserial not null,
  created_by uuid,
  updated_by uuid,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (table_id, organization_id)
    references at_tables(id, organization_id) on delete cascade
);

create table at_views (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  table_id uuid not null,
  name text not null check (length(trim(name)) between 1 and 120),
  view_type text not null,
  position text not null default 'a0',
  config jsonb not null default '{}'::jsonb,
  is_personal boolean not null default false,
  is_locked boolean not null default false,
  created_by uuid,
  updated_at timestamptz not null default now(),
  foreign key (table_id, organization_id)
    references at_tables(id, organization_id) on delete cascade
);

create table at_operations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid,
  table_id uuid,
  batch_id uuid not null,
  actor_id uuid,
  op_type text not null,
  entity_type text not null,
  entity_id uuid not null,
  before_json jsonb,
  after_json jsonb,
  created_at timestamptz not null default now()
);

create index at_bases_workspace_idx on at_bases (organization_id, workspace_id, created_at);
create index at_tables_base_position_idx on at_tables (organization_id, base_id, position) where deleted_at is null;
create index at_fields_table_position_idx on at_fields (organization_id, table_id, position);
create index at_records_table_position_idx on at_records (organization_id, table_id, position) where deleted_at is null;
create index at_views_table_position_idx on at_views (organization_id, table_id, position);
create index at_operations_batch_idx on at_operations (organization_id, base_id, batch_id, created_at);

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'at_workspaces', 'at_bases', 'at_tables', 'at_fields', 'at_records', 'at_views', 'at_operations'
  ]
  loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('alter table public.%I force row level security', table_name);
    execute format('create policy %I on public.%I for select using (is_org_member(organization_id))',
      table_name || '_select_member', table_name);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', table_name);
    execute format('grant select on public.%I to authenticated', table_name);
  end loop;
end;
$$;

create function at_log_operation(
  p_org_id uuid,
  p_base_id uuid,
  p_table_id uuid,
  p_batch_id uuid,
  p_op_type text,
  p_entity_type text,
  p_entity_id uuid,
  p_before jsonb,
  p_after jsonb
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into at_operations (
    organization_id, base_id, table_id, batch_id, actor_id, op_type,
    entity_type, entity_id, before_json, after_json
  ) values (
    p_org_id, p_base_id, p_table_id, p_batch_id, auth.uid(), p_op_type,
    p_entity_type, p_entity_id, p_before, p_after
  );
$$;

create function at_apply_image(p_entity_type text, p_entity_id uuid, p_image jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  target_table text;
  update_columns text;
begin
  if p_entity_type not in ('at_workspaces', 'at_bases', 'at_tables', 'at_fields', 'at_records', 'at_views') then
    raise exception 'INVALID_OPERATION_ENTITY' using errcode = '22023';
  end if;
  target_table := p_entity_type;
  if p_image is null then
    execute format('delete from public.%I where id = $1', target_table) using p_entity_id;
    return;
  end if;
  select string_agg(format('%1$I = source.%1$I', a.attname), ', ')
    into update_columns
  from pg_attribute a
  where a.attrelid = format('public.%I', target_table)::regclass
    and a.attnum > 0 and not a.attisdropped and a.attname <> 'id';
  execute format(
    'update public.%I as target set %s from jsonb_populate_record(null::public.%I, $1) as source where target.id = $2',
    target_table, update_columns, target_table
  ) using p_image, p_entity_id;
  if not found then
    execute format(
      'insert into public.%I select * from jsonb_populate_record(null::public.%I, $1)',
      target_table, target_table
    ) using p_image;
  end if;
end;
$$;

create function get_at_workspace_snapshot(p_org_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not has_min_role(p_org_id, 'viewer') then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'workspaces', coalesce((select jsonb_agg(to_jsonb(w) order by w.created_at) from at_workspaces w where w.organization_id = p_org_id), '[]'::jsonb),
    'bases', coalesce((select jsonb_agg(to_jsonb(b) order by b.created_at) from at_bases b where b.organization_id = p_org_id), '[]'::jsonb),
    'tables', coalesce((select jsonb_agg(to_jsonb(t) order by t.position) from at_tables t where t.organization_id = p_org_id and t.deleted_at is null), '[]'::jsonb),
    'fields', coalesce((select jsonb_agg(to_jsonb(f) order by f.position) from at_fields f where f.organization_id = p_org_id), '[]'::jsonb),
    'records', coalesce((select jsonb_agg(to_jsonb(r) order by r.position) from at_records r where r.organization_id = p_org_id and r.deleted_at is null), '[]'::jsonb),
    'views', coalesce((select jsonb_agg(to_jsonb(v) order by v.position) from at_views v where v.organization_id = p_org_id), '[]'::jsonb)
  );
end;
$$;

create function create_at_workspace(p_org_id uuid, p_name text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  result_id uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  insert into at_workspaces (organization_id, name, created_by)
  values (p_org_id, trim(p_name), auth.uid()) returning id into result_id;
  perform at_log_operation(p_org_id, null, null, gen_random_uuid(), 'create', 'at_workspaces', result_id, null,
    (select to_jsonb(w) from at_workspaces w where w.id = result_id));
  return result_id;
end;
$$;

create function update_at_workspace(p_org_id uuid, p_workspace_id uuid, p_name text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  before_row jsonb;
  after_row jsonb;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(w) into before_row from at_workspaces w where w.id = p_workspace_id and w.organization_id = p_org_id for update;
  if before_row is null then raise exception 'WORKSPACE_NOT_FOUND' using errcode = 'P0002'; end if;
  update at_workspaces set name = trim(p_name) where id = p_workspace_id and organization_id = p_org_id;
  select to_jsonb(w) into after_row from at_workspaces w where w.id = p_workspace_id;
  perform at_log_operation(p_org_id, null, null, gen_random_uuid(), 'update', 'at_workspaces', p_workspace_id, before_row, after_row);
  return p_workspace_id;
end;
$$;

create function delete_at_workspace(p_org_id uuid, p_workspace_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  before_row jsonb;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(w) into before_row from at_workspaces w where w.id = p_workspace_id and w.organization_id = p_org_id for update;
  if before_row is null then raise exception 'WORKSPACE_NOT_FOUND' using errcode = 'P0002'; end if;
  if exists (select 1 from at_bases where workspace_id = p_workspace_id) then
    raise exception 'WORKSPACE_NOT_EMPTY' using errcode = '23503';
  end if;
  delete from at_workspaces where id = p_workspace_id and organization_id = p_org_id;
  perform at_log_operation(p_org_id, null, null, gen_random_uuid(), 'delete', 'at_workspaces', p_workspace_id, before_row, null);
  return p_workspace_id;
end;
$$;

create function create_at_base(
  p_org_id uuid, p_workspace_id uuid, p_name text,
  p_icon text default 'grid', p_color text default '#00d4ff', p_default_currency text default 'SAR'
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  result_id uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if not exists (select 1 from at_workspaces where id = p_workspace_id and organization_id = p_org_id) then
    raise exception 'WORKSPACE_NOT_FOUND' using errcode = 'P0002';
  end if;
  insert into at_bases (organization_id, workspace_id, name, icon, color, default_currency, created_by)
  values (p_org_id, p_workspace_id, trim(p_name), p_icon, p_color, p_default_currency, auth.uid())
  returning id into result_id;
  perform at_log_operation(p_org_id, result_id, null, gen_random_uuid(), 'create', 'at_bases', result_id, null,
    (select to_jsonb(b) from at_bases b where b.id = result_id));
  return result_id;
end;
$$;

create function update_at_base(
  p_org_id uuid, p_base_id uuid, p_name text, p_icon text, p_color text, p_default_currency text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare before_row jsonb; after_row jsonb;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(b) into before_row from at_bases b where b.id = p_base_id and b.organization_id = p_org_id for update;
  if before_row is null then raise exception 'BASE_NOT_FOUND' using errcode = 'P0002'; end if;
  update at_bases set name = trim(p_name), icon = p_icon, color = p_color,
    default_currency = p_default_currency, updated_at = now()
  where id = p_base_id and organization_id = p_org_id;
  select to_jsonb(b) into after_row from at_bases b where b.id = p_base_id;
  perform at_log_operation(p_org_id, p_base_id, null, gen_random_uuid(), 'update', 'at_bases', p_base_id, before_row, after_row);
  return p_base_id;
end;
$$;

create function delete_at_base(p_org_id uuid, p_base_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare before_row jsonb;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(b) into before_row from at_bases b where b.id = p_base_id and b.organization_id = p_org_id for update;
  if before_row is null then raise exception 'BASE_NOT_FOUND' using errcode = 'P0002'; end if;
  if exists (select 1 from at_tables where base_id = p_base_id) then raise exception 'BASE_NOT_EMPTY' using errcode = '23503'; end if;
  delete from at_bases where id = p_base_id and organization_id = p_org_id;
  perform at_log_operation(p_org_id, p_base_id, null, gen_random_uuid(), 'delete', 'at_bases', p_base_id, before_row, null);
  return p_base_id;
end;
$$;

create function create_at_table(
  p_org_id uuid, p_base_id uuid, p_name text, p_position text default 'a0', p_batch_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare result_id uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if not exists (select 1 from at_bases where id = p_base_id and organization_id = p_org_id) then raise exception 'BASE_NOT_FOUND' using errcode = 'P0002'; end if;
  insert into at_tables (organization_id, base_id, name, position) values (p_org_id, p_base_id, trim(p_name), p_position) returning id into result_id;
  perform at_log_operation(p_org_id, p_base_id, result_id, coalesce(p_batch_id, gen_random_uuid()), 'create', 'at_tables', result_id, null,
    (select to_jsonb(t) from at_tables t where t.id = result_id));
  return result_id;
end;
$$;

create function update_at_table(
  p_org_id uuid, p_table_id uuid, p_name text, p_description text, p_position text, p_is_hidden boolean, p_batch_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare before_row jsonb; after_row jsonb; base_key uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(t), t.base_id into before_row, base_key from at_tables t where t.id = p_table_id and t.organization_id = p_org_id and t.deleted_at is null for update;
  if before_row is null then raise exception 'TABLE_NOT_FOUND' using errcode = 'P0002'; end if;
  update at_tables set name = trim(p_name), description = p_description, position = p_position, is_hidden = p_is_hidden, updated_at = now()
  where id = p_table_id and organization_id = p_org_id;
  select to_jsonb(t) into after_row from at_tables t where t.id = p_table_id;
  perform at_log_operation(p_org_id, base_key, p_table_id, coalesce(p_batch_id, gen_random_uuid()), 'update', 'at_tables', p_table_id, before_row, after_row);
  return p_table_id;
end;
$$;

create function delete_at_table(p_org_id uuid, p_table_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare before_row jsonb; after_row jsonb; base_key uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(t), t.base_id into before_row, base_key from at_tables t where t.id = p_table_id and t.organization_id = p_org_id and t.deleted_at is null for update;
  if before_row is null then raise exception 'TABLE_NOT_FOUND' using errcode = 'P0002'; end if;
  update at_tables set deleted_at = now(), updated_at = now() where id = p_table_id and organization_id = p_org_id;
  select to_jsonb(t) into after_row from at_tables t where t.id = p_table_id;
  perform at_log_operation(p_org_id, base_key, p_table_id, gen_random_uuid(), 'delete', 'at_tables', p_table_id, before_row, after_row);
  return p_table_id;
end;
$$;

create function restore_at_table(p_org_id uuid, p_table_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare before_row jsonb; after_row jsonb; base_key uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(t), t.base_id into before_row, base_key from at_tables t where t.id = p_table_id and t.organization_id = p_org_id and t.deleted_at is not null for update;
  if before_row is null then raise exception 'TABLE_NOT_FOUND' using errcode = 'P0002'; end if;
  update at_tables set deleted_at = null, updated_at = now() where id = p_table_id and organization_id = p_org_id;
  select to_jsonb(t) into after_row from at_tables t where t.id = p_table_id;
  perform at_log_operation(p_org_id, base_key, p_table_id, gen_random_uuid(), 'restore', 'at_tables', p_table_id, before_row, after_row);
  return p_table_id;
end;
$$;

create function create_at_field(
  p_org_id uuid, p_table_id uuid, p_name text, p_field_type text,
  p_options jsonb default '{}'::jsonb, p_default_value jsonb default null,
  p_is_primary boolean default false, p_position text default 'a0', p_description text default null, p_batch_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare result_id uuid; base_key uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select base_id into base_key from at_tables where id = p_table_id and organization_id = p_org_id and deleted_at is null;
  if base_key is null then raise exception 'TABLE_NOT_FOUND' using errcode = 'P0002'; end if;
  if p_is_primary then update at_fields set is_primary = false, updated_at = now() where table_id = p_table_id and organization_id = p_org_id and is_primary; end if;
  insert into at_fields (organization_id, table_id, name, description, field_type, options, default_value, is_primary, position)
  values (p_org_id, p_table_id, trim(p_name), p_description, p_field_type, coalesce(p_options, '{}'::jsonb), p_default_value, p_is_primary, p_position)
  returning id into result_id;
  perform at_log_operation(p_org_id, base_key, p_table_id, coalesce(p_batch_id, gen_random_uuid()), 'create', 'at_fields', result_id, null,
    (select to_jsonb(f) from at_fields f where f.id = result_id));
  return result_id;
end;
$$;

create function update_at_field(
  p_org_id uuid, p_field_id uuid, p_name text, p_description text, p_field_type text,
  p_options jsonb, p_default_value jsonb, p_is_primary boolean, p_position text, p_batch_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare before_row jsonb; after_row jsonb; table_key uuid; base_key uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(f), f.table_id, t.base_id into before_row, table_key, base_key
  from at_fields f join at_tables t on t.id = f.table_id and t.organization_id = f.organization_id
  where f.id = p_field_id and f.organization_id = p_org_id and t.deleted_at is null for update of f;
  if before_row is null then raise exception 'FIELD_NOT_FOUND' using errcode = 'P0002'; end if;
  if p_is_primary then update at_fields set is_primary = false where table_id = table_key and organization_id = p_org_id and is_primary and id <> p_field_id; end if;
  update at_fields set name = trim(p_name), description = p_description, field_type = p_field_type,
    options = coalesce(p_options, '{}'::jsonb), default_value = p_default_value,
    is_primary = p_is_primary, position = p_position, updated_at = now()
  where id = p_field_id and organization_id = p_org_id;
  select to_jsonb(f) into after_row from at_fields f where f.id = p_field_id;
  perform at_log_operation(p_org_id, base_key, table_key, coalesce(p_batch_id, gen_random_uuid()), 'update', 'at_fields', p_field_id, before_row, after_row);
  return p_field_id;
end;
$$;

create function delete_at_field(p_org_id uuid, p_field_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare before_row jsonb; table_key uuid; base_key uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(f), f.table_id, t.base_id into before_row, table_key, base_key
  from at_fields f join at_tables t on t.id = f.table_id and t.organization_id = f.organization_id
  where f.id = p_field_id and f.organization_id = p_org_id and t.deleted_at is null for update of f;
  if before_row is null then raise exception 'FIELD_NOT_FOUND' using errcode = 'P0002'; end if;
  delete from at_fields where id = p_field_id and organization_id = p_org_id;
  perform at_log_operation(p_org_id, base_key, table_key, gen_random_uuid(), 'delete', 'at_fields', p_field_id, before_row, null);
  return p_field_id;
end;
$$;

create function create_at_record(p_org_id uuid, p_table_id uuid, p_cells jsonb default '{}'::jsonb, p_position text default 'a0', p_batch_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare result_id uuid; base_key uuid; after_row jsonb;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if jsonb_typeof(coalesce(p_cells, '{}'::jsonb)) <> 'object' then raise exception 'INVALID_CELLS' using errcode = '22023'; end if;
  select base_id into base_key from at_tables where id = p_table_id and organization_id = p_org_id and deleted_at is null;
  if base_key is null then raise exception 'TABLE_NOT_FOUND' using errcode = 'P0002'; end if;
  if exists (
    select 1 from jsonb_object_keys(coalesce(p_cells, '{}'::jsonb)) as keys(field_id)
    where not exists (select 1 from at_fields f where f.id::text = keys.field_id and f.table_id = p_table_id and f.organization_id = p_org_id)
  ) then raise exception 'UNKNOWN_FIELD_ID' using errcode = '22023'; end if;
  insert into at_records (organization_id, table_id, cells, position, created_by, updated_by)
  values (p_org_id, p_table_id, coalesce(p_cells, '{}'::jsonb), p_position, auth.uid(), auth.uid()) returning id into result_id;
  select to_jsonb(r) into after_row from at_records r where r.id = result_id;
  perform at_log_operation(p_org_id, base_key, p_table_id, coalesce(p_batch_id, gen_random_uuid()), 'create', 'at_records', result_id, null, after_row);
  return result_id;
end;
$$;

create function patch_at_record_cells(p_org_id uuid, p_record_id uuid, p_patch jsonb, p_batch_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare before_row jsonb; after_row jsonb; base_key uuid; table_key uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if jsonb_typeof(p_patch) <> 'object' then raise exception 'INVALID_CELLS' using errcode = '22023'; end if;
  select to_jsonb(r), r.table_id, t.base_id into before_row, table_key, base_key
  from at_records r join at_tables t on t.id = r.table_id and t.organization_id = r.organization_id
  where r.id = p_record_id and r.organization_id = p_org_id and r.deleted_at is null and t.deleted_at is null for update of r;
  if before_row is null then raise exception 'RECORD_NOT_FOUND' using errcode = 'P0002'; end if;
  if exists (
    select 1 from jsonb_object_keys(p_patch) as keys(field_id)
    where not exists (select 1 from at_fields f where f.id::text = keys.field_id and f.table_id = table_key and f.organization_id = p_org_id)
  ) then raise exception 'UNKNOWN_FIELD_ID' using errcode = '22023'; end if;
  update at_records set cells = cells || p_patch, updated_by = auth.uid(), updated_at = now()
  where id = p_record_id and organization_id = p_org_id;
  select to_jsonb(r) into after_row from at_records r where r.id = p_record_id;
  perform at_log_operation(p_org_id, base_key, table_key, coalesce(p_batch_id, gen_random_uuid()), 'patch', 'at_records', p_record_id, before_row, after_row);
  return p_record_id;
end;
$$;

create function delete_at_record(p_org_id uuid, p_record_id uuid, p_batch_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare before_row jsonb; after_row jsonb; base_key uuid; table_key uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(r), r.table_id, t.base_id into before_row, table_key, base_key
  from at_records r join at_tables t on t.id = r.table_id and t.organization_id = r.organization_id
  where r.id = p_record_id and r.organization_id = p_org_id and r.deleted_at is null for update of r;
  if before_row is null then raise exception 'RECORD_NOT_FOUND' using errcode = 'P0002'; end if;
  update at_records set deleted_at = now(), updated_by = auth.uid(), updated_at = now() where id = p_record_id;
  select to_jsonb(r) into after_row from at_records r where r.id = p_record_id;
  perform at_log_operation(p_org_id, base_key, table_key, coalesce(p_batch_id, gen_random_uuid()), 'delete', 'at_records', p_record_id, before_row, after_row);
  return p_record_id;
end;
$$;

create function restore_at_record(p_org_id uuid, p_record_id uuid, p_batch_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare before_row jsonb; after_row jsonb; base_key uuid; table_key uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(r), r.table_id, t.base_id into before_row, table_key, base_key
  from at_records r join at_tables t on t.id = r.table_id and t.organization_id = r.organization_id
  where r.id = p_record_id and r.organization_id = p_org_id and r.deleted_at is not null and t.deleted_at is null for update of r;
  if before_row is null then raise exception 'RECORD_NOT_FOUND' using errcode = 'P0002'; end if;
  update at_records set deleted_at = null, updated_by = auth.uid(), updated_at = now() where id = p_record_id;
  select to_jsonb(r) into after_row from at_records r where r.id = p_record_id;
  perform at_log_operation(p_org_id, base_key, table_key, coalesce(p_batch_id, gen_random_uuid()), 'restore', 'at_records', p_record_id, before_row, after_row);
  return p_record_id;
end;
$$;

create function create_at_view(
  p_org_id uuid, p_table_id uuid, p_name text, p_view_type text,
  p_config jsonb default '{}'::jsonb, p_position text default 'a0',
  p_is_personal boolean default false, p_is_locked boolean default false, p_batch_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare result_id uuid; base_key uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select base_id into base_key from at_tables where id = p_table_id and organization_id = p_org_id and deleted_at is null;
  if base_key is null then raise exception 'TABLE_NOT_FOUND' using errcode = 'P0002'; end if;
  insert into at_views (organization_id, table_id, name, view_type, config, position, is_personal, is_locked, created_by)
  values (p_org_id, p_table_id, trim(p_name), p_view_type, coalesce(p_config, '{}'::jsonb), p_position, p_is_personal, p_is_locked, auth.uid())
  returning id into result_id;
  perform at_log_operation(p_org_id, base_key, p_table_id, coalesce(p_batch_id, gen_random_uuid()), 'create', 'at_views', result_id, null,
    (select to_jsonb(v) from at_views v where v.id = result_id));
  return result_id;
end;
$$;

create function update_at_view(
  p_org_id uuid, p_view_id uuid, p_name text, p_view_type text, p_config jsonb,
  p_position text, p_is_personal boolean, p_is_locked boolean, p_batch_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare before_row jsonb; after_row jsonb; table_key uuid; base_key uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(v), v.table_id, t.base_id into before_row, table_key, base_key
  from at_views v join at_tables t on t.id = v.table_id and t.organization_id = v.organization_id
  where v.id = p_view_id and v.organization_id = p_org_id and t.deleted_at is null for update of v;
  if before_row is null then raise exception 'VIEW_NOT_FOUND' using errcode = 'P0002'; end if;
  update at_views set name = trim(p_name), view_type = p_view_type, config = coalesce(p_config, '{}'::jsonb),
    position = p_position, is_personal = p_is_personal, is_locked = p_is_locked, updated_at = now()
  where id = p_view_id and organization_id = p_org_id;
  select to_jsonb(v) into after_row from at_views v where v.id = p_view_id;
  perform at_log_operation(p_org_id, base_key, table_key, coalesce(p_batch_id, gen_random_uuid()), 'update', 'at_views', p_view_id, before_row, after_row);
  return p_view_id;
end;
$$;

create function delete_at_view(p_org_id uuid, p_view_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare before_row jsonb; table_key uuid; base_key uuid;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(v), v.table_id, t.base_id into before_row, table_key, base_key
  from at_views v join at_tables t on t.id = v.table_id and t.organization_id = v.organization_id
  where v.id = p_view_id and v.organization_id = p_org_id and t.deleted_at is null for update of v;
  if before_row is null then raise exception 'VIEW_NOT_FOUND' using errcode = 'P0002'; end if;
  delete from at_views where id = p_view_id and organization_id = p_org_id;
  perform at_log_operation(p_org_id, base_key, table_key, gen_random_uuid(), 'delete', 'at_views', p_view_id, before_row, null);
  return p_view_id;
end;
$$;

create function undo_at_operation_batch(p_org_id uuid, p_base_id uuid, p_batch_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare op record; batch_time timestamptz; undo_batch uuid := gen_random_uuid();
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select max(created_at) into batch_time from at_operations
  where organization_id = p_org_id and base_id = p_base_id and batch_id = p_batch_id and entity_type <> 'operation_batch';
  if batch_time is null then raise exception 'OPERATION_BATCH_NOT_FOUND' using errcode = 'P0002'; end if;
  if exists (
    select 1 from at_operations o where o.organization_id = p_org_id and o.base_id = p_base_id
      and o.entity_type <> 'operation_batch' and o.created_at > batch_time
  ) then raise exception 'OPERATION_BATCH_NOT_LATEST' using errcode = '55000'; end if;
  if exists (
    select 1 from at_operations o where o.organization_id = p_org_id and o.base_id = p_base_id
      and o.entity_type = 'operation_batch' and o.entity_id = p_batch_id and o.op_type = 'undo'
      and not exists (select 1 from at_operations r where r.organization_id = p_org_id and r.entity_type = 'operation_batch'
        and r.entity_id = p_batch_id and r.op_type = 'redo' and r.created_at > o.created_at)
  ) then raise exception 'OPERATION_BATCH_ALREADY_UNDONE' using errcode = '55000'; end if;
  for op in
    select * from at_operations
    where organization_id = p_org_id and base_id = p_base_id and batch_id = p_batch_id and entity_type <> 'operation_batch'
    order by created_at desc, id desc
  loop
    perform at_apply_image(op.entity_type, op.entity_id, op.before_json);
  end loop;
  perform at_log_operation(p_org_id, p_base_id, null, undo_batch, 'undo', 'operation_batch', p_batch_id, null,
    jsonb_build_object('batchId', p_batch_id, 'createdAt', now()));
  return undo_batch;
end;
$$;

create function redo_at_operation_batch(p_org_id uuid, p_base_id uuid, p_batch_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare op record; redo_batch uuid := gen_random_uuid(); undo_time timestamptz;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select max(created_at) into undo_time from at_operations
  where organization_id = p_org_id and base_id = p_base_id and entity_type = 'operation_batch'
    and entity_id = p_batch_id and op_type = 'undo';
  if undo_time is null or exists (
    select 1 from at_operations r where r.organization_id = p_org_id and r.base_id = p_base_id
      and r.entity_type = 'operation_batch' and r.entity_id = p_batch_id and r.op_type = 'redo' and r.created_at > undo_time
  ) then raise exception 'OPERATION_BATCH_NOT_UNDONE' using errcode = '55000'; end if;
  if exists (
    select 1 from at_operations o where o.organization_id = p_org_id and o.base_id = p_base_id
      and o.entity_type <> 'operation_batch' and o.created_at > undo_time
  ) then raise exception 'OPERATION_BATCH_NOT_LATEST' using errcode = '55000'; end if;
  for op in
    select * from at_operations
    where organization_id = p_org_id and base_id = p_base_id and batch_id = p_batch_id and entity_type <> 'operation_batch'
    order by created_at, id
  loop
    perform at_apply_image(op.entity_type, op.entity_id, op.after_json);
  end loop;
  perform at_log_operation(p_org_id, p_base_id, null, redo_batch, 'redo', 'operation_batch', p_batch_id, null,
    jsonb_build_object('batchId', p_batch_id, 'createdAt', now()));
  return redo_batch;
end;
$$;

create function reject_at_operation_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'AT_OPERATIONS_IMMUTABLE' using errcode = '55000';
end;
$$;

create trigger at_operations_immutable
before update or delete on at_operations
for each row execute function reject_at_operation_mutation();

revoke all on function at_log_operation(uuid, uuid, uuid, uuid, text, text, uuid, jsonb, jsonb) from public, anon, authenticated, service_role;
revoke all on function at_apply_image(text, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function reject_at_operation_mutation() from public, anon, authenticated, service_role;

revoke all on function get_at_workspace_snapshot(uuid) from public, anon;
revoke all on function create_at_workspace(uuid, text) from public, anon;
revoke all on function update_at_workspace(uuid, uuid, text) from public, anon;
revoke all on function delete_at_workspace(uuid, uuid) from public, anon;
revoke all on function create_at_base(uuid, uuid, text, text, text, text) from public, anon;
revoke all on function update_at_base(uuid, uuid, text, text, text, text) from public, anon;
revoke all on function delete_at_base(uuid, uuid) from public, anon;
revoke all on function create_at_table(uuid, uuid, text, text, uuid) from public, anon;
revoke all on function update_at_table(uuid, uuid, text, text, text, boolean, uuid) from public, anon;
revoke all on function delete_at_table(uuid, uuid) from public, anon;
revoke all on function restore_at_table(uuid, uuid) from public, anon;
revoke all on function create_at_field(uuid, uuid, text, text, jsonb, jsonb, boolean, text, text, uuid) from public, anon;
revoke all on function update_at_field(uuid, uuid, text, text, text, jsonb, jsonb, boolean, text, uuid) from public, anon;
revoke all on function delete_at_field(uuid, uuid) from public, anon;
revoke all on function create_at_record(uuid, uuid, jsonb, text, uuid) from public, anon;
revoke all on function patch_at_record_cells(uuid, uuid, jsonb, uuid) from public, anon;
revoke all on function delete_at_record(uuid, uuid, uuid) from public, anon;
revoke all on function restore_at_record(uuid, uuid, uuid) from public, anon;
revoke all on function create_at_view(uuid, uuid, text, text, jsonb, text, boolean, boolean, uuid) from public, anon;
revoke all on function update_at_view(uuid, uuid, text, text, jsonb, text, boolean, boolean, uuid) from public, anon;
revoke all on function delete_at_view(uuid, uuid) from public, anon;
revoke all on function undo_at_operation_batch(uuid, uuid, uuid) from public, anon;
revoke all on function redo_at_operation_batch(uuid, uuid, uuid) from public, anon;

grant execute on function get_at_workspace_snapshot(uuid) to authenticated, service_role;
grant execute on function create_at_workspace(uuid, text) to authenticated, service_role;
grant execute on function update_at_workspace(uuid, uuid, text) to authenticated, service_role;
grant execute on function delete_at_workspace(uuid, uuid) to authenticated, service_role;
grant execute on function create_at_base(uuid, uuid, text, text, text, text) to authenticated, service_role;
grant execute on function update_at_base(uuid, uuid, text, text, text, text) to authenticated, service_role;
grant execute on function delete_at_base(uuid, uuid) to authenticated, service_role;
grant execute on function create_at_table(uuid, uuid, text, text, uuid) to authenticated, service_role;
grant execute on function update_at_table(uuid, uuid, text, text, text, boolean, uuid) to authenticated, service_role;
grant execute on function delete_at_table(uuid, uuid) to authenticated, service_role;
grant execute on function restore_at_table(uuid, uuid) to authenticated, service_role;
grant execute on function create_at_field(uuid, uuid, text, text, jsonb, jsonb, boolean, text, text, uuid) to authenticated, service_role;
grant execute on function update_at_field(uuid, uuid, text, text, text, jsonb, jsonb, boolean, text, uuid) to authenticated, service_role;
grant execute on function delete_at_field(uuid, uuid) to authenticated, service_role;
grant execute on function create_at_record(uuid, uuid, jsonb, text, uuid) to authenticated, service_role;
grant execute on function patch_at_record_cells(uuid, uuid, jsonb, uuid) to authenticated, service_role;
grant execute on function delete_at_record(uuid, uuid, uuid) to authenticated, service_role;
grant execute on function restore_at_record(uuid, uuid, uuid) to authenticated, service_role;
grant execute on function create_at_view(uuid, uuid, text, text, jsonb, text, boolean, boolean, uuid) to authenticated, service_role;
grant execute on function update_at_view(uuid, uuid, text, text, jsonb, text, boolean, boolean, uuid) to authenticated, service_role;
grant execute on function delete_at_view(uuid, uuid) to authenticated, service_role;
grant execute on function undo_at_operation_batch(uuid, uuid, uuid) to authenticated, service_role;
grant execute on function redo_at_operation_batch(uuid, uuid, uuid) to authenticated, service_role;
