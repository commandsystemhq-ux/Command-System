create table at_interfaces (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid not null references at_bases(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  description text,
  layout text not null check (layout in (
    'list','gallery','kanban','calendar','timeline','record_review','dashboard','form','overview','blank'
  )),
  table_id uuid references at_tables(id) on delete set null,
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  allowed_roles text[] not null default array['owner','creator','editor','commenter','read_only'],
  status text not null default 'draft' check (status in ('draft','published')),
  published_at timestamptz,
  created_by uuid,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check (allowed_roles <@ array['owner','creator','editor','commenter','read_only']::text[]),
  check ((status = 'draft' and published_at is null) or (status = 'published' and published_at is not null)),
  unique (id, organization_id)
);

create table at_api_tokens (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid not null references at_bases(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  token_prefix text not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  scopes text[] not null check (cardinality(scopes) > 0 and scopes <@ array['read','write']::text[]),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (id, organization_id)
);

create table at_webhooks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid not null references at_bases(id) on delete cascade,
  table_id uuid references at_tables(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  target_url text not null check (length(target_url) between 1 and 2048),
  events text[] not null check (
    cardinality(events) > 0 and events <@ array['record_created','record_updated','record_deleted','form_submitted']::text[]
  ),
  signing_secret_id uuid references organization_secrets(id) on delete restrict,
  is_active boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id)
);

create table at_webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  webhook_id uuid not null,
  event_type text not null check (event_type in ('record_created','record_updated','record_deleted','form_submitted')),
  status_code integer,
  attempt integer not null default 1 check (attempt > 0),
  status text not null default 'pending' check (status in ('pending','delivered','failed')),
  error text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  foreign key (webhook_id, organization_id) references at_webhooks(id, organization_id) on delete cascade
);

create table at_ai_agent_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid not null references at_bases(id) on delete cascade,
  table_id uuid not null references at_tables(id) on delete cascade,
  field_id uuid references at_fields(id) on delete set null,
  action_type text not null check (action_type in ('summarize','classify','extract_from_attachment','generate_text')),
  record_count integer not null check (record_count > 0),
  estimated_cost_usd numeric(12,6) not null check (estimated_cost_usd >= 0),
  actual_cost_usd numeric(12,6) check (actual_cost_usd is null or actual_cost_usd >= 0),
  status text not null default 'pending' check (status in ('pending','running','completed','failed','cancelled')),
  created_by uuid,
  created_at timestamptz not null default now()
);

create index at_interfaces_base_idx on at_interfaces(organization_id, base_id, created_at desc);
create index at_api_tokens_lookup_idx on at_api_tokens(token_hash) where revoked_at is null;
create index at_webhooks_dispatch_idx on at_webhooks(organization_id, base_id, is_active);
create index at_webhook_deliveries_webhook_idx on at_webhook_deliveries(organization_id, webhook_id, created_at desc);
create index at_ai_agent_runs_base_idx on at_ai_agent_runs(organization_id, base_id, created_at desc);

do $$
declare table_name text;
begin
  foreach table_name in array array[
    'at_interfaces','at_api_tokens','at_webhooks','at_webhook_deliveries','at_ai_agent_runs'
  ]
  loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('alter table public.%I force row level security', table_name);
    execute format('create policy %I on public.%I for select using (is_org_member(organization_id))',
      table_name || '_select_member', table_name);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', table_name);
  end loop;
end;
$$;

create function list_at_interfaces(p_org_id uuid, p_base_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare role_name text;
begin
  role_name := at_base_role(p_org_id, p_base_id);
  if role_name is null or role_name = 'read_only' and not exists (
    select 1 from at_base_members bm
    where bm.organization_id = p_org_id and bm.base_id = p_base_id and bm.user_id = auth.uid()
  ) and not exists (
    select 1 from at_bases b
    join organization_members m on m.organization_id = b.organization_id and m.user_id = auth.uid()
    where b.id = p_base_id and b.organization_id = p_org_id and m.role in ('owner','manager','agent','viewer')
  ) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(i) order by i.created_at desc)
    from at_interfaces i
    where i.organization_id = p_org_id and i.base_id = p_base_id
      and (
        at_role_rank(role_name) >= at_role_rank('creator')
        or (i.status = 'published' and role_name = any(i.allowed_roles))
      )
  ), '[]'::jsonb);
end;
$$;

