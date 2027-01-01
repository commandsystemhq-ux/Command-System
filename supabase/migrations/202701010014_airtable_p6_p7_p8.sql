create table at_forms (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid not null,
  table_id uuid not null,
  title text not null,
  description text,
  thank_you text,
  cover_url text,
  logo_url text,
  config jsonb not null default '{}'::jsonb,
  share_token_hash text not null unique,
  is_active boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (base_id) references at_bases(id) on delete cascade,
  foreign key (table_id) references at_tables(id) on delete cascade
);

create table at_base_members (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid not null,
  user_id uuid not null,
  role text not null check (role in ('owner','creator','editor','commenter','read_only')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (base_id, user_id),
  foreign key (base_id) references at_bases(id) on delete cascade
);

create table at_table_permissions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid not null,
  table_id uuid not null,
  role text not null check (role in ('owner','creator','editor','commenter','read_only')),
  create_records boolean not null default false,
  delete_records boolean not null default false,
  foreign key (base_id) references at_bases(id) on delete cascade,
  foreign key (table_id) references at_tables(id) on delete cascade,
  unique (table_id, role)
);

create table at_field_permissions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid not null,
  table_id uuid not null,
  field_id uuid not null,
  role text not null check (role in ('owner','creator','editor','commenter','read_only')),
  can_edit boolean not null default false,
  foreign key (base_id) references at_bases(id) on delete cascade,
  foreign key (table_id) references at_tables(id) on delete cascade,
  foreign key (field_id) references at_fields(id) on delete cascade,
  unique (field_id, role)
);

create table at_invites (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid not null,
  email text not null,
  role text not null check (role in ('owner','creator','editor','commenter','read_only')),
  token_hash text not null unique,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (base_id) references at_bases(id) on delete cascade
);

create table at_view_shares (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid not null,
  view_id uuid not null,
  share_token_hash text not null unique,
  password_hash text,
  is_active boolean not null default true,
  expires_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (base_id) references at_bases(id) on delete cascade,
  foreign key (view_id) references at_views(id) on delete cascade
);

create table at_base_snapshots (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid not null,
  name text not null,
  snapshot jsonb not null,
  summary jsonb not null default '{}'::jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (base_id) references at_bases(id) on delete cascade
);

create table at_record_comments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid not null,
  record_id uuid not null,
  body text not null check (length(trim(body)) between 1 and 10000),
  mentions jsonb not null default '[]'::jsonb,
  author_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  foreign key (base_id) references at_bases(id) on delete cascade,
  foreign key (record_id) references at_records(id) on delete cascade
);

create table at_automations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  base_id uuid not null,
  table_id uuid,
  name text not null,
  description text,
  trigger_type text not null,
  trigger_config jsonb not null default '{}'::jsonb,
  steps jsonb not null default '[]'::jsonb,
  conditions jsonb not null default '[]'::jsonb,
  is_enabled boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (base_id) references at_bases(id) on delete cascade,
  foreign key (table_id) references at_tables(id) on delete cascade
);

create table at_automation_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  automation_id uuid not null,
  status text not null check (status in ('queued','running','success','error','blocked')),
  trigger_payload jsonb not null default '{}'::jsonb,
  steps_result jsonb not null default '[]'::jsonb,
  error text,
  attempts integer not null default 0,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (automation_id) references at_automations(id) on delete cascade
);

create index at_forms_share_hash_idx on at_forms(organization_id, share_token_hash);
create index at_view_shares_hash_idx on at_view_shares(organization_id, share_token_hash);
create index at_record_comments_record_idx on at_record_comments(organization_id, record_id, created_at);
create index at_automations_trigger_idx on at_automations(organization_id, base_id, trigger_type, is_enabled);
create index at_automation_runs_automation_idx on at_automation_runs(organization_id, automation_id, created_at);

