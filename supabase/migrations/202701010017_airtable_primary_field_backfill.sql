insert into at_fields (organization_id, table_id, name, field_type, is_primary, position)
select tables.organization_id, tables.id, 'الاسم', 'single_line_text', true, 'a0'
from at_tables as tables
where tables.deleted_at is null
  and not exists (
    select 1
    from at_fields as fields
    where fields.organization_id = tables.organization_id
      and fields.table_id = tables.id
  );

alter table at_record_comments
  add column if not exists activity_type text not null default 'comment'
  check (activity_type in ('note', 'call', 'comment'));

create or replace function get_at_workspace_snapshot(p_org_id uuid)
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
    'views', coalesce((select jsonb_agg(to_jsonb(v) order by v.position) from at_views v where v.organization_id = p_org_id), '[]'::jsonb),
    'operations', coalesce((select jsonb_agg(to_jsonb(o) order by o.created_at desc) from at_operations o where o.organization_id = p_org_id), '[]'::jsonb),
    'comments', coalesce((select jsonb_agg(to_jsonb(c) order by c.created_at desc) from at_record_comments c where c.organization_id = p_org_id and c.deleted_at is null), '[]'::jsonb)
  );
end;
$$;

create or replace function create_at_record_activity(
  p_org_id uuid,
  p_base_id uuid,
  p_record_id uuid,
  p_activity_type text,
  p_body text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  rec at_records%rowtype;
  result_id uuid;
begin
  if at_role_rank(at_base_role(p_org_id, p_base_id)) < at_role_rank('commenter') then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  if p_activity_type not in ('note', 'call') or length(trim(p_body)) not between 1 and 10000 then
    raise exception 'INVALID_ACTIVITY' using errcode = '22023';
  end if;
  select r.* into rec
  from at_records r
  join at_tables t on t.id = r.table_id and t.organization_id = r.organization_id
  where r.id = p_record_id and r.organization_id = p_org_id and t.base_id = p_base_id
    and r.deleted_at is null and t.deleted_at is null
  for update of r;
  if rec.id is null then
    raise exception 'RECORD_NOT_FOUND' using errcode = 'P0002';
  end if;
  insert into at_record_comments (
    organization_id, base_id, record_id, body, activity_type, author_id
  )
  values (p_org_id, p_base_id, p_record_id, trim(p_body), p_activity_type, auth.uid())
  returning id into result_id;
  perform at_log_operation(
    p_org_id, p_base_id, rec.table_id, gen_random_uuid(), p_activity_type,
    'at_record_comments', result_id, null,
    (select to_jsonb(c) from at_record_comments c where c.id = result_id)
  );
  return result_id;
end;
$$;

revoke all on function get_at_workspace_snapshot(uuid) from public, anon;
revoke all on function create_at_record_activity(uuid, uuid, uuid, text, text) from public, anon;
grant execute on function get_at_workspace_snapshot(uuid) to authenticated, service_role;
grant execute on function create_at_record_activity(uuid, uuid, uuid, text, text) to authenticated, service_role;

create or replace function create_at_crm_template(
  p_org_id uuid,
  p_base_id uuid,
  p_batch_id uuid default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  batch_key uuid := coalesce(p_batch_id, gen_random_uuid());
  position_key text;
  contacts_table uuid;
  companies_table uuid;
  deals_table uuid;
  deal_stage_field uuid;
  deal_name_field uuid;
  contact_link_field uuid;
  company_link_field uuid;
  deals_view uuid;
begin
  if at_role_rank(at_base_role(p_org_id, p_base_id)) < at_role_rank('editor') then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  if not exists (
    select 1 from at_bases
    where id = p_base_id and organization_id = p_org_id
  ) then
    raise exception 'BASE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from at_tables
    where organization_id = p_org_id and base_id = p_base_id and deleted_at is null
      and name in ('جهات الاتصال', 'الشركات', 'الصفقات')
  ) then
    raise exception 'CRM_TEMPLATE_ALREADY_EXISTS' using errcode = '23505';
  end if;

  select coalesce(max(position), '') || 'z'
  into position_key
  from at_tables
  where organization_id = p_org_id and base_id = p_base_id and deleted_at is null;
  contacts_table := create_at_table(p_org_id, p_base_id, 'جهات الاتصال', position_key, batch_key);
  select position_key || 'z' into position_key;
  companies_table := create_at_table(p_org_id, p_base_id, 'الشركات', position_key, batch_key);
  select position_key || 'z' into position_key;
  deals_table := create_at_table(p_org_id, p_base_id, 'الصفقات', position_key, batch_key);

  perform create_at_field(p_org_id, contacts_table, 'الهاتف', 'phone', '{}'::jsonb, null, false, 'b0', null, batch_key);
  perform create_at_field(p_org_id, contacts_table, 'الحالة', 'single_select', '{"choices":"جديد, مؤهل, عميل, غير نشط"}'::jsonb, null, false, 'c0', null, batch_key);
  perform create_at_field(p_org_id, contacts_table, 'المسؤول', 'single_line_text', '{}'::jsonb, null, false, 'd0', null, batch_key);
  perform create_at_field(p_org_id, contacts_table, 'ملاحظات', 'long_text', '{}'::jsonb, null, false, 'e0', null, batch_key);

  perform create_at_field(p_org_id, companies_table, 'الهاتف', 'phone', '{}'::jsonb, null, false, 'b0', null, batch_key);
  perform create_at_field(p_org_id, companies_table, 'الحالة', 'single_select', '{"choices":"محتملة, نشطة, غير نشطة"}'::jsonb, null, false, 'c0', null, batch_key);
  perform create_at_field(p_org_id, companies_table, 'المسؤول', 'single_line_text', '{}'::jsonb, null, false, 'd0', null, batch_key);
  perform create_at_field(p_org_id, companies_table, 'ملاحظات', 'long_text', '{}'::jsonb, null, false, 'e0', null, batch_key);

  select id into deal_name_field from at_fields
  where organization_id = p_org_id and table_id = deals_table and is_primary;
  perform create_at_field(p_org_id, deals_table, 'القيمة', 'currency', '{"currency":"SAR"}'::jsonb, null, false, 'b0', null, batch_key);
  deal_stage_field := create_at_field(
    p_org_id, deals_table, 'المرحلة', 'single_select',
    '{"choices":"جديدة, مؤهلة, عرض, فائزة, خاسرة"}'::jsonb, null, false, 'c0', null, batch_key
  );
  perform create_at_field(p_org_id, deals_table, 'المسؤول', 'single_line_text', '{}'::jsonb, null, false, 'd0', null, batch_key);
  perform create_at_field(p_org_id, deals_table, 'النشاط التالي', 'date_time', '{"includeTime":true}'::jsonb, null, false, 'e0', null, batch_key);
  contact_link_field := create_at_field(
    p_org_id, deals_table, 'جهة الاتصال', 'linked_record',
    jsonb_build_object('linkedTableId', contacts_table, 'cardinality', 'one', 'allowMany', false),
    null, false, 'f0', null, batch_key
  );
  company_link_field := create_at_field(
    p_org_id, deals_table, 'الشركة', 'linked_record',
    jsonb_build_object('linkedTableId', companies_table, 'cardinality', 'one', 'allowMany', false),
    null, false, 'g0', null, batch_key
  );
  deals_view := create_at_view(
    p_org_id, deals_table, 'الصفقات حسب المرحلة', 'kanban',
    jsonb_build_object('groupFieldId', deal_stage_field, 'cardTitleFieldId', deal_name_field),
    'b0', false, false, batch_key
  );

  return jsonb_build_object(
    'contactsTableId', contacts_table,
    'companiesTableId', companies_table,
    'dealsTableId', deals_table,
    'dealsKanbanViewId', deals_view,
    'dealStageFieldId', deal_stage_field,
    'dealNameFieldId', deal_name_field,
    'contactLinkFieldId', contact_link_field,
    'companyLinkFieldId', company_link_field
  )::text;
end;
$$;

revoke all on function create_at_crm_template(uuid, uuid, uuid) from public, anon;
grant execute on function create_at_crm_template(uuid, uuid, uuid) to authenticated, service_role;