create function create_at_interface(
  p_org_id uuid, p_base_id uuid, p_table_id uuid, p_name text, p_description text,
  p_layout text, p_config jsonb default '{}'::jsonb,
  p_allowed_roles text[] default array['owner','creator','editor','commenter','read_only']
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare result_id uuid;
begin
  if at_role_rank(at_base_role(p_org_id,p_base_id)) < at_role_rank('creator') then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  if p_layout not in ('list','gallery','kanban','calendar','timeline','record_review','dashboard','form','overview','blank')
    or coalesce(array_length(p_allowed_roles,1),0) = 0
    or not (p_allowed_roles <@ array['owner','creator','editor','commenter','read_only']::text[]) then
    raise exception 'INVALID_INTERFACE' using errcode = '22023';
  end if;
  if p_table_id is not null and not exists (
    select 1 from at_tables t where t.id=p_table_id and t.base_id=p_base_id
      and t.organization_id=p_org_id and t.deleted_at is null
  ) then raise exception 'TABLE_NOT_FOUND' using errcode = 'P0002'; end if;
  insert into at_interfaces (
    organization_id,base_id,table_id,name,description,layout,config,allowed_roles,created_by
  ) values (
    p_org_id,p_base_id,p_table_id,trim(p_name),p_description,p_layout,coalesce(p_config,'{}'::jsonb),
    p_allowed_roles,auth.uid()
  ) returning id into result_id;
  perform at_log_operation(p_org_id,p_base_id,p_table_id,gen_random_uuid(),'create','at_interfaces',result_id,null,
    (select to_jsonb(i) from at_interfaces i where i.id=result_id));
  return result_id;
end;
$$;

create function update_at_interface(
  p_org_id uuid, p_interface_id uuid, p_table_id uuid, p_name text, p_description text,
  p_layout text, p_config jsonb, p_allowed_roles text[]
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare current_row at_interfaces%rowtype;
begin
  select * into current_row from at_interfaces
  where id=p_interface_id and organization_id=p_org_id for update;
  if current_row.id is null then raise exception 'INTERFACE_NOT_FOUND' using errcode='P0002'; end if;
  if at_role_rank(at_base_role(p_org_id,current_row.base_id)) < at_role_rank('creator') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  if current_row.status <> 'draft' then raise exception 'UNPUBLISH_BEFORE_EDIT' using errcode='55000'; end if;
  if p_layout not in ('list','gallery','kanban','calendar','timeline','record_review','dashboard','form','overview','blank')
    or coalesce(array_length(p_allowed_roles,1),0) = 0
    or not (p_allowed_roles <@ array['owner','creator','editor','commenter','read_only']::text[]) then
    raise exception 'INVALID_INTERFACE' using errcode='22023';
  end if;
  if p_table_id is not null and not exists (
    select 1 from at_tables t where t.id=p_table_id and t.base_id=current_row.base_id
      and t.organization_id=p_org_id and t.deleted_at is null
  ) then raise exception 'TABLE_NOT_FOUND' using errcode='P0002'; end if;
  update at_interfaces set table_id=p_table_id,name=trim(p_name),description=p_description,
    layout=p_layout,config=coalesce(p_config,'{}'::jsonb),allowed_roles=p_allowed_roles,updated_at=now()
  where id=p_interface_id and organization_id=p_org_id;
  perform at_log_operation(p_org_id,current_row.base_id,p_table_id,gen_random_uuid(),'update','at_interfaces',
    p_interface_id,to_jsonb(current_row),(select to_jsonb(i) from at_interfaces i where i.id=p_interface_id));
  return p_interface_id;
end;
$$;

create function publish_at_interface(p_org_id uuid,p_interface_id uuid,p_publish boolean)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare current_row at_interfaces%rowtype;
begin
  select * into current_row from at_interfaces
  where id=p_interface_id and organization_id=p_org_id for update;
  if current_row.id is null then raise exception 'INTERFACE_NOT_FOUND' using errcode='P0002'; end if;
  if at_role_rank(at_base_role(p_org_id,current_row.base_id)) < at_role_rank('creator') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  update at_interfaces set status=case when p_publish then 'published' else 'draft' end,
    published_at=case when p_publish then coalesce(published_at,now()) else null end,updated_at=now()
  where id=p_interface_id and organization_id=p_org_id;
  perform at_log_operation(p_org_id,current_row.base_id,current_row.table_id,gen_random_uuid(),
    case when p_publish then 'publish' else 'unpublish' end,'at_interfaces',p_interface_id,to_jsonb(current_row),
    (select to_jsonb(i) from at_interfaces i where i.id=p_interface_id));
  return p_interface_id;
end;
$$;

create function create_at_api_token(
  p_org_id uuid,p_base_id uuid,p_name text,p_prefix text,p_hash text,p_scopes text[],p_expires_at timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare result_id uuid;
begin
  if at_role_rank(at_base_role(p_org_id,p_base_id)) < at_role_rank('creator') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  if not (p_scopes <@ array['read','write']::text[]) or cardinality(p_scopes)=0 then
    raise exception 'INVALID_TOKEN_SCOPES' using errcode='22023';
  end if;
  insert into at_api_tokens(organization_id,base_id,name,token_prefix,token_hash,scopes,expires_at,created_by)
  values(p_org_id,p_base_id,trim(p_name),p_prefix,p_hash,p_scopes,p_expires_at,auth.uid())
  returning id into result_id;
  perform at_log_operation(p_org_id,p_base_id,null,gen_random_uuid(),'create','at_api_tokens',result_id,null,
    jsonb_build_object('id',result_id,'name',trim(p_name),'token_prefix',p_prefix,'scopes',p_scopes));
  return result_id;
end;
$$;

create function revoke_at_api_token(p_org_id uuid,p_token_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare token_row at_api_tokens%rowtype;
begin
  select * into token_row from at_api_tokens
  where id=p_token_id and organization_id=p_org_id for update;
  if token_row.id is null then raise exception 'TOKEN_NOT_FOUND' using errcode='P0002'; end if;
  if at_role_rank(at_base_role(p_org_id,token_row.base_id)) < at_role_rank('creator') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  update at_api_tokens set revoked_at=coalesce(revoked_at,now())
  where id=p_token_id and organization_id=p_org_id;
  return p_token_id;
end;
$$;

create function authenticate_at_api_token(p_hash text)
returns table(token_id uuid,organization_id uuid,base_id uuid,scopes text[],created_by uuid)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query update at_api_tokens t set last_used_at=now()
    where t.token_hash=p_hash and t.revoked_at is null and (t.expires_at is null or t.expires_at>now())
    returning t.id,t.organization_id,t.base_id,t.scopes,t.created_by;
end;
$$;

create function api_get_at_records(
  p_token_hash text,p_base_id uuid,p_table_id uuid,p_limit integer default 50,
  p_filter_field_id uuid default null,p_filter_value text default null,
  p_sort_field_id uuid default null,p_sort_direction text default 'asc',
  p_after_value text default null,p_after_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare token_row at_api_tokens%rowtype; result jsonb;
begin
  select * into token_row from at_api_tokens
  where token_hash=p_token_hash and revoked_at is null and (expires_at is null or expires_at>now());
  if token_row.id is null then raise exception 'INVALID_API_TOKEN' using errcode='42501'; end if;
  if not ('read'=any(token_row.scopes)) then raise exception 'API_TOKEN_SCOPE_DENIED' using errcode='42501'; end if;
  if token_row.base_id<>p_base_id or not exists (
    select 1 from at_tables t where t.id=p_table_id and t.base_id=p_base_id
      and t.organization_id=token_row.organization_id and t.deleted_at is null
  ) then raise exception 'API_BASE_NOT_FOUND' using errcode='P0002'; end if;
  if p_sort_direction not in ('asc','desc') or p_limit<1 or p_limit>100 then
    raise exception 'INVALID_API_QUERY' using errcode='22023';
  end if;
  if p_filter_field_id is not null and not exists (
    select 1 from at_fields f where f.id=p_filter_field_id and f.table_id=p_table_id
      and f.organization_id=token_row.organization_id
  ) then raise exception 'INVALID_FILTER_FIELD' using errcode='22023'; end if;
  if p_sort_field_id is not null and not exists (
    select 1 from at_fields f where f.id=p_sort_field_id and f.table_id=p_table_id
      and f.organization_id=token_row.organization_id
  ) then raise exception 'INVALID_SORT_FIELD' using errcode='22023'; end if;
  update at_api_tokens set last_used_at=now() where id=token_row.id;
  select coalesce(jsonb_agg(to_jsonb(page_row) order by
    case when p_sort_direction='asc' then page_row.sort_value end asc,
    case when p_sort_direction='desc' then page_row.sort_value end desc,
    case when p_sort_direction='asc' then page_row.id::text end asc,
    case when p_sort_direction='desc' then page_row.id::text end desc
  ), '[]'::jsonb)
  into result
  from (
    select r.*,coalesce(r.cells->>p_sort_field_id::text,r.created_at::text) as sort_value
    from at_records r
    where r.organization_id=token_row.organization_id and r.table_id=p_table_id and r.deleted_at is null
      and (p_filter_field_id is null or r.cells->>p_filter_field_id::text=p_filter_value)
      and (
        p_after_id is null
        or (p_sort_direction='asc' and (coalesce(r.cells->>p_sort_field_id::text,r.created_at::text),r.id::text)>(p_after_value,p_after_id::text))
        or (p_sort_direction='desc' and (coalesce(r.cells->>p_sort_field_id::text,r.created_at::text),r.id::text)<(p_after_value,p_after_id::text))
      )
    order by
      case when p_sort_direction='asc' then coalesce(r.cells->>p_sort_field_id::text,r.created_at::text) end asc,
      case when p_sort_direction='desc' then coalesce(r.cells->>p_sort_field_id::text,r.created_at::text) end desc,
      case when p_sort_direction='asc' then r.id::text end asc,
      case when p_sort_direction='desc' then r.id::text end desc
    limit p_limit+1
  ) page_row;
  return coalesce(result,'[]'::jsonb);
end;
$$;

create function api_mutate_at_record(
  p_token_hash text,p_base_id uuid,p_table_id uuid,p_record_id uuid,p_action text,p_cells jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare token_row at_api_tokens%rowtype; record_row at_records%rowtype; role_name text; base_key uuid; result_id uuid;
begin
  select * into token_row from at_api_tokens
  where token_hash=p_token_hash and revoked_at is null and (expires_at is null or expires_at>now());
  if token_row.id is null then raise exception 'INVALID_API_TOKEN' using errcode='42501'; end if;
  if not ('write'=any(token_row.scopes)) then raise exception 'API_TOKEN_SCOPE_DENIED' using errcode='42501'; end if;
  if token_row.base_id<>p_base_id or not exists (
    select 1 from at_tables t where t.id=p_table_id and t.base_id=p_base_id
      and t.organization_id=token_row.organization_id and t.deleted_at is null
  ) then raise exception 'API_BASE_NOT_FOUND' using errcode='P0002'; end if;
  select case when exists (
    select 1 from at_bases b join organization_members m
      on m.organization_id=b.organization_id and m.user_id=token_row.created_by
    where b.id=p_base_id and b.organization_id=token_row.organization_id
      and (b.created_by=token_row.created_by or m.role in ('owner','manager'))
  ) then 'owner' else coalesce((
    select bm.role from at_base_members bm where bm.organization_id=token_row.organization_id
      and bm.base_id=p_base_id and bm.user_id=token_row.created_by
  ),'read_only') end into role_name;
  if at_role_rank(role_name)<at_role_rank('editor') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if p_action='create' then
    if jsonb_typeof(p_cells)<>'object' then raise exception 'INVALID_CELLS' using errcode='22023'; end if;
    if exists (
      select 1 from jsonb_object_keys(p_cells) keys(field_id)
      where not exists (select 1 from at_fields f where f.id::text=keys.field_id and f.table_id=p_table_id and f.organization_id=token_row.organization_id)
    ) then raise exception 'UNKNOWN_FIELD_ID' using errcode='22023'; end if;
    if exists (
      select 1 from jsonb_object_keys(p_cells) keys(field_id)
      join at_fields f on f.id::text=keys.field_id and f.table_id=p_table_id
      where f.field_type in ('formula','lookup','count','rollup','autonumber','created_time','last_modified_time')
        or exists (select 1 from at_field_permissions fp where fp.organization_id=token_row.organization_id
          and fp.field_id=f.id and fp.role=role_name and fp.can_edit=false)
    ) then raise exception 'FIELD_EDIT_FORBIDDEN' using errcode='42501'; end if;
    insert into at_records(organization_id,table_id,cells,created_by,updated_by)
      values(token_row.organization_id,p_table_id,coalesce(p_cells,'{}'::jsonb),token_row.created_by,token_row.created_by)
      returning id into result_id;
    perform at_log_operation(token_row.organization_id,p_base_id,p_table_id,gen_random_uuid(),'api_create','at_records',result_id,null,
      (select to_jsonb(r) from at_records r where r.id=result_id));
    return result_id;
  end if;
  select * into record_row from at_records
  where id=p_record_id and table_id=p_table_id and organization_id=token_row.organization_id and deleted_at is null for update;
  if record_row.id is null then raise exception 'RECORD_NOT_FOUND' using errcode='P0002'; end if;
  if p_action='patch' then
    if jsonb_typeof(p_cells)<>'object' or exists (
      select 1 from jsonb_object_keys(p_cells) keys(field_id)
      where not exists (select 1 from at_fields f where f.id::text=keys.field_id and f.table_id=p_table_id and f.organization_id=token_row.organization_id)
    ) then raise exception 'INVALID_CELLS' using errcode='22023'; end if;
    if exists (
      select 1 from jsonb_object_keys(p_cells) keys(field_id)
      join at_fields f on f.id::text=keys.field_id and f.table_id=p_table_id
      where f.field_type in ('formula','lookup','count','rollup','autonumber','created_time','last_modified_time')
        or exists (select 1 from at_field_permissions fp where fp.organization_id=token_row.organization_id
          and fp.field_id=f.id and fp.role=role_name and fp.can_edit=false)
    ) then raise exception 'FIELD_EDIT_FORBIDDEN' using errcode='42501'; end if;
    update at_records set cells=cells||p_cells,updated_by=token_row.created_by,updated_at=now()
      where id=record_row.id and organization_id=token_row.organization_id;
  elsif p_action='delete' then
    update at_records set deleted_at=now(),updated_by=token_row.created_by,updated_at=now()
      where id=record_row.id and organization_id=token_row.organization_id;
  else raise exception 'INVALID_API_ACTION' using errcode='22023'; end if;
  perform at_log_operation(token_row.organization_id,p_base_id,p_table_id,gen_random_uuid(),
    'api_'||p_action,'at_records',record_row.id,to_jsonb(record_row),
    (select to_jsonb(r) from at_records r where r.id=record_row.id));
  return record_row.id;
end;
$$;

create function create_at_webhook(
  p_org_id uuid,p_base_id uuid,p_table_id uuid,p_name text,p_target_url text,p_events text[],p_signing_secret_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare result_id uuid;
begin
  if at_role_rank(at_base_role(p_org_id,p_base_id))<at_role_rank('creator') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  if not (p_events <@ array['record_created','record_updated','record_deleted','form_submitted']::text[])
    or cardinality(p_events)=0 then raise exception 'INVALID_WEBHOOK_EVENTS' using errcode='22023'; end if;
  if p_table_id is not null and not exists (
    select 1 from at_tables where id=p_table_id and base_id=p_base_id and organization_id=p_org_id
  ) then raise exception 'TABLE_NOT_FOUND' using errcode='P0002'; end if;
  if not exists (
    select 1 from organization_secrets where id=p_signing_secret_id and organization_id=p_org_id
  ) then raise exception 'SIGNING_SECRET_NOT_FOUND' using errcode='P0002'; end if;
  insert into at_webhooks(organization_id,base_id,table_id,name,target_url,events,signing_secret_id,created_by)
  values(p_org_id,p_base_id,p_table_id,trim(p_name),p_target_url,p_events,p_signing_secret_id,auth.uid())
  returning id into result_id;
  perform at_log_operation(p_org_id,p_base_id,p_table_id,gen_random_uuid(),'create','at_webhooks',result_id,null,
    jsonb_build_object('id',result_id,'name',trim(p_name),'events',p_events));
  return result_id;
end;
$$;

create function update_at_webhook_status(p_org_id uuid,p_webhook_id uuid,p_is_active boolean)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare row_data at_webhooks%rowtype;
begin
  select * into row_data from at_webhooks where id=p_webhook_id and organization_id=p_org_id for update;
  if row_data.id is null then raise exception 'WEBHOOK_NOT_FOUND' using errcode='P0002'; end if;
  if at_role_rank(at_base_role(p_org_id,row_data.base_id))<at_role_rank('creator') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  update at_webhooks set is_active=p_is_active,updated_at=now() where id=p_webhook_id;
  return p_webhook_id;
end;
$$;

create function list_at_webhook_deliveries(p_org_id uuid,p_webhook_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare webhook_row at_webhooks%rowtype;
begin
  select * into webhook_row from at_webhooks where id=p_webhook_id and organization_id=p_org_id;
  if webhook_row.id is null then raise exception 'WEBHOOK_NOT_FOUND' using errcode='P0002'; end if;
  if at_role_rank(at_base_role(p_org_id,webhook_row.base_id))<at_role_rank('creator') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(d) order by d.created_at desc)
    from at_webhook_deliveries d where d.organization_id=p_org_id and d.webhook_id=p_webhook_id),'[]'::jsonb);
end;
$$;

create function record_at_webhook_delivery(
  p_org_id uuid,p_webhook_id uuid,p_event_type text,p_status_code integer,p_status text,p_error text,
  p_payload jsonb default '{}'::jsonb,p_attempt integer default 1
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare result_id uuid;
begin
  if p_status not in ('pending','delivered','failed') or p_event_type not in
    ('record_created','record_updated','record_deleted','form_submitted') then
    raise exception 'INVALID_DELIVERY_STATUS' using errcode='22023';
  end if;
  insert into at_webhook_deliveries(organization_id,webhook_id,event_type,status_code,status,error,payload,attempt)
  select p_org_id,p_webhook_id,p_event_type,p_status_code,p_status,left(p_error,2000),coalesce(p_payload,'{}'::jsonb),p_attempt
  where exists (select 1 from at_webhooks w where w.id=p_webhook_id and w.organization_id=p_org_id)
  returning id into result_id;
  if result_id is null then raise exception 'WEBHOOK_NOT_FOUND' using errcode='P0002'; end if;
  return result_id;
end;
$$;

create function create_at_ai_agent_run(
  p_org_id uuid,p_base_id uuid,p_table_id uuid,p_field_id uuid,p_action_type text,
  p_record_count integer,p_estimated_cost_usd numeric
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare result_id uuid; role_name text; field_type_name text;
begin
  role_name:=at_base_role(p_org_id,p_base_id);
  if at_role_rank(role_name)<at_role_rank('editor') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if p_action_type not in ('summarize','classify','extract_from_attachment','generate_text')
    or p_field_id is null or p_record_count<1 or p_record_count>1000 or p_estimated_cost_usd<0 then
    raise exception 'INVALID_AGENT_RUN' using errcode='22023';
  end if;
  if not exists(select 1 from at_tables where id=p_table_id and base_id=p_base_id and organization_id=p_org_id) then
    raise exception 'TABLE_NOT_FOUND' using errcode='P0002';
  end if;
  select f.field_type into field_type_name from at_fields f
    where f.id=p_field_id and f.table_id=p_table_id and f.organization_id=p_org_id;
  if field_type_name is null
    or (p_action_type='extract_from_attachment' and field_type_name<>'attachment')
    or (p_action_type<>'extract_from_attachment' and field_type_name not in ('single_line_text','long_text')) then
    raise exception 'FIELD_AGENT_FIELD_UNSUPPORTED' using errcode='22023';
  end if;
  if exists(select 1 from at_field_permissions fp where fp.organization_id=p_org_id
    and fp.field_id=p_field_id and fp.role=role_name and fp.can_edit=false) then
    raise exception 'FIELD_EDIT_FORBIDDEN' using errcode='42501';
  end if;
  insert into at_ai_agent_runs(organization_id,base_id,table_id,field_id,action_type,record_count,estimated_cost_usd,created_by)
  values(p_org_id,p_base_id,p_table_id,p_field_id,p_action_type,p_record_count,p_estimated_cost_usd,auth.uid())
  returning id into result_id;
  perform at_log_operation(p_org_id,p_base_id,p_table_id,gen_random_uuid(),'ai_agent_run','at_ai_agent_runs',result_id,null,
    (select to_jsonb(r) from at_ai_agent_runs r where r.id=result_id));
  return result_id;
end;
$$;

revoke all on function list_at_interfaces(uuid,uuid) from public,anon;
revoke all on function create_at_interface(uuid,uuid,uuid,text,text,text,jsonb,text[]) from public,anon;
revoke all on function update_at_interface(uuid,uuid,uuid,text,text,text,jsonb,text[]) from public,anon;
revoke all on function publish_at_interface(uuid,uuid,boolean) from public,anon;
revoke all on function create_at_api_token(uuid,uuid,text,text,text,text[],timestamptz) from public,anon;
revoke all on function revoke_at_api_token(uuid,uuid) from public,anon;
revoke all on function authenticate_at_api_token(text) from public,anon,authenticated;
revoke all on function api_get_at_records(text,uuid,uuid,integer,uuid,text,uuid,text,text,uuid) from public,anon,authenticated;
revoke all on function api_mutate_at_record(text,uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
revoke all on function create_at_webhook(uuid,uuid,uuid,text,text,text[],uuid) from public,anon;
revoke all on function update_at_webhook_status(uuid,uuid,boolean) from public,anon;
revoke all on function list_at_webhook_deliveries(uuid,uuid) from public,anon;
revoke all on function record_at_webhook_delivery(uuid,uuid,text,integer,text,text,jsonb,integer) from public,anon,authenticated;
revoke all on function create_at_ai_agent_run(uuid,uuid,uuid,uuid,text,integer,numeric) from public,anon;

grant execute on function list_at_interfaces(uuid,uuid) to authenticated,service_role;
grant execute on function create_at_interface(uuid,uuid,uuid,text,text,text,jsonb,text[]) to authenticated,service_role;
grant execute on function update_at_interface(uuid,uuid,uuid,text,text,text,jsonb,text[]) to authenticated,service_role;
grant execute on function publish_at_interface(uuid,uuid,boolean) to authenticated,service_role;
grant execute on function create_at_api_token(uuid,uuid,text,text,text,text[],timestamptz) to authenticated,service_role;
grant execute on function revoke_at_api_token(uuid,uuid) to authenticated,service_role;
grant execute on function authenticate_at_api_token(text) to service_role;
grant execute on function api_get_at_records(text,uuid,uuid,integer,uuid,text,uuid,text,text,uuid) to service_role;
grant execute on function api_mutate_at_record(text,uuid,uuid,uuid,text,jsonb) to service_role;
grant execute on function create_at_webhook(uuid,uuid,uuid,text,text,text[],uuid) to authenticated,service_role;
grant execute on function update_at_webhook_status(uuid,uuid,boolean) to authenticated,service_role;
grant execute on function list_at_webhook_deliveries(uuid,uuid) to authenticated,service_role;
grant execute on function record_at_webhook_delivery(uuid,uuid,text,integer,text,text,jsonb,integer) to service_role;
grant execute on function create_at_ai_agent_run(uuid,uuid,uuid,uuid,text,integer,numeric) to authenticated,service_role;

create function list_at_api_tokens(p_org_id uuid,p_base_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if at_role_rank(at_base_role(p_org_id,p_base_id))<at_role_rank('creator') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',t.id,'name',t.name,'token_prefix',t.token_prefix,'scopes',t.scopes,
    'expires_at',t.expires_at,'revoked_at',t.revoked_at,'last_used_at',t.last_used_at,
    'created_by',t.created_by,'created_at',t.created_at
  ) order by t.created_at desc) from at_api_tokens t
    where t.organization_id=p_org_id and t.base_id=p_base_id),'[]'::jsonb);
end;
$$;

create function list_at_webhooks(p_org_id uuid,p_base_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if at_role_rank(at_base_role(p_org_id,p_base_id))<at_role_rank('creator') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',w.id,'base_id',w.base_id,'table_id',w.table_id,'name',w.name,
    'target_url',w.target_url,'events',w.events,'is_active',w.is_active,
    'created_at',w.created_at,'updated_at',w.updated_at
  ) order by w.created_at desc) from at_webhooks w
    where w.organization_id=p_org_id and w.base_id=p_base_id),'[]'::jsonb);
end;
$$;

revoke all on function list_at_api_tokens(uuid,uuid) from public,anon;
revoke all on function list_at_webhooks(uuid,uuid) from public,anon;
grant execute on function list_at_api_tokens(uuid,uuid) to authenticated,service_role;
grant execute on function list_at_webhooks(uuid,uuid) to authenticated,service_role;

create function apply_at_omni_batch(p_org_id uuid,p_base_id uuid,p_batch_id uuid,p_operations jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  operation jsonb;
  field_data jsonb;
  table_key uuid;
  field_key uuid;
  record_key uuid;
  created jsonb := '[]'::jsonb;
  role_name text;
  action text;
  table_name text;
begin
  role_name := at_base_role(p_org_id,p_base_id);
  if at_role_rank(role_name)<at_role_rank('editor') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  if jsonb_typeof(p_operations)<>'array' or jsonb_array_length(p_operations)<1
    or jsonb_array_length(p_operations)>100 then
    raise exception 'INVALID_OMNI_OPERATIONS' using errcode='22023';
  end if;

  for operation in select value from jsonb_array_elements(p_operations)
  loop
    action := operation->>'type';
    if action='table' then
      table_name := trim(operation->>'name');
      if coalesce(length(table_name),0)=0 or length(table_name)>120 then
        raise exception 'INVALID_OMNI_TABLE' using errcode='22023';
      end if;
      table_key := create_at_table(p_org_id,p_base_id,table_name,'a0',p_batch_id);
      if jsonb_typeof(coalesce(operation->'fields','[]'::jsonb))<>'array'
        or jsonb_array_length(coalesce(operation->'fields','[]'::jsonb))>40 then
        raise exception 'INVALID_OMNI_FIELDS' using errcode='22023';
      end if;
      for field_data in select value from jsonb_array_elements(coalesce(operation->'fields','[]'::jsonb))
      loop
        if coalesce(length(trim(field_data->>'name')),0)=0
          or field_data->>'fieldType' not in ('single_line_text','long_text','attachment','checkbox','single_select','multi_select','date_time','phone','email','url','number','currency','percent','duration','rating','formula','linked_record','lookup','rollup','count','created_time','last_modified_time','created_by','last_modified_by','autonumber','barcode','button','user') then
          raise exception 'INVALID_OMNI_FIELD' using errcode='22023';
        end if;
        field_key := create_at_field(p_org_id,table_key,trim(field_data->>'name'),field_data->>'fieldType',
          coalesce(field_data->'options','{}'::jsonb),null,false,'a0',null,p_batch_id);
      end loop;
      created := created||jsonb_build_array(jsonb_build_object('type','table','id',table_key,'name',table_name));
    elsif action='field' then
      table_key := nullif(operation->>'tableId','')::uuid;
      if not exists(select 1 from at_tables where id=table_key and base_id=p_base_id and organization_id=p_org_id and deleted_at is null) then
        raise exception 'TABLE_NOT_FOUND' using errcode='P0002';
      end if;
      field_key := create_at_field(p_org_id,table_key,trim(operation->>'name'),operation->>'fieldType',
        coalesce(operation->'options','{}'::jsonb),null,false,'a0',null,p_batch_id);
      created := created||jsonb_build_array(jsonb_build_object('type','field','id',field_key));
    elsif action='view' then
      table_key := nullif(operation->>'tableId','')::uuid;
      if not exists(select 1 from at_tables where id=table_key and base_id=p_base_id and organization_id=p_org_id and deleted_at is null) then
        raise exception 'TABLE_NOT_FOUND' using errcode='P0002';
      end if;
      field_key := create_at_view(p_org_id,table_key,trim(operation->>'name'),operation->>'viewType',
        coalesce(operation->'config','{}'::jsonb),'a0',false,false,p_batch_id);
      created := created||jsonb_build_array(jsonb_build_object('type','view','id',field_key));
    elsif action='record' then
      if coalesce((operation->>'explicitlyRequested')::boolean,false)=false then
        raise exception 'OMNI_RECORD_CONFIRMATION_REQUIRED' using errcode='42501';
      end if;
      table_key := nullif(operation->>'tableId','')::uuid;
      if not exists(select 1 from at_tables where id=table_key and base_id=p_base_id and organization_id=p_org_id and deleted_at is null) then
        raise exception 'TABLE_NOT_FOUND' using errcode='P0002';
      end if;
      if jsonb_typeof(coalesce(operation->'cells','{}'::jsonb))<>'object' then
        raise exception 'INVALID_OMNI_RECORD' using errcode='22023';
      end if;
      if exists(
        select 1 from jsonb_object_keys(coalesce(operation->'cells','{}'::jsonb)) keys(field_id)
        where not exists(select 1 from at_fields f where f.id::text=keys.field_id and f.table_id=table_key and f.organization_id=p_org_id)
      ) then raise exception 'UNKNOWN_FIELD_ID' using errcode='22023'; end if;
      if exists(
        select 1 from jsonb_object_keys(coalesce(operation->'cells','{}'::jsonb)) keys(field_id)
        join at_fields f on f.id::text=keys.field_id and f.table_id=table_key
        where f.field_type in ('formula','lookup','count','rollup','autonumber','created_time','last_modified_time')
          or exists(select 1 from at_field_permissions fp where fp.organization_id=p_org_id
            and fp.field_id=f.id and fp.role=role_name and fp.can_edit=false)
      ) then raise exception 'FIELD_EDIT_FORBIDDEN' using errcode='42501'; end if;
      record_key := create_at_record(p_org_id,table_key,coalesce(operation->'cells','{}'::jsonb),'a0',p_batch_id);
      created := created||jsonb_build_array(jsonb_build_object('type','record','id',record_key));
    else
      raise exception 'INVALID_OMNI_OPERATION' using errcode='22023';
    end if;
  end loop;
  return jsonb_build_object('batchId',p_batch_id,'created',created);
end;
$$;

revoke all on function apply_at_omni_batch(uuid,uuid,uuid,jsonb) from public,anon;
grant execute on function apply_at_omni_batch(uuid,uuid,uuid,jsonb) to authenticated,service_role;