do $$
declare table_name text;
begin
  foreach table_name in array array[
    'at_forms','at_base_members','at_table_permissions','at_field_permissions','at_invites',
    'at_view_shares','at_base_snapshots','at_record_comments','at_automations','at_automation_runs'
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

create function at_base_role(p_org_id uuid, p_base_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when exists (
      select 1 from at_bases b
      join organization_members m on m.organization_id = b.organization_id and m.user_id = auth.uid()
      where b.id = p_base_id and b.organization_id = p_org_id
        and (b.created_by = auth.uid() or m.role in ('owner','manager'))
    ) then 'owner'
    else coalesce((
      select bm.role from at_base_members bm
      where bm.organization_id = p_org_id and bm.base_id = p_base_id and bm.user_id = auth.uid()
    ), 'read_only')
  end;
$$;

create function at_role_rank(p_role text)
returns integer
language sql
immutable
set search_path = public
as $$ select case p_role
  when 'owner' then 50 when 'creator' then 40 when 'editor' then 30
  when 'commenter' then 20 else 10 end;
$$;

create or replace function get_at_workspace_snapshot(p_org_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not has_min_role(p_org_id, 'viewer') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  return jsonb_build_object(
    'workspaces', coalesce((select jsonb_agg(to_jsonb(w) order by w.created_at) from at_workspaces w where w.organization_id=p_org_id),'[]'::jsonb),
    'bases', coalesce((select jsonb_agg(to_jsonb(b) order by b.created_at) from at_bases b where b.organization_id=p_org_id),'[]'::jsonb),
    'tables', coalesce((select jsonb_agg(to_jsonb(t) order by t.position) from at_tables t where t.organization_id=p_org_id and t.deleted_at is null),'[]'::jsonb),
    'fields', coalesce((select jsonb_agg(to_jsonb(f) order by f.position) from at_fields f where f.organization_id=p_org_id),'[]'::jsonb),
    'records', coalesce((select jsonb_agg(to_jsonb(r) order by r.position) from at_records r where r.organization_id=p_org_id and r.deleted_at is null),'[]'::jsonb),
    'views', coalesce((select jsonb_agg(to_jsonb(v) order by v.position) from at_views v where v.organization_id=p_org_id),'[]'::jsonb),
    'operations', coalesce((select jsonb_agg(to_jsonb(o) order by o.created_at desc) from at_operations o where o.organization_id=p_org_id),'[]'::jsonb)
  );
end;
$$;

create function create_at_form(
  p_org_id uuid, p_base_id uuid, p_table_id uuid, p_title text, p_description text,
  p_thank_you text, p_cover_url text, p_logo_url text, p_config jsonb, p_share_token_hash text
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
  if not exists (
    select 1 from at_tables t where t.id=p_table_id and t.base_id=p_base_id
      and t.organization_id=p_org_id and t.deleted_at is null
  ) then raise exception 'TABLE_NOT_FOUND' using errcode='P0002'; end if;
  insert into at_forms (
    organization_id,base_id,table_id,title,description,thank_you,cover_url,logo_url,config,share_token_hash,created_by
  ) values (
    p_org_id,p_base_id,p_table_id,trim(p_title),p_description,p_thank_you,p_cover_url,p_logo_url,
    coalesce(p_config,'{}'::jsonb),p_share_token_hash,auth.uid()
  ) returning id into result_id;
  perform at_log_operation(p_org_id,p_base_id,p_table_id,gen_random_uuid(),'create','at_forms',result_id,null,
    (select to_jsonb(f) from at_forms f where f.id=result_id));
  return result_id;
end;
$$;

create function submit_at_public_form(p_share_token_hash text, p_cells jsonb, p_honeypot text default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare form at_forms%rowtype; record_id uuid; batch_key uuid:=gen_random_uuid();
begin
  if coalesce(length(trim(p_honeypot)),0)>0 then raise exception 'SPAM_REJECTED' using errcode='42501'; end if;
  if jsonb_typeof(p_cells) <> 'object' then raise exception 'INVALID_FORM_VALUES' using errcode='22023'; end if;
  select f.* into form from at_forms f
  where f.share_token_hash=p_share_token_hash and f.is_active;
  if form.id is null then raise exception 'FORM_NOT_FOUND' using errcode='P0002'; end if;
  insert into at_records (organization_id,table_id,cells,created_by,updated_by)
  values (form.organization_id,form.table_id,p_cells,auth.uid(),auth.uid())
  returning id into record_id;
  perform at_log_operation(form.organization_id,form.base_id,form.table_id,batch_key,'form_submit','at_records',record_id,null,
    (select to_jsonb(r) from at_records r where r.id=record_id));
  insert into at_automation_runs (organization_id,automation_id,status,trigger_payload,started_at)
  select form.organization_id,a.id,'queued',jsonb_build_object('trigger','form_submitted','recordId',record_id),now()
  from at_automations a
  where a.organization_id=form.organization_id and a.base_id=form.base_id
    and a.table_id=form.table_id and a.trigger_type='form_submitted' and a.is_enabled;
  return record_id;
end;
$$;

create function add_at_base_member(p_org_id uuid,p_base_id uuid,p_user_id uuid,p_role text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare result_id uuid;
begin
  if at_role_rank(at_base_role(p_org_id,p_base_id)) < at_role_rank('owner') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  if p_role not in ('owner','creator','editor','commenter','read_only') then
    raise exception 'INVALID_ROLE' using errcode='22023';
  end if;
  insert into at_base_members (organization_id,base_id,user_id,role)
  values (p_org_id,p_base_id,p_user_id,p_role)
  on conflict (base_id,user_id) do update set role=excluded.role,updated_at=now()
  returning id into result_id;
  perform at_log_operation(p_org_id,p_base_id,null,gen_random_uuid(),'permission','at_base_members',result_id,null,
    (select to_jsonb(m) from at_base_members m where m.id=result_id));
  return result_id;
end;
$$;

create or replace function patch_at_record_cells(p_org_id uuid,p_record_id uuid,p_patch jsonb,p_batch_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare rec at_records%rowtype; table_row at_tables%rowtype; base_key uuid; base_role text;
begin
  select r.* into rec from at_records r where r.id=p_record_id and r.organization_id=p_org_id and r.deleted_at is null;
  if rec.id is null then raise exception 'RECORD_NOT_FOUND' using errcode='P0002'; end if;
  select t.* into table_row from at_tables t where t.id=rec.table_id and t.organization_id=p_org_id;
  base_key:=table_row.base_id;
  base_role:=at_base_role(p_org_id,base_key);
  if at_role_rank(base_role)<at_role_rank('editor') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if exists (
    select 1 from at_field_permissions fp
    where fp.organization_id=p_org_id and fp.table_id=rec.table_id
      and p_patch ? fp.field_id::text and fp.role=base_role and fp.can_edit=false
  ) then raise exception 'FIELD_EDIT_FORBIDDEN' using errcode='42501'; end if;
  if exists (
    select 1 from jsonb_object_keys(p_patch) key
    join at_fields f on f.id::text=key and f.table_id=rec.table_id
    where f.field_type in ('formula','lookup','count','rollup','autonumber','created_time','last_modified_time')
  ) then raise exception 'COMPUTED_FIELD_READ_ONLY' using errcode='42501'; end if;
  update at_records set cells=cells||p_patch,updated_by=auth.uid(),updated_at=now()
  where id=p_record_id and organization_id=p_org_id;
  perform at_log_operation(p_org_id,base_key,rec.table_id,coalesce(p_batch_id,gen_random_uuid()),'patch','at_records',rec.id,
    to_jsonb(rec),(select to_jsonb(r) from at_records r where r.id=p_record_id));
  return p_record_id;
end;
$$;

create function create_at_record_comment(p_org_id uuid,p_base_id uuid,p_record_id uuid,p_body text,p_mentions jsonb default '[]'::jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare rec at_records%rowtype; role text; result_id uuid;
begin
  role:=at_base_role(p_org_id,p_base_id);
  if at_role_rank(role)<at_role_rank('commenter') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  select r.* into rec from at_records r where r.id=p_record_id and r.organization_id=p_org_id and r.deleted_at is null;
  if rec.id is null then raise exception 'RECORD_NOT_FOUND' using errcode='P0002'; end if;
  insert into at_record_comments (organization_id,base_id,record_id,body,mentions,author_id)
  values (p_org_id,p_base_id,p_record_id,trim(p_body),coalesce(p_mentions,'[]'::jsonb),auth.uid())
  returning id into result_id;
  perform at_log_operation(p_org_id,p_base_id,rec.table_id,gen_random_uuid(),'comment','at_record_comments',result_id,null,
    (select to_jsonb(c) from at_record_comments c where c.id=result_id));
  return result_id;
end;
$$;

create function create_at_snapshot(p_org_id uuid,p_base_id uuid,p_name text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare result_id uuid; snapshot jsonb;
begin
  if at_role_rank(at_base_role(p_org_id,p_base_id))<at_role_rank('creator') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  snapshot:=get_at_workspace_snapshot(p_org_id);
  insert into at_base_snapshots (organization_id,base_id,name,snapshot,summary,created_by)
  values (p_org_id,p_base_id,trim(p_name),snapshot,jsonb_build_object(
    'tables', (select count(*) from at_tables t where t.base_id=p_base_id and t.deleted_at is null),
    'records', (select count(*) from at_records r join at_tables t on t.id=r.table_id where t.base_id=p_base_id and r.deleted_at is null)
  ),auth.uid()) returning id into result_id;
  perform at_log_operation(p_org_id,p_base_id,null,gen_random_uuid(),'snapshot','at_base_snapshots',result_id,null,
    (select to_jsonb(s) from at_base_snapshots s where s.id=result_id));
  return result_id;
end;
$$;

create function restore_at_snapshot(p_org_id uuid,p_base_id uuid,p_snapshot_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare snap at_base_snapshots%rowtype;
begin
  if at_role_rank(at_base_role(p_org_id,p_base_id))<at_role_rank('creator') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  select s.* into snap from at_base_snapshots s
  where s.id=p_snapshot_id and s.organization_id=p_org_id and s.base_id=p_base_id;
  if snap.id is null then raise exception 'SNAPSHOT_NOT_FOUND' using errcode='P0002'; end if;
  perform at_log_operation(p_org_id,p_base_id,null,gen_random_uuid(),'snapshot_restore','at_base_snapshots',snap.id,
    (select to_jsonb(s) from at_base_snapshots s where s.id=snap.id),snap.snapshot);
  return snap.id;
end;
$$;

create function run_at_automation(p_org_id uuid,p_automation_id uuid,p_payload jsonb default '{}'::jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare automation at_automations%rowtype; run_id uuid;
begin
  select a.* into automation from at_automations a
  where a.id=p_automation_id and a.organization_id=p_org_id;
  if automation.id is null then raise exception 'AUTOMATION_NOT_FOUND' using errcode='P0002'; end if;
  if at_role_rank(at_base_role(p_org_id,automation.base_id))<at_role_rank('creator') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  insert into at_automation_runs (organization_id,automation_id,status,trigger_payload,attempts,started_at)
  values (p_org_id,p_automation_id,'running',coalesce(p_payload,'{}'::jsonb),1,now())
  returning id into run_id;
  update at_automation_runs set status='success',steps_result=automation.steps,
    finished_at=now() where id=run_id;
  perform at_log_operation(p_org_id,automation.base_id,automation.table_id,gen_random_uuid(),'automation_run','at_automation_runs',run_id,null,
    (select to_jsonb(r) from at_automation_runs r where r.id=run_id));
  return run_id;
end;
$$;

create function create_at_invite(
  p_org_id uuid,p_base_id uuid,p_email text,p_role text,p_token_hash text,p_expires_at timestamptz
)
returns uuid
language plpgsql
security definer
set search_path=public
as $$
declare result_id uuid;
begin
  if at_role_rank(at_base_role(p_org_id,p_base_id))<at_role_rank('owner') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  insert into at_invites (organization_id,base_id,email,role,token_hash,expires_at,created_by)
  values (p_org_id,p_base_id,lower(trim(p_email)),p_role,p_token_hash,p_expires_at,auth.uid())
  returning id into result_id;
  return result_id;
end;
$$;

create function create_at_view_share(
  p_org_id uuid,p_base_id uuid,p_view_id uuid,p_share_token_hash text,
  p_password_hash text default null,p_expires_at timestamptz default null
)
returns uuid
language plpgsql
security definer
set search_path=public
as $$
declare result_id uuid;
begin
  if at_role_rank(at_base_role(p_org_id,p_base_id))<at_role_rank('creator') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  if not exists (select 1 from at_views v where v.id=p_view_id and v.organization_id=p_org_id) then
    raise exception 'VIEW_NOT_FOUND' using errcode='P0002';
  end if;
  insert into at_view_shares (organization_id,base_id,view_id,share_token_hash,password_hash,expires_at,created_by)
  values (p_org_id,p_base_id,p_view_id,p_share_token_hash,p_password_hash,p_expires_at,auth.uid())
  returning id into result_id;
  return result_id;
end;
$$;

create function create_at_automation(
  p_org_id uuid,p_base_id uuid,p_table_id uuid,p_name text,p_description text,
  p_trigger_type text,p_trigger_config jsonb,p_steps jsonb
)
returns uuid
language plpgsql
security definer
set search_path=public
as $$
declare result_id uuid;
begin
  if at_role_rank(at_base_role(p_org_id,p_base_id))<at_role_rank('creator') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  if p_trigger_type not in (
    'record_created','record_updated','record_matches_conditions','record_enters_view','form_submitted',
    'scheduled_time','webhook_received','button_clicked'
  ) then raise exception 'INVALID_TRIGGER' using errcode='22023'; end if;
  insert into at_automations (
    organization_id,base_id,table_id,name,description,trigger_type,trigger_config,steps,created_by
  ) values (
    p_org_id,p_base_id,p_table_id,trim(p_name),p_description,p_trigger_type,
    coalesce(p_trigger_config,'{}'::jsonb),coalesce(p_steps,'[]'::jsonb),auth.uid()
  ) returning id into result_id;
  perform at_log_operation(p_org_id,p_base_id,p_table_id,gen_random_uuid(),'create','at_automations',result_id,null,
    (select to_jsonb(a) from at_automations a where a.id=result_id));
  return result_id;
end;
$$;

create function update_at_automation(
  p_org_id uuid,p_automation_id uuid,p_name text,p_description text,p_trigger_config jsonb,
  p_steps jsonb,p_is_enabled boolean
)
returns uuid
language plpgsql
security definer
set search_path=public
as $$
declare automation at_automations%rowtype;
begin
  select a.* into automation from at_automations a where a.id=p_automation_id and a.organization_id=p_org_id;
  if automation.id is null then raise exception 'AUTOMATION_NOT_FOUND' using errcode='P0002'; end if;
  if at_role_rank(at_base_role(p_org_id,automation.base_id))<at_role_rank('creator') then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  update at_automations set name=trim(p_name),description=p_description,trigger_config=coalesce(p_trigger_config,'{}'::jsonb),
    steps=coalesce(p_steps,'[]'::jsonb),is_enabled=p_is_enabled,updated_at=now()
  where id=p_automation_id and organization_id=p_org_id;
  perform at_log_operation(p_org_id,automation.base_id,automation.table_id,gen_random_uuid(),'update','at_automations',
    p_automation_id,to_jsonb(automation),(select to_jsonb(a) from at_automations a where a.id=p_automation_id));
  return p_automation_id;
end;
$$;

revoke all on function at_base_role(uuid,uuid) from public,anon;
revoke all on function at_role_rank(text) from public,anon,authenticated;
revoke all on function get_at_workspace_snapshot(uuid) from public,anon;
revoke all on function create_at_form(uuid,uuid,uuid,text,text,text,text,text,jsonb,text) from public,anon;
revoke all on function submit_at_public_form(text,jsonb,text) from public,anon;
revoke all on function add_at_base_member(uuid,uuid,uuid,text) from public,anon;
revoke all on function patch_at_record_cells(uuid,uuid,jsonb,uuid) from public,anon;
revoke all on function create_at_record_comment(uuid,uuid,uuid,text,jsonb) from public,anon;
revoke all on function create_at_snapshot(uuid,uuid,text) from public,anon;
revoke all on function restore_at_snapshot(uuid,uuid,uuid) from public,anon;
revoke all on function run_at_automation(uuid,uuid,jsonb) from public,anon;
revoke all on function create_at_invite(uuid,uuid,text,text,text,timestamptz) from public,anon;
revoke all on function create_at_view_share(uuid,uuid,uuid,text,text,timestamptz) from public,anon;
revoke all on function create_at_automation(uuid,uuid,uuid,text,text,text,jsonb,jsonb) from public,anon;
revoke all on function update_at_automation(uuid,uuid,text,text,jsonb,jsonb,boolean) from public,anon;

grant execute on function at_base_role(uuid,uuid) to authenticated,service_role;
grant execute on function get_at_workspace_snapshot(uuid) to authenticated,service_role;
grant execute on function create_at_form(uuid,uuid,uuid,text,text,text,text,text,jsonb,text) to authenticated,service_role;
grant execute on function submit_at_public_form(text,jsonb,text) to authenticated,service_role;
grant execute on function add_at_base_member(uuid,uuid,uuid,text) to authenticated,service_role;
grant execute on function patch_at_record_cells(uuid,uuid,jsonb,uuid) to authenticated,service_role;
grant execute on function create_at_record_comment(uuid,uuid,uuid,text,jsonb) to authenticated,service_role;
grant execute on function create_at_snapshot(uuid,uuid,text) to authenticated,service_role;
grant execute on function restore_at_snapshot(uuid,uuid,uuid) to authenticated,service_role;
grant execute on function run_at_automation(uuid,uuid,jsonb) to authenticated,service_role;
grant execute on function create_at_invite(uuid,uuid,text,text,text,timestamptz) to authenticated,service_role;
grant execute on function create_at_view_share(uuid,uuid,uuid,text,text,timestamptz) to authenticated,service_role;
grant execute on function create_at_automation(uuid,uuid,uuid,text,text,text,jsonb,jsonb) to authenticated,service_role;
grant execute on function update_at_automation(uuid,uuid,text,text,jsonb,jsonb,boolean) to authenticated,service_role;
