create function set_at_record_links(
  p_org_id uuid,
  p_record_id uuid,
  p_field_id uuid,
  p_linked_record_ids jsonb,
  p_batch_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  source_record at_records%rowtype;
  linked_record at_records%rowtype;
  source_field at_fields%rowtype;
  inverse_field at_fields%rowtype;
  target_table_id uuid;
  inverse_field_id uuid;
  source_allow_many boolean;
  inverse_allow_many boolean;
  old_value jsonb;
  inverse_value jsonb;
  source_value jsonb;
  inverse_result jsonb;
  old_ids uuid[] := '{}';
  new_ids uuid[] := '{}';
  inverse_ids uuid[] := '{}';
  record_id uuid;
  before_row jsonb;
  after_row jsonb;
  base_key uuid;
  batch_key uuid := coalesce(p_batch_id, gen_random_uuid());
begin
  if not has_min_role(p_org_id, 'agent') then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  if jsonb_typeof(p_linked_record_ids) <> 'array'
    or jsonb_array_length(p_linked_record_ids) > 250 then
    raise exception 'INVALID_LINKED_RECORDS' using errcode = '22023';
  end if;

  select r.* into source_record
  from at_records r
  join at_tables t on t.id = r.table_id and t.organization_id = r.organization_id
  where r.id = p_record_id and r.organization_id = p_org_id
    and r.deleted_at is null and t.deleted_at is null
  for update of r;
  if source_record.id is null then
    raise exception 'RECORD_NOT_FOUND' using errcode = 'P0002';
  end if;
  select f.* into source_field
  from at_fields f
  where f.id = p_field_id and f.organization_id = p_org_id
    and f.table_id = source_record.table_id and f.field_type = 'linked_record';
  if source_field.id is null then
    raise exception 'LINK_FIELD_NOT_FOUND' using errcode = 'P0002';
  end if;
  if coalesce(source_field.options->>'linkedTableId', '') !~* '^[0-9a-f-]{36}$' then
    raise exception 'LINK_TARGET_TABLE_INVALID' using errcode = '22023';
  end if;
  target_table_id := (source_field.options->>'linkedTableId')::uuid;
  source_allow_many := coalesce((source_field.options->>'allowMany')::boolean, true);
  select t.base_id into base_key
  from at_tables t
  where t.id = source_record.table_id and t.organization_id = p_org_id;
  if not exists (
    select 1 from at_tables t where t.id = target_table_id
      and t.organization_id = p_org_id and t.base_id = base_key and t.deleted_at is null
  ) then
    raise exception 'LINK_TARGET_TABLE_INVALID' using errcode = '22023';
  end if;

  if exists (
    select 1 from jsonb_array_elements_text(p_linked_record_ids) ids(value)
    group by ids.value having count(*) > 1
  ) then
    raise exception 'DUPLICATE_LINK_TARGET' using errcode = '22023';
  end if;
  select coalesce(array_agg(ids.value::uuid order by ids.value), '{}'::uuid[])
  into new_ids
  from jsonb_array_elements_text(p_linked_record_ids) ids(value);
  if not source_allow_many and cardinality(new_ids) > 1 then
    raise exception 'LINK_FIELD_SINGLE_VALUE' using errcode = '22023';
  end if;
  if exists (
    select 1
    from unnest(new_ids) linked_id
    where not exists (
      select 1 from at_records r join at_tables t
        on t.id = r.table_id and t.organization_id = r.organization_id
      where r.id = linked_id and r.organization_id = p_org_id
        and r.table_id = target_table_id and r.deleted_at is null and t.deleted_at is null
    )
  ) then
    raise exception 'LINK_TARGET_RECORD_INVALID' using errcode = '22023';
  end if;

  old_value := source_record.cells->p_field_id::text;
  if jsonb_typeof(old_value) = 'array' then
    select coalesce(array_agg(ids.value::uuid), '{}'::uuid[]) into old_ids
    from jsonb_array_elements_text(old_value) ids(value);
  elsif jsonb_typeof(old_value) = 'string' then
    old_ids := array[(old_value #>> '{}')::uuid];
  end if;

  if nullif(source_field.options->>'inverseFieldId', '') is not null then
    if source_field.options->>'inverseFieldId' !~* '^[0-9a-f-]{36}$' then
      raise exception 'LINK_INVERSE_FIELD_INVALID' using errcode = '22023';
    end if;
    inverse_field_id := (source_field.options->>'inverseFieldId')::uuid;
    select f.* into inverse_field
    from at_fields f
    where f.id = inverse_field_id and f.organization_id = p_org_id
      and f.table_id = target_table_id and f.field_type = 'linked_record'
      and f.options->>'linkedTableId' = source_record.table_id::text;
    if inverse_field.id is null then
      raise exception 'LINK_INVERSE_FIELD_INVALID' using errcode = '22023';
    end if;
    inverse_allow_many := coalesce((inverse_field.options->>'allowMany')::boolean, true);
    if not inverse_allow_many and exists (
      select 1
      from unnest(new_ids) linked_id
      join at_records r on r.id = linked_id and r.organization_id = p_org_id
      where case jsonb_typeof(r.cells->inverse_field_id::text)
        when 'array' then exists (
          select 1 from jsonb_array_elements_text(r.cells->inverse_field_id::text) current_id(value)
          where current_id.value::uuid <> p_record_id
        )
        when 'string' then (r.cells->>inverse_field_id::text)::uuid <> p_record_id
        else false
      end
    ) then
      raise exception 'LINK_TARGET_ALREADY_ASSIGNED' using errcode = '23505';
    end if;
  end if;

  source_value := case
    when source_allow_many then to_jsonb(new_ids)
    when cardinality(new_ids) = 0 then 'null'::jsonb
    else to_jsonb(new_ids[1]::text)
  end;
  before_row := to_jsonb(source_record);
  update at_records
  set cells = jsonb_set(source_record.cells, array[p_field_id::text], source_value, true),
      updated_by = auth.uid(), updated_at = now()
  where id = p_record_id and organization_id = p_org_id;
  select to_jsonb(r) into after_row from at_records r where r.id = p_record_id;
  perform at_log_operation(p_org_id, base_key, source_record.table_id, batch_key,
    'link', 'at_records', p_record_id, before_row, after_row);

  if inverse_field_id is not null then
    for record_id in
      select distinct link_id from unnest(old_ids || new_ids) links(link_id) order by link_id
    loop
      select r.* into linked_record
      from at_records r
      where r.id = record_id and r.organization_id = p_org_id and r.deleted_at is null
      for update;
      if linked_record.id is null then continue; end if;
      inverse_value := linked_record.cells->inverse_field_id::text;
      inverse_ids := '{}'::uuid[];
      if jsonb_typeof(inverse_value) = 'array' then
        select coalesce(array_agg(value::uuid), '{}'::uuid[]) into inverse_ids
        from jsonb_array_elements_text(inverse_value) ids(value);
      elsif jsonb_typeof(inverse_value) = 'string' then
        inverse_ids := array[(inverse_value #>> '{}')::uuid];
      end if;
      inverse_ids := array_remove(inverse_ids, p_record_id);
      if record_id = any(new_ids) then inverse_ids := array_append(inverse_ids, p_record_id); end if;
      if not inverse_allow_many and cardinality(inverse_ids) > 1 then
        raise exception 'LINK_INVERSE_SINGLE_VALUE' using errcode = '23505';
      end if;
      inverse_result := case
        when inverse_allow_many then to_jsonb(inverse_ids)
        when cardinality(inverse_ids) = 0 then 'null'::jsonb
        else to_jsonb(inverse_ids[1]::text)
      end;
      if inverse_value is distinct from inverse_result then
        before_row := to_jsonb(linked_record);
        update at_records
        set cells = jsonb_set(linked_record.cells, array[inverse_field_id::text], inverse_result, true),
            updated_by = auth.uid(), updated_at = now()
        where id = record_id and organization_id = p_org_id;
        select to_jsonb(r) into after_row from at_records r where r.id = record_id;
        perform at_log_operation(p_org_id, base_key, linked_record.table_id, batch_key,
          'link_mirror', 'at_records', record_id, before_row, after_row);
      end if;
    end loop;
  end if;
  return p_record_id;
end;
$$;

revoke all on function set_at_record_links(uuid, uuid, uuid, jsonb, uuid) from public, anon;
grant execute on function set_at_record_links(uuid, uuid, uuid, jsonb, uuid) to authenticated, service_role;
