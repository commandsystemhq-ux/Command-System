create or replace function create_at_table(
  p_org_id uuid, p_base_id uuid, p_name text, p_position text default 'a0', p_batch_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  result_id uuid;
  primary_field_id uuid;
  batch_key uuid := coalesce(p_batch_id, gen_random_uuid());
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  if not exists (select 1 from at_bases where id = p_base_id and organization_id = p_org_id) then
    raise exception 'BASE_NOT_FOUND' using errcode = 'P0002';
  end if;

  insert into at_tables (organization_id, base_id, name, position)
  values (p_org_id, p_base_id, trim(p_name), p_position)
  returning id into result_id;

  insert into at_fields (organization_id, table_id, name, field_type, is_primary, position)
  values (p_org_id, result_id, 'الاسم', 'single_line_text', true, 'a0')
  returning id into primary_field_id;

  perform at_log_operation(
    p_org_id, p_base_id, result_id, batch_key, 'create', 'at_tables', result_id, null,
    (select to_jsonb(t) from at_tables t where t.id = result_id)
  );
  perform at_log_operation(
    p_org_id, p_base_id, result_id, batch_key, 'create', 'at_fields', primary_field_id, null,
    (select to_jsonb(f) from at_fields f where f.id = primary_field_id)
  );
  return result_id;
end;
$$;

create or replace function create_at_field(
  p_org_id uuid, p_table_id uuid, p_name text, p_field_type text,
  p_options jsonb default '{}'::jsonb, p_default_value jsonb default null,
  p_is_primary boolean default false, p_position text default 'a0', p_description text default null, p_batch_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  result_id uuid;
  base_key uuid;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select base_id into base_key
  from at_tables
  where id = p_table_id and organization_id = p_org_id and deleted_at is null;
  if base_key is null then raise exception 'TABLE_NOT_FOUND' using errcode = 'P0002'; end if;
  if p_is_primary and exists (
    select 1 from at_fields where table_id = p_table_id and organization_id = p_org_id and is_primary
  ) then
    raise exception 'PRIMARY_FIELD_EXISTS' using errcode = '23505';
  end if;

  insert into at_fields (organization_id, table_id, name, description, field_type, options, default_value, is_primary, position)
  values (
    p_org_id, p_table_id, trim(p_name), p_description, p_field_type,
    coalesce(p_options, '{}'::jsonb), p_default_value, p_is_primary, p_position
  )
  returning id into result_id;
  perform at_log_operation(
    p_org_id, base_key, p_table_id, coalesce(p_batch_id, gen_random_uuid()), 'create', 'at_fields', result_id, null,
    (select to_jsonb(f) from at_fields f where f.id = result_id)
  );
  return result_id;
end;
$$;

create or replace function update_at_field(
  p_org_id uuid, p_field_id uuid, p_name text, p_description text, p_field_type text,
  p_options jsonb, p_default_value jsonb, p_is_primary boolean, p_position text, p_batch_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  before_row jsonb;
  after_row jsonb;
  table_key uuid;
  base_key uuid;
  field_is_primary boolean;
  current_position text;
begin
  if not has_min_role(p_org_id, 'agent') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(f), f.table_id, t.base_id, f.is_primary, f.position
  into before_row, table_key, base_key, field_is_primary, current_position
  from at_fields f
  join at_tables t on t.id = f.table_id and t.organization_id = f.organization_id
  where f.id = p_field_id and f.organization_id = p_org_id and t.deleted_at is null
  for update of f;
  if before_row is null then raise exception 'FIELD_NOT_FOUND' using errcode = 'P0002'; end if;

  if field_is_primary and not p_is_primary then
    raise exception 'PRIMARY_FIELD_CANNOT_BE_DEMOTED' using errcode = '23514';
  end if;
  if field_is_primary and p_position is distinct from current_position then
    raise exception 'PRIMARY_FIELD_CANNOT_BE_MOVED' using errcode = '23514';
  end if;
  if not field_is_primary and p_is_primary and exists (
    select 1 from at_fields where table_id = table_key and organization_id = p_org_id and is_primary
  ) then
    raise exception 'PRIMARY_FIELD_EXISTS' using errcode = '23505';
  end if;

  update at_fields
  set name = trim(p_name), description = p_description, field_type = p_field_type,
      options = coalesce(p_options, '{}'::jsonb), default_value = p_default_value,
      is_primary = p_is_primary, position = p_position, updated_at = now()
  where id = p_field_id and organization_id = p_org_id;
  select to_jsonb(f) into after_row from at_fields f where f.id = p_field_id;
  perform at_log_operation(
    p_org_id, base_key, table_key, coalesce(p_batch_id, gen_random_uuid()), 'update', 'at_fields', p_field_id, before_row, after_row
  );
  return p_field_id;
end;
$$;

create or replace function delete_at_field(p_org_id uuid, p_field_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  before_row jsonb;
  table_key uuid;
  base_key uuid;
  field_is_primary boolean;
begin
  if not has_min_role(p_org_id, 'manager') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select to_jsonb(f), f.table_id, t.base_id, f.is_primary
  into before_row, table_key, base_key, field_is_primary
  from at_fields f
  join at_tables t on t.id = f.table_id and t.organization_id = f.organization_id
  where f.id = p_field_id and f.organization_id = p_org_id and t.deleted_at is null
  for update of f;
  if before_row is null then raise exception 'FIELD_NOT_FOUND' using errcode = 'P0002'; end if;
  if field_is_primary then raise exception 'PRIMARY_FIELD_CANNOT_BE_DELETED' using errcode = '23514'; end if;

  delete from at_fields where id = p_field_id and organization_id = p_org_id;
  perform at_log_operation(p_org_id, base_key, table_key, gen_random_uuid(), 'delete', 'at_fields', p_field_id, before_row, null);
  return p_field_id;
end;
$$;

create or replace function at_protect_primary_field_visibility()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  primary_field_id text;
begin
  select id::text into primary_field_id
  from at_fields
  where table_id = new.table_id and organization_id = new.organization_id and is_primary
  limit 1;

  if primary_field_id is not null and (
    coalesce(new.config->'hiddenFieldIds', '[]'::jsonb) @> jsonb_build_array(primary_field_id)
    or coalesce(new.config->'hiddenFields', '[]'::jsonb) @> jsonb_build_array(primary_field_id)
  ) then
    raise exception 'PRIMARY_FIELD_CANNOT_BE_HIDDEN' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger at_views_protect_primary_field_visibility
before insert or update of config, table_id, organization_id on at_views
for each row execute function at_protect_primary_field_visibility();

revoke all on function create_at_table(uuid, uuid, text, text, uuid) from public, anon;
revoke all on function create_at_field(uuid, uuid, text, text, jsonb, jsonb, boolean, text, text, uuid) from public, anon;
revoke all on function update_at_field(uuid, uuid, text, text, text, jsonb, jsonb, boolean, text, uuid) from public, anon;
revoke all on function delete_at_field(uuid, uuid) from public, anon;
revoke all on function at_protect_primary_field_visibility() from public, anon, authenticated, service_role;

grant execute on function create_at_table(uuid, uuid, text, text, uuid) to authenticated, service_role;
grant execute on function create_at_field(uuid, uuid, text, text, jsonb, jsonb, boolean, text, text, uuid) to authenticated, service_role;
grant execute on function update_at_field(uuid, uuid, text, text, text, jsonb, jsonb, boolean, text, uuid) to authenticated, service_role;
grant execute on function delete_at_field(uuid, uuid) to authenticated, service_role;
