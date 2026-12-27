import { describe, expect, it } from 'vitest'
import { createP0Database, setAuthUser } from '../helpers/pglite'

const OWNER_A = '71000000-0000-4000-8000-000000000001'
const OWNER_B = '72000000-0000-4000-8000-000000000001'

const P4_TABLES = [
  'branches',
  'currency_rates',
  'tax_profiles',
  'integration_connections',
  'workflow_graphs',
  'webhook_drift_incidents',
  'commerce_documents',
  'payment_links',
  'payment_webhook_events',
  'broadcast_campaigns',
  'broadcast_recipients',
  'ab_experiments',
  'ab_assignments',
] as const

const P4_RPCS = [
  'upsert_branch',
  'delete_branch',
  'upsert_currency_rate',
  'delete_currency_rate',
  'upsert_tax_profile',
  'delete_tax_profile',
  'upsert_integration_connection',
  'delete_integration_connection',
  'save_workflow_graph',
  'log_webhook_drift_incident',
  'apply_webhook_drift_auto_fix',
  'create_commerce_document',
  'create_payment_link',
  'mark_payment_link_paid_and_win_deal',
  'record_payment_webhook_event',
  'upsert_broadcast_campaign',
  'stage_broadcast_recipients',
  'save_ab_experiment',
  'assign_ab_experiment_variant',
  'record_ab_experiment_outcome',
] as const

const P4_REQUIRED_COLUMNS: Record<(typeof P4_TABLES)[number], string[]> = {
  branches: [
    'id', 'organization_id', 'name', 'code', 'country_code', 'city', 'timezone',
    'default_currency', 'tax_number', 'address', 'is_active', 'created_at',
  ],
  currency_rates: [
    'id', 'organization_id', 'base_currency', 'quote_currency', 'rate', 'updated_at',
  ],
  tax_profiles: [
    'id', 'organization_id', 'name', 'country_code', 'rate_bps', 'tax_inclusive',
    'is_default', 'created_at',
  ],
  integration_connections: [
    'id', 'organization_id', 'provider', 'name', 'config', 'secret_id', 'webhook_key',
    'last_schema_snapshot', 'status', 'created_at', 'updated_at',
  ],
  workflow_graphs: [
    'id', 'organization_id', 'rule_id', 'version', 'nodes', 'edges',
    'last_sync_source', 'updated_at',
  ],
  webhook_drift_incidents: [
    'id', 'organization_id', 'connection_id', 'incident_type', 'status_code',
    'diagnosis_ar', 'original_payload_sample', 'proposed_patch', 'retry_count',
    'status', 'created_at', 'resolved_at',
  ],
  commerce_documents: [
    'id', 'organization_id', 'branch_id', 'record_id', 'conversation_id', 'doc_type',
    'doc_number', 'currency', 'subtotal_minor', 'tax_minor', 'total_minor',
    'tax_rate_bps', 'tax_inclusive', 'line_items', 'branding', 'status', 'due_at',
    'paid_at', 'created_at',
  ],
  payment_links: [
    'id', 'organization_id', 'document_id', 'provider', 'external_payment_id',
    'checkout_url', 'amount_minor', 'currency', 'status', 'created_at', 'paid_at',
  ],
  payment_webhook_events: [
    'id', 'organization_id', 'provider', 'external_event_id', 'payment_link_id',
    'event_type', 'payload', 'processed_at',
  ],
  broadcast_campaigns: [
    'id', 'organization_id', 'name', 'segment_filter', 'template_body',
    'quiet_hours_start', 'quiet_hours_end', 'timezone', 'max_per_minute',
    'status', 'scheduled_for', 'stats', 'created_at', 'updated_at',
  ],
  broadcast_recipients: [
    'id', 'organization_id', 'campaign_id', 'record_id', 'phone', 'rendered_body',
    'scheduled_for', 'status', 'error', 'sent_at',
  ],
  ab_experiments: [
    'id', 'organization_id', 'name', 'goal', 'variant_a_body', 'variant_b_body',
    'traffic_split_pct', 'min_sample_size', 'winner', 'auto_promote', 'status',
    'created_at', 'concluded_at',
  ],
  ab_assignments: [
    'id', 'organization_id', 'experiment_id', 'conversation_id', 'variant',
    'replied', 'converted', 'created_at',
  ],
}

describe('P4 power-and-commerce RLS and RPCs', () => {
  it('isolates every P4 table, blocks direct writes, and completes payments atomically and idempotently', async () => {
    const db = await createP0Database()
    await setAuthUser(db, OWNER_A)
    await db.exec(`select create_organization('P4 A', 'p4-a')`)
    const orgId = (await db.query<{ id: string }>(
      `select id from organizations where slug = 'p4-a'`,
    )).rows[0]!.id

    const branchId = (await db.query<{ id: string }>(`
      select upsert_branch(
        '${orgId}', gen_random_uuid(), 'Riyadh', 'RUH', 'SA', 'Riyadh',
        'Asia/Riyadh', 'USD', 'VAT-123',
        '{"line1":"King Road","city":"Riyadh"}'::jsonb, true
      ) as id
    `)).rows[0]!.id
    const removableBranchId = (await db.query<{ id: string }>(`
      select upsert_branch('${orgId}', gen_random_uuid(), 'Temporary', 'TMP', 'SA',
        'Jeddah', 'Asia/Riyadh', 'USD', null, '{}'::jsonb, true) as id
    `)).rows[0]!.id
    await db.exec(`
      select upsert_branch('${orgId}', '${branchId}', 'Riyadh HQ', 'RUH', 'SA', 'Riyadh',
        'Asia/Riyadh', 'USD', 'VAT-123', '{"line1":"King Road"}'::jsonb, true);
      select delete_branch('${orgId}', '${removableBranchId}');
    `)
    expect((await db.query<{ name: string }>(`
      select name from branches where id = '${branchId}'
    `)).rows[0]!.name).toBe('Riyadh HQ')
    const rateId = (await db.query<{ id: string }>(`
      select upsert_currency_rate('${orgId}', gen_random_uuid(), 'SAR', 'USD', 0.267, now()) as id
    `)).rows[0]!.id
    await db.exec(`
      select upsert_currency_rate('${orgId}', '${rateId}', 'SAR', 'USD', 0.268, now());
    `)
    expect((await db.query<{ rate: string }>(`
      select rate from currency_rates where id = '${rateId}'
    `)).rows[0]!.rate).toBe('0.26800000')
    const removableRateId = (await db.query<{ id: string }>(`
      select upsert_currency_rate('${orgId}', gen_random_uuid(), 'EUR', 'USD', 1.08, now()) as id
    `)).rows[0]!.id
    const taxProfileId = (await db.query<{ id: string }>(`
      select upsert_tax_profile('${orgId}', gen_random_uuid(), 'KSA VAT', 'SA',
        1500, false, true, true) as id
    `)).rows[0]!.id
    const removableTaxProfileId = (await db.query<{ id: string }>(`
      select upsert_tax_profile('${orgId}', gen_random_uuid(), 'Temporary VAT', 'EG',
        1400, false, false, true) as id
    `)).rows[0]!.id
    await db.exec(`
      select upsert_tax_profile('${orgId}', '${taxProfileId}', 'KSA VAT updated', 'SA',
        1500, false, true, true);
      select delete_tax_profile('${orgId}', '${removableTaxProfileId}');
      select delete_currency_rate('${orgId}', '${removableRateId}');
    `)
    const connectionId = (await db.query<{ id: string }>(`
      select upsert_integration_connection(
        '${orgId}', gen_random_uuid(), 'custom_rest', 'Store API',
        '{"baseUrl":"https://api.example.test"}'::jsonb, null, null, '{}'::jsonb, 'active'
      ) as id
    `)).rows[0]!.id
    await db.exec(`
      select upsert_integration_connection('${orgId}', '${connectionId}', 'custom_rest',
        'Store API updated', '{"baseUrl":"https://api.example.test/v2"}'::jsonb,
        null, null, '{}'::jsonb, 'active');
    `)
    const removableConnectionId = (await db.query<{ id: string }>(`
      select upsert_integration_connection(
        '${orgId}', gen_random_uuid(), 'custom_graphql', 'Temporary API',
        '{"baseUrl":"https://graphql.example.test"}'::jsonb, null, null, '{}'::jsonb, 'paused'
      ) as id
    `)).rows[0]!.id
    await db.exec(`select delete_integration_connection('${orgId}', '${removableConnectionId}')`)
    const graphId = (await db.query<{ id: string }>(`
      select save_workflow_graph('${orgId}', gen_random_uuid(), null,
        '[{"id":"trigger"}]'::jsonb, '[]'::jsonb, 'chat', 1) as id
    `)).rows[0]!.id
    await db.exec(`
      select save_workflow_graph('${orgId}', '${graphId}', null,
        '[{"id":"trigger"},{"id":"action"}]'::jsonb, '[{"from":"trigger","to":"action"}]'::jsonb,
        'canvas', 2)
    `)
    expect((await db.query<{ version: number }>(`
      select version from workflow_graphs where id = '${graphId}'
    `)).rows[0]!.version).toBe(2)
    const incidentId = (await db.query<{ id: string }>(`
      select log_webhook_drift_incident('${orgId}', '${connectionId}', 'evt-drift-1',
        'schema_drift', 200, 'تم اكتشاف تغيير في مخطط الحدث.',
        '{"order":{"total":"100"}}'::jsonb, '{"fieldMap":{"total":"amount"}}'::jsonb, 0, 'open') as id
    `)).rows[0]!.id
    await db.exec(`
      select apply_webhook_drift_auto_fix('${orgId}', '${incidentId}',
        '{"fieldMap":{"total":"amount"}}'::jsonb, 'تم تطبيق مطابقة الحقل بأمان.');
    `)
    expect((await db.query<{ status: string }>(`
      select status from webhook_drift_incidents where id = '${incidentId}'
    `)).rows[0]!.status).toBe('auto_fixed')
    expect((await db.query<{ name: string }>(`
      select name from integration_connections where id = '${connectionId}'
    `)).rows[0]!.name).toBe('Store API updated')

    const blueprintId = (await db.query<{ id: string }>(`
      select save_system_blueprint('${orgId}',
        '{"crm_entities":[{"key":"deals","display_name":"Deals","fields":["name"]}]}') as id
    `)).rows[0]!.id
    await db.exec(`select sync_crm_entities_from_blueprint('${orgId}', '${blueprintId}')`)
    const entityId = (await db.query<{ id: string }>(`
      select id from crm_entities where organization_id = '${orgId}' and entity_key = 'deals'
    `)).rows[0]!.id
    const recordId = (await db.query<{ id: string }>(`
      select upsert_crm_record('${orgId}', '${entityId}', '{"name":"P4 deal"}') as id
    `)).rows[0]!.id
    const documentId = (await db.query<{ id: string }>(`
      select create_commerce_document(
        '${orgId}', gen_random_uuid(), '${branchId}', '${recordId}', null,
        'invoice', 'P4-INV-001', 'USD', 10000, 0, 10000, 0, false,
        '[{"name":"Service","quantity":1,"unit_price_minor":10000}]'::jsonb,
        '{"organization_name":"P4 A","primary_color":"#00d4ff"}'::jsonb,
        'sent', null, 'p4-document-1'
      ) as id
    `)).rows[0]!.id
    const paymentLinkId = (await db.query<{ id: string }>(`
      select create_payment_link(
        '${orgId}', gen_random_uuid(), '${documentId}', 'stripe',
        'payment-p4-1', 'https://pay.example.test/p4-1', 10000, 'USD',
        'pending', 'p4-payment-link-1', null
      ) as id
    `)).rows[0]!.id
    const firstEventId = (await db.query<{ id: string }>(`
      select mark_payment_link_paid_and_win_deal(
        '${orgId}', '${paymentLinkId}', 'stripe', 'evt-p4-paid-1',
        '{"amount_minor":10000,"currency":"USD"}'::jsonb
      ) as id
    `)).rows[0]!.id
    const duplicateEventId = (await db.query<{ id: string }>(`
      select mark_payment_link_paid_and_win_deal(
        '${orgId}', '${paymentLinkId}', 'stripe', 'evt-p4-paid-1',
        '{"amount_minor":10000,"currency":"USD"}'::jsonb
      ) as id
    `)).rows[0]!.id
    expect(duplicateEventId).toBe(firstEventId)
    expect((await db.query<{ status: string }>(`
      select status from payment_links where id = '${paymentLinkId}'
    `)).rows[0]!.status).toBe('paid')
    expect((await db.query<{ status: string }>(`
      select status from commerce_documents where id = '${documentId}'
    `)).rows[0]!.status).toBe('paid')
    expect((await db.query<{ paid_at: string | null }>(`
      select paid_at from commerce_documents where id = '${documentId}'
    `)).rows[0]!.paid_at).not.toBeNull()
    expect((await db.query<{ stage: string }>(`
      select stage::text as stage from crm_records where id = '${recordId}'
    `)).rows[0]!.stage).toBe('won')
    expect((await db.query<{ count: number }>(`
      select count(*) as count from crm_activities
      where organization_id = '${orgId}' and record_id = '${recordId}' and activity_type = 'note'
    `)).rows[0]!.count).toBe(1)
    expect((await db.query<{ estimated_revenue_usd: string }>(`
      select estimated_revenue_usd from roi_metrics_daily
      where organization_id = '${orgId}' and metric_date = current_date
    `)).rows[0]!.estimated_revenue_usd).toBe('100.00')
    expect((await db.query<{ processed_at: string | null }>(`
      select processed_at from payment_webhook_events
      where organization_id = '${orgId}' and external_event_id = 'evt-p4-paid-1'
    `)).rows[0]!.processed_at).not.toBeNull()

    await db.exec(`select upsert_whatsapp_channel('${orgId}', 'P4 channel', '+15557100001')`)
    const channelId = (await db.query<{ id: string }>(`
      select id from whatsapp_channels where organization_id = '${orgId}'
    `)).rows[0]!.id
    await db.exec(`
      select ingest_inbound_message('${orgId}', '${channelId}', 'p4-customer', 'Hello', 'p4-contact');
    `)
    const conversationId = (await db.query<{ id: string }>(`
      select id from conversations where organization_id = '${orgId}' and external_contact_id = 'p4-customer'
    `)).rows[0]!.id
    const campaignId = (await db.query<{ id: string }>(`
      select upsert_broadcast_campaign(
        '${orgId}', gen_random_uuid(), 'P4 campaign',
        '{"audience":"all"}'::jsonb, 'Hello',
        '21:00', '08:00', 'Asia/Riyadh', 10, 'draft',
        now() + interval '1 hour', '{}'::jsonb
      ) as id
    `)).rows[0]!.id
    const campaignFields = (await db.query<{
      segment_filter: Record<string, unknown>
      template_body: string
      scheduled_for: string | null
      quiet_hours_start: string
      quiet_hours_end: string
      max_per_minute: number
    }>(`
      select segment_filter, template_body, scheduled_for, quiet_hours_start,
        quiet_hours_end, max_per_minute
      from broadcast_campaigns where id = '${campaignId}'
    `)).rows[0]!
    expect(campaignFields.segment_filter).toEqual({ audience: 'all' })
    expect(campaignFields.template_body).toBe('Hello')
    expect(campaignFields.scheduled_for).not.toBeNull()
    expect(campaignFields.quiet_hours_start).toBe('21:00')
    expect(campaignFields.quiet_hours_end).toBe('08:00')
    expect(campaignFields.max_per_minute).toBe(10)
    expect((await db.query<{ staged: number }>(`
      select stage_broadcast_recipients('${orgId}', '${campaignId}',
        '[{"record_id":"${recordId}","phone":"+15557100002","rendered_body":"Hello","scheduled_for":"2026-12-27T22:00:00Z"}]'::jsonb) as staged
    `)).rows[0]!.staged).toBe(1)
    expect((await db.query<{ staged: number }>(`
      select stage_broadcast_recipients('${orgId}', '${campaignId}',
        '[{"record_id":"${recordId}","phone":"+15557100002","rendered_body":"Hello","scheduled_for":"2026-12-27T22:00:00Z"}]'::jsonb) as staged
    `)).rows[0]!.staged).toBe(0)
    expect((await db.query<{ status: string; scheduled_for: Date | null }>(`
      select status, scheduled_for from broadcast_recipients
      where organization_id = '${orgId}' and campaign_id = '${campaignId}'
    `)).rows[0]).toMatchObject({
      status: 'pending',
      scheduled_for: new Date('2026-12-27T22:00:00Z'),
    })
    const experimentId = (await db.query<{ id: string }>(`
      select save_ab_experiment(
        '${orgId}', gen_random_uuid(), 'P4 replies', 'reply',
        '{"a":"Hello A","b":"Hello B"}'::jsonb, 50, 30, null, true, 'running'
      ) as id
    `)).rows[0]!.id
    const assignmentId = (await db.query<{ id: string }>(`
      select assign_ab_experiment_variant('${orgId}', '${experimentId}', '${conversationId}') as id
    `)).rows[0]!.id
    expect((await db.query<{ id: string }>(`
      select assign_ab_experiment_variant('${orgId}', '${experimentId}', '${conversationId}') as id
    `)).rows[0]!.id).toBe(assignmentId)
    await db.exec(`
      select record_ab_experiment_outcome('${orgId}', '${assignmentId}',
        '{"replied":true,"converted":true}'::jsonb);
    `)
    expect((await db.query<{ variant: string; replied: boolean; converted: boolean }>(`
      select variant, replied, converted from ab_assignments where id = '${assignmentId}'
    `)).rows[0]).toMatchObject({ replied: true, converted: true })
    expect(['a', 'b']).toContain((await db.query<{ variant: string }>(`
      select variant from ab_assignments where id = '${assignmentId}'
    `)).rows[0]!.variant)
    expect((await db.query<{ variant_a_body: string; variant_b_body: string }>(`
      select variant_a_body, variant_b_body from ab_experiments where id = '${experimentId}'
    `)).rows[0]).toEqual({ variant_a_body: 'Hello A', variant_b_body: 'Hello B' })

    const recordPaymentId = (await db.query<{ id: string }>(`
      select record_payment_webhook_event('${orgId}', '${paymentLinkId}', 'stripe',
        'evt-p4-refund-1', 'refunded', '{"reason":"test"}'::jsonb) as id
    `)).rows[0]!.id
    expect(recordPaymentId).toBeTruthy()
    expect((await db.query<{ id: string }>(`
      select record_payment_webhook_event('${orgId}', '${paymentLinkId}', 'stripe',
        'evt-p4-refund-1', 'refunded', '{"reason":"test"}'::jsonb) as id
    `)).rows[0]!.id).toBe(recordPaymentId)
    expect((await db.query<{ status: string }>(`
      select status from payment_links where id = '${paymentLinkId}'
    `)).rows[0]!.status).toBe('paid')

    for (const table of P4_TABLES) {
      expect((await db.query<{ count: number }>(`
        select count(*) as count from ${table} where organization_id = '${orgId}'
      `)).rows[0]!.count, table).toBeGreaterThan(0)
      await expect(db.exec(
        `insert into ${table} (organization_id) values ('${orgId}')`,
      ), table).rejects.toThrow()
      await expect(db.exec(
        `update ${table} set organization_id = '${orgId}' where organization_id = '${orgId}'`,
      ), table).rejects.toThrow()
    }

    const rlsFlags = await db.query<{
      relname: string
      relrowsecurity: boolean
      relforcerowsecurity: boolean
    }>(`
      select relname, relrowsecurity, relforcerowsecurity from pg_class
      where relname = any(array[${P4_TABLES.map((table) => `'${table}'`).join(',')}])
    `)
    expect(rlsFlags.rows).toHaveLength(P4_TABLES.length)
    expect(rlsFlags.rows.every(({ relrowsecurity, relforcerowsecurity }) =>
      relrowsecurity && relforcerowsecurity)).toBe(true)
    const columnRows = await db.query<{ table_name: string; column_name: string }>(`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public'
        and table_name = any(array[${P4_TABLES.map((table) => `'${table}'`).join(',')}])
    `)
    const columnsByTable = new Map<string, Set<string>>()
    for (const column of columnRows.rows) {
      const columns = columnsByTable.get(column.table_name) ?? new Set<string>()
      columns.add(column.column_name)
      columnsByTable.set(column.table_name, columns)
    }
    for (const table of P4_TABLES) {
      const found = columnsByTable.get(table) ?? new Set<string>()
      for (const requiredColumn of P4_REQUIRED_COLUMNS[table]) {
        expect(found.has(requiredColumn), `${table}.${requiredColumn}`).toBe(true)
      }
    }
    const sizedColumns = await db.query<{
      table_name: string
      column_name: string
      data_type: string
      numeric_precision: number | null
      numeric_scale: number | null
    }>(`
      select table_name, column_name, data_type, numeric_precision, numeric_scale
      from information_schema.columns
      where table_schema = 'public' and (
        (table_name = 'currency_rates' and column_name = 'rate')
        or (table_name = 'ab_experiments' and column_name = 'traffic_split_pct')
        or (table_name = 'broadcast_campaigns' and column_name in ('quiet_hours_start','quiet_hours_end'))
        or (table_name = 'commerce_documents' and column_name in ('subtotal_minor','tax_minor','total_minor'))
      )
    `)
    const sizedColumn = (table: string, column: string) =>
      sizedColumns.rows.find((row) => row.table_name === table && row.column_name === column)
    expect(sizedColumn('currency_rates', 'rate')).toMatchObject({
      data_type: 'numeric',
      numeric_precision: 18,
      numeric_scale: 8,
    })
    expect(sizedColumn('ab_experiments', 'traffic_split_pct')).toMatchObject({
      data_type: 'integer',
    })
    expect(sizedColumn('broadcast_campaigns', 'quiet_hours_start')).toMatchObject({
      data_type: 'text',
    })
    for (const column of ['subtotal_minor', 'tax_minor', 'total_minor']) {
      expect(sizedColumn('commerce_documents', column)).toMatchObject({ data_type: 'bigint' })
    }
    const rpcFlags = await db.query<{
      proname: string
      prosecdef: boolean
      proconfig: string[] | null
    }>(`
      select proname, prosecdef, proconfig from pg_proc
      where pronamespace = 'public'::regnamespace
        and proname = any(array[${P4_RPCS.map((name) => `'${name}'`).join(',')}])
    `)
    expect(rpcFlags.rows.length).toBeGreaterThanOrEqual(P4_RPCS.length)
    expect(rpcFlags.rows.every(({ prosecdef, proconfig }) =>
      prosecdef && proconfig?.some((value) => value.replace(/\s/g, '') === 'search_path=public'))).toBe(true)
    expect((await db.query<{ count: number }>(`
      select count(*) as count from audit_logs where organization_id = '${orgId}'
    `)).rows[0]!.count).toBeGreaterThan(0)
    await expect(db.exec(`
      update audit_logs set action = 'tampered' where organization_id = '${orgId}'
    `)).rejects.toThrow()

    await expect(db.exec(`
      select record_payment_webhook_event('${orgId}', '${paymentLinkId}', 'stripe',
        'evt-p4-bad', 'paid', '{}'::jsonb)
    `)).rejects.toThrow(/INVALID_PAYMENT_WEBHOOK_EVENT/)
    await expect(db.exec(`
      select record_payment_webhook_event('${orgId}', '${paymentLinkId}', 'stripe',
        'evt-p4-refund-1', 'failed', '{}'::jsonb)
    `)).rejects.toThrow(/PAYMENT_EVENT_IDEMPOTENCY_CONFLICT/)
    await expect(db.exec(`
      select upsert_integration_connection('${orgId}', gen_random_uuid(), 'unknown_provider',
        'Bad', '{}'::jsonb, null, null, '{}'::jsonb, 'active')
    `)).rejects.toThrow(/INVALID_INTEGRATION_CONNECTION/)
    const viewerId = '71000000-0000-4000-8000-000000000002'
    await db.exec(`select add_or_update_member('${orgId}', '${viewerId}', 'viewer')`)

    await setAuthUser(db, viewerId)
    await expect(db.exec(`
      select upsert_branch('${orgId}', gen_random_uuid(), 'Viewer branch', 'VWR', 'SA',
        'Riyadh', 'Asia/Riyadh', 'USD', null, '{}'::jsonb, true)
    `)).rejects.toThrow(/FORBIDDEN/)
    await expect(db.exec(`
      select mark_payment_link_paid_and_win_deal('${orgId}', '${paymentLinkId}', 'stripe',
        'evt-viewer', '{}'::jsonb)
    `)).rejects.toThrow(/FORBIDDEN/)

    await setAuthUser(db, OWNER_B)
    await db.exec(`select create_organization('P4 B', 'p4-b')`)
    await expect(db.exec(`
      select mark_payment_link_paid_and_win_deal('${orgId}', '${paymentLinkId}', 'stripe',
        'evt-cross-tenant', '{}'::jsonb)
    `)).rejects.toThrow(/FORBIDDEN/)
    for (const table of P4_TABLES) {
      await expect(db.query(`select * from ${table}`), table).resolves.toMatchObject({ rows: [] })
    }
    await expect(db.exec(`
      select upsert_branch('${orgId}', gen_random_uuid(), 'Cross tenant', 'X',
        'US', 'New York', 'America/New_York', 'USD', null, '{}'::jsonb, true)
    `)).rejects.toThrow(/FORBIDDEN/)
  })
})
