import type { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'
import { createP0Database, setAuthUser } from '../helpers/pglite'

const OWNER_A = '74000000-0000-4000-8000-000000000001'
const VIEWER_A = '74000000-0000-4000-8000-000000000002'
const OWNER_B = '75000000-0000-4000-8000-000000000001'

const P4B_RPCS = [
  'record_connection_schema_snapshot',
  'apply_watchdog_incident_patch',
  'set_broadcast_campaign_status',
  'record_broadcast_delivery',
  'conclude_ab_experiment',
  'log_webhook_drift_incident',
  'stage_broadcast_recipients',
  'assign_ab_experiment_variant',
  'record_ab_experiment_outcome',
] as const

const TOUCHED_TABLES = [
  'integration_connections',
  'webhook_drift_incidents',
  'broadcast_campaigns',
  'broadcast_recipients',
  'ab_experiments',
  'ab_assignments',
] as const

let db: PGlite
let orgA = ''
let orgB = ''
let connectionId = ''
const recordIds: string[] = []
// Fixed ids keep A/B bucket assignment fully deterministic.
const conversationIds = Array.from({ length: 16 }, (_, index) =>
  `c4000000-0000-4000-8000-0000000000${(index + 1).toString(16).padStart(2, '0')}`)
const lateConversationIds = Array.from({ length: 4 }, (_, index) =>
  `d4000000-0000-4000-8000-00000000000${index + 1}`)
const EXP = {
  deterministic: 'e4000000-0000-4000-8000-000000000001',
  allA: 'e4000000-0000-4000-8000-000000000002',
  allB: 'e4000000-0000-4000-8000-000000000003',
  conclude: 'e4000000-0000-4000-8000-000000000004',
  guard: 'e4000000-0000-4000-8000-000000000005',
  noPromote: 'e4000000-0000-4000-8000-000000000006',
  noWinner: 'e4000000-0000-4000-8000-000000000007',
  draft: 'e4000000-0000-4000-8000-000000000008',
  authz: 'e4000000-0000-4000-8000-000000000009',
}
// Variants for conversationIds at traffic_split_pct = 50, precomputed once from the bucket formula.
const EXPECTED_VARIANTS: Record<string, string> = {
  [EXP.deterministic]: 'babbaabbaabbaabb',
  [EXP.conclude]: 'abbbaaaabaabbaab',
  [EXP.authz]: 'abbabbababbbaaab',
}

async function value<T>(sql: string): Promise<T> {
  return (await db.query<{ v: T }>(sql)).rows[0]!.v
}

async function asService<T>(run: () => Promise<T>): Promise<T> {
  await db.exec(`
    reset role;
    select set_config('request.jwt.claim.sub', '', false);
    select set_config('request.jwt.claim.role', 'service_role', false);
    set role service_role;
  `)
  try {
    return await run()
  } finally {
    await db.exec('reset role;')
  }
}

async function logIncident(eventKey: string, patch: object, connection: string | null = connectionId) {
  return value<string>(`
    select log_webhook_drift_incident('${orgA}', ${connection ? `'${connection}'` : 'null'},
      '${eventKey}', 'schema_drift', 200, 'diagnosis',
      '{"order":{"total":"100"}}'::jsonb, '${JSON.stringify(patch)}'::jsonb, 0, 'open') as v
  `)
}

async function createCampaign(name: string) {
  return value<string>(`
    select upsert_broadcast_campaign('${orgA}', gen_random_uuid(), '${name}',
      '{}'::jsonb, 'Hello', null, null, 'Asia/Riyadh', 10, 'draft', null, '{}'::jsonb) as v
  `)
}

async function createExperiment(
  id: string,
  name: string,
  split: number,
  options: { minSample?: number; winner?: string | null; autoPromote?: boolean; status?: string } = {},
) {
  const winner = options.winner ? `'${options.winner}'` : 'null'
  return value<string>(`
    select save_ab_experiment('${orgA}', '${id}', '${name}', 'reply',
      '{"a":"Hello A","b":"Hello B"}'::jsonb, ${split}, ${options.minSample ?? 1}, ${winner},
      ${options.autoPromote ?? true}, '${options.status ?? 'running'}') as v
  `)
}

async function assign(experimentId: string, conversationId: string) {
  return value<string>(`
    select assign_ab_experiment_variant('${orgA}', '${experimentId}', '${conversationId}') as v
  `)
}

async function variantString(experimentId: string) {
  const rows = (await db.query<{ conversation_id: string; variant: string }>(`
    select conversation_id, variant from ab_assignments where experiment_id = '${experimentId}'
  `)).rows
  const byConversation = new Map(rows.map((row) => [row.conversation_id, row.variant]))
  return conversationIds.map((id) => byConversation.get(id) ?? '-').join('')
}

beforeAll(async () => {
  db = await createP0Database()
  await setAuthUser(db, OWNER_A)
  await db.exec(`select create_organization('P4B A', 'p4b-a')`)
  orgA = (await db.query<{ id: string }>(
    `select id from organizations where slug = 'p4b-a'`,
  )).rows[0]!.id
  await db.exec(`select add_or_update_member('${orgA}', '${VIEWER_A}', 'viewer')`)
  await setAuthUser(db, OWNER_B)
  await db.exec(`select create_organization('P4B B', 'p4b-b')`)
  orgB = (await db.query<{ id: string }>(
    `select id from organizations where slug = 'p4b-b'`,
  )).rows[0]!.id

  await setAuthUser(db, OWNER_A)
  connectionId = await value<string>(`
    select upsert_integration_connection('${orgA}', gen_random_uuid(), 'custom_rest', 'Store API',
      '{"baseUrl":"https://api.example.test"}'::jsonb, null, null, '{}'::jsonb, 'active') as v
  `)
  const blueprintId = await value<string>(`
    select save_system_blueprint('${orgA}',
      '{"crm_entities":[{"key":"deals","display_name":"Deals","fields":["name"]}]}') as v
  `)
  await db.exec(`select sync_crm_entities_from_blueprint('${orgA}', '${blueprintId}')`)
  const entityId = await value<string>(`
    select id as v from crm_entities where organization_id = '${orgA}' and entity_key = 'deals'
  `)
  for (let index = 0; index < 5; index += 1) {
    recordIds.push(await value<string>(`
      select upsert_crm_record('${orgA}', '${entityId}', '{"name":"P4B deal ${index}"}') as v
    `))
  }
  await db.exec(`select upsert_whatsapp_channel('${orgA}', 'P4B channel', '+15557400001')`)
  const channelId = await value<string>(`
    select id as v from whatsapp_channels where organization_id = '${orgA}'
  `)
  // Setup-only inserts with fixed ids, executed as the table owner.
  await db.exec('reset role')
  for (const [index, id] of [...conversationIds, ...lateConversationIds].entries()) {
    await db.exec(`
      insert into conversations (id, organization_id, channel_id, external_contact_id)
      values ('${id}', '${orgA}', '${channelId}', 'p4b-contact-${index}')
    `)
  }
  await setAuthUser(db, OWNER_A)
}, 120_000)

describe('P4-B watchdog RPCs', () => {
  it('logs drift incidents and records snapshots as service_role, idempotently', async () => {
    const incidentId = await asService(() => logIncident('wd-service-1', { kind: 'pause_node' }))
    const duplicateId = await asService(() => logIncident('wd-service-1', { kind: 'pause_node' }))
    expect(duplicateId).toBe(incidentId)
    expect((await db.query<{ reported_by: string | null; organization_id: string }>(`
      select reported_by, organization_id from webhook_drift_incidents where id = '${incidentId}'
    `)).rows[0]).toEqual({ reported_by: null, organization_id: orgA })
    expect(await value<number>(`
      select count(*)::int as v from audit_logs
      where organization_id = '${orgA}' and action = 'webhook_drift.logged' and actor_type = 'system'
    `)).toBeGreaterThanOrEqual(1)

    await asService(() => db.exec(`
      select record_connection_schema_snapshot('${orgA}', '${connectionId}',
        '{"order.total":"string","order.id":"number"}'::jsonb)
    `))
    expect(await value<Record<string, string>>(`
      select last_schema_snapshot as v from integration_connections where id = '${connectionId}'
    `)).toEqual({ 'order.total': 'string', 'order.id': 'number' })
    await db.exec(`
      select record_connection_schema_snapshot('${orgA}', '${connectionId}',
        '{"order.total":"string","order.id":"number"}'::jsonb)
    `)
    for (const snapshot of [`'[]'`, `'{"a":1}'`, `'{"a":{"b":"c"}}'`, 'null']) {
      await expect(db.exec(`
        select record_connection_schema_snapshot('${orgA}', '${connectionId}', ${snapshot}::jsonb)
      `), snapshot).rejects.toThrow(/INVALID_SCHEMA_SNAPSHOT/)
    }
    await expect(db.exec(`
      select record_connection_schema_snapshot('${orgA}', gen_random_uuid(), '{}'::jsonb)
    `)).rejects.toThrow(/CONNECTION_NOT_FOUND/)
    await setAuthUser(db, VIEWER_A)
    await expect(db.exec(`
      select record_connection_schema_snapshot('${orgA}', '${connectionId}', '{}'::jsonb)
    `)).rejects.toThrow(/FORBIDDEN/)
    await expect(db.exec(`
      select log_webhook_drift_incident('${orgA}', null, 'wd-viewer', 'timeout', null, 'x',
        '{}'::jsonb, '{}'::jsonb, 0, 'open')
    `)).rejects.toThrow(/FORBIDDEN/)
    await setAuthUser(db, OWNER_B)
    await expect(db.exec(`
      select record_connection_schema_snapshot('${orgB}', '${connectionId}', '{}'::jsonb)
    `)).rejects.toThrow(/CONNECTION_NOT_FOUND/)
    await setAuthUser(db, OWNER_A)
  })

  it('applies a field_remap patch to config and snapshot atomically', async () => {
    await db.exec(`
      select record_connection_schema_snapshot('${orgA}', '${connectionId}',
        '{"order.total":"string","order.id":"number"}'::jsonb)
    `)
    const incidentId = await logIncident('wd-remap-1', {
      kind: 'field_remap',
      remaps: [{ from: 'order.total', to: 'order.amount' }],
    })
    expect(await value<string>(`
      select apply_watchdog_incident_patch('${orgA}', '${incidentId}') as v
    `)).toBe('field_remap')
    const connection = (await db.query<{
      config: { field_map?: Record<string, string>; baseUrl?: string }
      last_schema_snapshot: Record<string, string>
    }>(`select config, last_schema_snapshot from integration_connections where id = '${connectionId}'`)).rows[0]!
    expect(connection.config.field_map).toEqual({ 'order.total': 'order.amount' })
    expect(connection.config.baseUrl).toBe('https://api.example.test')
    expect(connection.last_schema_snapshot).toEqual({ 'order.amount': 'string', 'order.id': 'number' })
    expect((await db.query<{ status: string; retry_count: number; resolved_at: Date | null }>(`
      select status, retry_count, resolved_at from webhook_drift_incidents where id = '${incidentId}'
    `)).rows[0]).toMatchObject({ status: 'auto_fixed', retry_count: 1 })
    expect((await db.query<{ resolved_at: Date | null }>(`
      select resolved_at from webhook_drift_incidents where id = '${incidentId}'
    `)).rows[0]!.resolved_at).not.toBeNull()
    expect(await value<number>(`
      select count(*)::int as v from audit_logs
      where organization_id = '${orgA}' and action = 'watchdog.patch_applied'
        and resource_id = '${incidentId}' and metadata ->> 'kind' = 'field_remap'
    `)).toBe(1)
    await expect(db.exec(`
      select apply_watchdog_incident_patch('${orgA}', '${incidentId}')
    `)).rejects.toThrow(/OPEN_DRIFT_INCIDENT_NOT_FOUND/)
  })

  it('applies retry_policy and pause_node patches and rejects bad patches without side effects', async () => {
    const retryId = await logIncident('wd-retry-1', {
      kind: 'retry_policy', maxAttempts: 4, nextDelayMs: 2500, strategy: 'exponential',
    })
    expect(await value<string>(`
      select apply_watchdog_incident_patch('${orgA}', '${retryId}') as v
    `)).toBe('retry_policy')
    expect(await value<Record<string, unknown>>(`
      select config -> 'retry_policy' as v from integration_connections where id = '${connectionId}'
    `)).toEqual({ maxAttempts: 4, nextDelayMs: 2500, strategy: 'exponential' })

    const badPolicyId = await logIncident('wd-retry-bad', {
      kind: 'retry_policy', maxAttempts: 11, nextDelayMs: 100, strategy: 'fixed',
    })
    await expect(db.exec(`
      select apply_watchdog_incident_patch('${orgA}', '${badPolicyId}')
    `)).rejects.toThrow(/INVALID_WATCHDOG_PATCH/)
    const fractionalId = await logIncident('wd-retry-frac', {
      kind: 'retry_policy', maxAttempts: 2.5, nextDelayMs: 100, strategy: 'fixed',
    })
    await expect(db.exec(`
      select apply_watchdog_incident_patch('${orgA}', '${fractionalId}')
    `)).rejects.toThrow(/INVALID_WATCHDOG_PATCH/)
    const unknownId = await logIncident('wd-unknown', { kind: 'drop_database' })
    await expect(db.exec(`
      select apply_watchdog_incident_patch('${orgA}', '${unknownId}')
    `)).rejects.toThrow(/INVALID_WATCHDOG_PATCH/)
    expect((await db.query<{ status: string }>(`
      select status from webhook_drift_incidents where id = '${unknownId}'
    `)).rows[0]!.status).toBe('open')
    const orphanId = await logIncident('wd-orphan', { kind: 'pause_node' }, null)
    await expect(db.exec(`
      select apply_watchdog_incident_patch('${orgA}', '${orphanId}')
    `)).rejects.toThrow(/INCIDENT_CONNECTION_REQUIRED/)

    const pauseId = await logIncident('wd-pause-1', { kind: 'pause_node' })
    expect(await value<string>(`
      select apply_watchdog_incident_patch('${orgA}', '${pauseId}') as v
    `)).toBe('pause_node')
    expect(await value<string>(`
      select status as v from integration_connections where id = '${connectionId}'
    `)).toBe('paused')
    expect(await value<string>(`
      select status as v from webhook_drift_incidents where id = '${pauseId}'
    `)).toBe('auto_fixed')
  })

  it('denies patch application to viewers, other tenants, and service_role', async () => {
    const incidentId = await logIncident('wd-authz-1', { kind: 'pause_node' })
    await setAuthUser(db, VIEWER_A)
    await expect(db.exec(`
      select apply_watchdog_incident_patch('${orgA}', '${incidentId}')
    `)).rejects.toThrow(/FORBIDDEN/)
    await setAuthUser(db, OWNER_B)
    await expect(db.exec(`
      select apply_watchdog_incident_patch('${orgA}', '${incidentId}')
    `)).rejects.toThrow(/FORBIDDEN/)
    await expect(db.exec(`
      select apply_watchdog_incident_patch('${orgB}', '${incidentId}')
    `)).rejects.toThrow(/OPEN_DRIFT_INCIDENT_NOT_FOUND/)
    await expect(asService(() => db.exec(`
      select apply_watchdog_incident_patch('${orgA}', '${incidentId}')
    `))).rejects.toThrow(/permission denied/)
    // Supabase grants service_role execute by default, so the in-function guard must hold on its own.
    await db.exec(`
      reset role;
      grant execute on function apply_watchdog_incident_patch(uuid, uuid) to service_role;
    `)
    await expect(asService(() => db.exec(`
      select apply_watchdog_incident_patch('${orgA}', '${incidentId}')
    `))).rejects.toThrow(/FORBIDDEN/)
    await db.exec(`revoke execute on function apply_watchdog_incident_patch(uuid, uuid) from service_role`)
    await setAuthUser(db, OWNER_A)
    expect(await value<string>(`
      select status as v from webhook_drift_incidents where id = '${incidentId}'
    `)).toBe('open')
  })
})

describe('P4-B broadcast RPCs', () => {
  it('stages recipients with explicit statuses and rejects invalid ones', async () => {
    const campaignId = await createCampaign('Stage campaign')
    const staged = await value<number>(`
      select stage_broadcast_recipients('${orgA}', '${campaignId}', '[
        {"record_id":"${recordIds[0]}","phone":"+15557400101","rendered_body":"Hi"},
        {"record_id":"${recordIds[1]}","phone":"+15557400102","rendered_body":"Hi","status":"skipped_opt_out"},
        {"record_id":"${recordIds[2]}","phone":"+15557400103","rendered_body":"Hi","status":"deferred_quiet_hours",
          "scheduled_for":"2026-12-28T06:00:00Z"}
      ]'::jsonb) as v
    `)
    expect(staged).toBe(3)
    const rows = (await db.query<{ record_id: string; status: string }>(`
      select record_id, status from broadcast_recipients where campaign_id = '${campaignId}'
    `)).rows
    const statusOf = (recordId: string | undefined) => rows.find((row) => row.record_id === recordId)?.status
    expect(statusOf(recordIds[0])).toBe('pending')
    expect(statusOf(recordIds[1])).toBe('skipped_opt_out')
    expect(statusOf(recordIds[2])).toBe('deferred_quiet_hours')
    for (const status of ['sent', 'failed', 'bogus', '']) {
      await expect(db.exec(`
        select stage_broadcast_recipients('${orgA}', '${campaignId}', '[
          {"record_id":"${recordIds[3]}","phone":"+15557400104","rendered_body":"Hi","status":"${status}"}
        ]'::jsonb)
      `), status).rejects.toThrow(/INVALID_RECIPIENT/)
    }
    await expect(db.exec(`
      select stage_broadcast_recipients('${orgA}', '${campaignId}', '[
        {"record_id":"${recordIds[3]}","phone":"+15557400104","rendered_body":"Hi","status":5}
      ]'::jsonb)
    `)).rejects.toThrow(/INVALID_RECIPIENT/)
    expect(await value<number>(`
      select count(*)::int as v from broadcast_recipients where campaign_id = '${campaignId}'
    `)).toBe(3)
    await setAuthUser(db, VIEWER_A)
    await expect(db.exec(`
      select stage_broadcast_recipients('${orgA}', '${campaignId}', '[]'::jsonb)
    `)).rejects.toThrow(/FORBIDDEN/)
    await setAuthUser(db, OWNER_A)
  })

  it('enforces campaign status transitions and merges stats', async () => {
    const campaignId = await createCampaign('Transition campaign')
    const setStatus = (status: string, stats = 'null') => db.exec(`
      select set_broadcast_campaign_status('${orgA}', '${campaignId}', '${status}', ${stats}::jsonb)
    `)
    const statusNow = () => value<string>(`
      select status as v from broadcast_campaigns where id = '${campaignId}'
    `)
    await expect(setStatus('running')).rejects.toThrow(/INVALID_CAMPAIGN_TRANSITION/)
    await expect(setStatus('completed')).rejects.toThrow(/INVALID_CAMPAIGN_TRANSITION/)
    await expect(setStatus('bogus')).rejects.toThrow(/INVALID_CAMPAIGN_STATUS/)
    await expect(setStatus('scheduled', `'[]'`)).rejects.toThrow(/INVALID_CAMPAIGN_STATS/)
    await setStatus('draft')
    expect(await statusNow()).toBe('draft')
    await setStatus('scheduled', `'{"queued":3}'`)
    await expect(setStatus('draft')).rejects.toThrow(/INVALID_CAMPAIGN_TRANSITION/)
    await setStatus('running', `'{"started":true}'`)
    await setStatus('running', `'{"ignored":true}'`)
    expect(await value<Record<string, unknown>>(`
      select stats as v from broadcast_campaigns where id = '${campaignId}'
    `)).toEqual({ queued: 3, started: true })
    await setStatus('paused')
    await expect(setStatus('completed')).rejects.toThrow(/INVALID_CAMPAIGN_TRANSITION/)
    await expect(setStatus('draft')).rejects.toThrow(/INVALID_CAMPAIGN_TRANSITION/)
    await setStatus('running')
    await setStatus('completed', `'{"sent":9}'`)
    expect(await value<Record<string, unknown>>(`
      select stats as v from broadcast_campaigns where id = '${campaignId}'
    `)).toEqual({ queued: 3, started: true, sent: 9 })
    await expect(setStatus('running')).rejects.toThrow(/INVALID_CAMPAIGN_TRANSITION/)

    const shortcutId = await createCampaign('Shortcut campaign')
    await db.exec(`
      select set_broadcast_campaign_status('${orgA}', '${shortcutId}', 'scheduled');
      select set_broadcast_campaign_status('${orgA}', '${shortcutId}', 'completed');
    `)
    await asService(() => db.exec(`
      select set_broadcast_campaign_status('${orgA}', '${shortcutId}', 'completed')
    `))
    await setAuthUser(db, VIEWER_A)
    await expect(db.exec(`
      select set_broadcast_campaign_status('${orgA}', '${campaignId}', 'completed')
    `)).rejects.toThrow(/FORBIDDEN/)
    await setAuthUser(db, OWNER_B)
    await expect(db.exec(`
      select set_broadcast_campaign_status('${orgB}', '${campaignId}', 'completed')
    `)).rejects.toThrow(/BROADCAST_CAMPAIGN_NOT_FOUND/)
    await setAuthUser(db, OWNER_A)
  })

  it('records deliveries, protects final states, and completes the campaign', async () => {
    const campaignId = await createCampaign('Delivery campaign')
    await db.exec(`
      select stage_broadcast_recipients('${orgA}', '${campaignId}', '[
        {"record_id":"${recordIds[0]}","phone":"+15557400201","rendered_body":"Hi"},
        {"record_id":"${recordIds[1]}","phone":"+15557400202","rendered_body":"Hi","status":"skipped_opt_out"},
        {"record_id":"${recordIds[2]}","phone":"+15557400203","rendered_body":"Hi","status":"deferred_quiet_hours"}
      ]'::jsonb);
      select set_broadcast_campaign_status('${orgA}', '${campaignId}', 'scheduled');
      select set_broadcast_campaign_status('${orgA}', '${campaignId}', 'running');
    `)
    const recipientId = async (recordId: string | undefined) => value<string>(`
      select id as v from broadcast_recipients
      where campaign_id = '${campaignId}' and record_id = '${recordId}'
    `)
    const pendingId = await recipientId(recordIds[0])
    const optOutId = await recipientId(recordIds[1])
    const deferredId = await recipientId(recordIds[2])
    const campaignStatus = () => value<string>(`
      select status as v from broadcast_campaigns where id = '${campaignId}'
    `)

    await expect(db.exec(`
      select record_broadcast_delivery('${orgA}', '${pendingId}', 'bogus')
    `)).rejects.toThrow(/INVALID_DELIVERY_STATUS/)
    await expect(db.exec(`
      select record_broadcast_delivery('${orgA}', gen_random_uuid(), 'sent')
    `)).rejects.toThrow(/BROADCAST_RECIPIENT_NOT_FOUND/)
    await setAuthUser(db, OWNER_B)
    await expect(db.exec(`
      select record_broadcast_delivery('${orgB}', '${pendingId}', 'sent')
    `)).rejects.toThrow(/BROADCAST_RECIPIENT_NOT_FOUND/)
    await setAuthUser(db, VIEWER_A)
    await expect(db.exec(`
      select record_broadcast_delivery('${orgA}', '${pendingId}', 'sent')
    `)).rejects.toThrow(/FORBIDDEN/)
    await setAuthUser(db, OWNER_A)

    await db.exec(`select record_broadcast_delivery('${orgA}', '${pendingId}', 'sent', 'ignored')`)
    const sent = (await db.query<{ status: string; sent_at: Date | null; error: string | null }>(`
      select status, sent_at, error from broadcast_recipients where id = '${pendingId}'
    `)).rows[0]!
    expect(sent.status).toBe('sent')
    expect(sent.sent_at).not.toBeNull()
    expect(sent.error).toBeNull()
    expect(await campaignStatus()).toBe('running')
    await db.exec(`select record_broadcast_delivery('${orgA}', '${pendingId}', 'sent')`)
    expect((await db.query<{ sent_at: Date | null }>(`
      select sent_at from broadcast_recipients where id = '${pendingId}'
    `)).rows[0]!.sent_at).toEqual(sent.sent_at)
    for (const status of ['failed', 'pending', 'deferred_quiet_hours', 'skipped_opt_out']) {
      await expect(db.exec(`
        select record_broadcast_delivery('${orgA}', '${pendingId}', '${status}')
      `), status).rejects.toThrow(/RECIPIENT_ALREADY_FINAL/)
    }
    await expect(db.exec(`
      select record_broadcast_delivery('${orgA}', '${optOutId}', 'pending')
    `)).rejects.toThrow(/RECIPIENT_ALREADY_FINAL/)

    await db.exec(`
      select record_broadcast_delivery('${orgA}', '${deferredId}', 'pending', null,
        '2026-12-29T08:00:00Z')
    `)
    expect((await db.query<{ status: string; scheduled_for: Date | null }>(`
      select status, scheduled_for from broadcast_recipients where id = '${deferredId}'
    `)).rows[0]).toEqual({ status: 'pending', scheduled_for: new Date('2026-12-29T08:00:00Z') })
    expect(await campaignStatus()).toBe('running')
    await db.exec(`
      select record_broadcast_delivery('${orgA}', '${deferredId}', 'failed', '${'e'.repeat(700)}')
    `)
    expect(await value<number>(`
      select length(error)::int as v from broadcast_recipients where id = '${deferredId}'
    `)).toBe(500)
    expect(await campaignStatus()).toBe('completed')
    expect(await value<Record<string, number>>(`
      select stats as v from broadcast_campaigns where id = '${campaignId}'
    `)).toMatchObject({ sent: 1, failed: 1, skipped_opt_out: 1 })
    await expect(db.exec(`
      select record_broadcast_delivery('${orgA}', '${deferredId}', 'sent')
    `)).rejects.toThrow(/RECIPIENT_ALREADY_FINAL/)
  })

  it('lets service_role run a campaign and does not complete paused campaigns', async () => {
    const campaignId = await createCampaign('Worker campaign')
    await db.exec(`
      select stage_broadcast_recipients('${orgA}', '${campaignId}', '[
        {"record_id":"${recordIds[3]}","phone":"+15557400301","rendered_body":"Hi"}
      ]'::jsonb);
    `)
    const recipientId = await value<string>(`
      select id as v from broadcast_recipients where campaign_id = '${campaignId}'
    `)
    await asService(() => db.exec(`
      select set_broadcast_campaign_status('${orgA}', '${campaignId}', 'scheduled');
      select set_broadcast_campaign_status('${orgA}', '${campaignId}', 'running');
      select set_broadcast_campaign_status('${orgA}', '${campaignId}', 'paused');
      select record_broadcast_delivery('${orgA}', '${recipientId}', 'sent');
    `))
    expect(await value<string>(`
      select status as v from broadcast_campaigns where id = '${campaignId}'
    `)).toBe('paused')
    await db.exec(`select set_broadcast_campaign_status('${orgA}', '${campaignId}', 'running')`)
    const secondCampaignId = await createCampaign('Worker campaign 2')
    await db.exec(`
      select stage_broadcast_recipients('${orgA}', '${secondCampaignId}', '[
        {"record_id":"${recordIds[4]}","phone":"+15557400302","rendered_body":"Hi"}
      ]'::jsonb);
      select set_broadcast_campaign_status('${orgA}', '${secondCampaignId}', 'scheduled');
      select set_broadcast_campaign_status('${orgA}', '${secondCampaignId}', 'running');
    `)
    const secondRecipientId = await value<string>(`
      select id as v from broadcast_recipients where campaign_id = '${secondCampaignId}'
    `)
    await asService(() => db.exec(`
      select record_broadcast_delivery('${orgA}', '${secondRecipientId}', 'sent')
    `))
    expect(await value<string>(`
      select status as v from broadcast_campaigns where id = '${secondCampaignId}'
    `)).toBe('completed')
    expect(await value<number>(`
      select count(*)::int as v from audit_logs
      where organization_id = '${orgA}' and action = 'broadcast_recipient.delivery_recorded'
        and actor_type = 'system'
    `)).toBeGreaterThanOrEqual(2)
  })
})

describe('P4-B A/B experiment RPCs', () => {
  it('assigns deterministically and stickily using the TypeScript bucket formula', async () => {
    const experimentId = EXP.deterministic
    await createExperiment(experimentId, 'Deterministic', 50)
    const firstIds: string[] = []
    for (const conversationId of conversationIds) {
      firstIds.push(await assign(experimentId, conversationId))
    }
    for (const [index, conversationId] of conversationIds.entries()) {
      expect(await assign(experimentId, conversationId)).toBe(firstIds[index])
    }
    const rows = (await db.query<{ conversation_id: string; variant: string; sql_variant: string }>(`
      select a.conversation_id, a.variant,
        case when ((('x' || substr(md5(a.experiment_id::text || ':' || a.conversation_id::text), 1, 8))
          ::bit(32)::bigint) % 10000) / 100.0 < e.traffic_split_pct then 'a' else 'b' end as sql_variant
      from ab_assignments a join ab_experiments e on e.id = a.experiment_id
      where a.experiment_id = '${experimentId}'
    `)).rows
    expect(rows).toHaveLength(16)
    for (const row of rows) expect(row.variant).toBe(row.sql_variant)
    expect(await variantString(experimentId)).toBe(EXPECTED_VARIANTS[experimentId])
    expect(await value<number>(`
      select count(*)::int as v from audit_logs
      where organization_id = '${orgA}' and action = 'ab_experiment.variant_assigned'
        and metadata ->> 'experiment_id' = '${experimentId}'
    `)).toBe(16)
  })

  it('honours the 100% and 0% traffic splits', async () => {
    const allA = EXP.allA
    const allB = EXP.allB
    await createExperiment(allA, 'All A', 100)
    await createExperiment(allB, 'All B', 0)
    for (const conversationId of conversationIds.slice(0, 8)) {
      await assign(allA, conversationId)
      await assign(allB, conversationId)
    }
    expect(await value<number>(`
      select count(*) filter (where variant = 'a')::int as v from ab_assignments where experiment_id = '${allA}'
    `)).toBe(8)
    expect(await value<number>(`
      select count(*) filter (where variant = 'b')::int as v from ab_assignments where experiment_id = '${allB}'
    `)).toBe(8)
    await expect(db.exec(`
      select conclude_ab_experiment('${orgA}', '${allA}', 'a')
    `)).rejects.toThrow(/EXPERIMENT_SAMPLE_TOO_SMALL/)
    await expect(db.exec(`
      select conclude_ab_experiment('${orgA}', '${allB}', 'b')
    `)).rejects.toThrow(/EXPERIMENT_SAMPLE_TOO_SMALL/)
  })

  it('guards conclusion by sample size, then promotes the winner to new assignments', async () => {
    const experimentId = EXP.conclude
    const guardId = EXP.guard
    await createExperiment(experimentId, 'Conclude me', 50)
    await createExperiment(guardId, 'Not enough', 50, { minSample: 1 })
    await expect(db.exec(`
      select conclude_ab_experiment('${orgA}', '${guardId}', 'a')
    `)).rejects.toThrow(/EXPERIMENT_SAMPLE_TOO_SMALL/)
    for (const conversationId of conversationIds) await assign(experimentId, conversationId)
    // 9 conversations land on 'a' and 7 on 'b' for this experiment id.
    expect(await variantString(experimentId)).toBe(EXPECTED_VARIANTS[experimentId])
    const smallest = 7
    const largest = 9
    const save = (minSample: number) => db.exec(`
      select save_ab_experiment('${orgA}', '${experimentId}', 'Conclude me', 'reply',
        '{"a":"Hello A","b":"Hello B"}'::jsonb, 50, ${minSample}, null, true, 'running')
    `)
    await save(largest + 1)
    await expect(db.exec(`
      select conclude_ab_experiment('${orgA}', '${experimentId}', 'a')
    `)).rejects.toThrow(/EXPERIMENT_SAMPLE_TOO_SMALL/)
    await save(smallest)

    await expect(db.exec(`
      select conclude_ab_experiment('${orgA}', '${experimentId}', 'c')
    `)).rejects.toThrow(/INVALID_AB_WINNER/)
    await setAuthUser(db, VIEWER_A)
    await expect(db.exec(`
      select conclude_ab_experiment('${orgA}', '${experimentId}', 'b')
    `)).rejects.toThrow(/FORBIDDEN/)
    await setAuthUser(db, OWNER_B)
    await expect(db.exec(`
      select conclude_ab_experiment('${orgB}', '${experimentId}', 'b')
    `)).rejects.toThrow(/AB_EXPERIMENT_NOT_FOUND/)
    await setAuthUser(db, OWNER_A)

    await asService(() => db.exec(`select conclude_ab_experiment('${orgA}', '${experimentId}', 'b')`))
    expect((await db.query<{ winner: string; status: string; concluded_at: Date | null }>(`
      select winner, status, concluded_at from ab_experiments where id = '${experimentId}'
    `)).rows[0]).toMatchObject({ winner: 'b', status: 'concluded' })
    expect((await db.query<{ concluded_at: Date | null }>(`
      select concluded_at from ab_experiments where id = '${experimentId}'
    `)).rows[0]!.concluded_at).not.toBeNull()
    await expect(db.exec(`
      select conclude_ab_experiment('${orgA}', '${experimentId}', 'a')
    `)).rejects.toThrow(/EXPERIMENT_NOT_RUNNING/)

    const existingId = await assign(experimentId, conversationIds[0]!)
    expect(await value<string>(`
      select id as v from ab_assignments
      where experiment_id = '${experimentId}' and conversation_id = '${conversationIds[0]}'
    `)).toBe(existingId)
    const promotedIds: string[] = []
    for (const lateConversationId of lateConversationIds) {
      promotedIds.push(await asService(() => assign(experimentId, lateConversationId)))
    }
    expect(await value<number>(`
      select count(*) filter (where variant = 'b')::int as v from ab_assignments
      where id = any(array[${promotedIds.map((id) => `'${id}'::uuid`).join(',')}])
    `)).toBe(4)
  })

  it('rejects assignment for non-running, non-promoting experiments and unauthorized callers', async () => {
    const noPromote = EXP.noPromote
    const noWinner = EXP.noWinner
    const draft = EXP.draft
    await createExperiment(noPromote, 'Concluded no promote', 50, {
      status: 'concluded', winner: 'a', autoPromote: false,
    })
    await createExperiment(noWinner, 'Concluded no winner', 50, { status: 'concluded' })
    await createExperiment(draft, 'Draft', 50, { status: 'draft' })
    for (const experimentId of [noPromote, noWinner, draft]) {
      await expect(assign(experimentId, conversationIds[0]!)).rejects.toThrow(
        /RUNNING_AB_EXPERIMENT_NOT_FOUND/,
      )
    }
    const running = EXP.authz
    await createExperiment(running, 'Authz', 50)
    const assignmentId = await assign(running, conversationIds[0]!)
    await setAuthUser(db, VIEWER_A)
    await expect(assign(running, conversationIds[1]!)).rejects.toThrow(/FORBIDDEN/)
    await setAuthUser(db, OWNER_B)
    await expect(db.exec(`
      select assign_ab_experiment_variant('${orgB}', '${running}', '${conversationIds[1]}')
    `)).rejects.toThrow(/RUNNING_AB_EXPERIMENT_NOT_FOUND/)
    await setAuthUser(db, OWNER_A)

    const secondId = await assign(running, conversationIds[1]!)
    expect(await value<string>(`
      select string_agg(variant, '' order by conversation_id) as v from ab_assignments
      where experiment_id = '${running}'
    `)).toBe(EXPECTED_VARIANTS[running]!.slice(0, 2))
    await asService(() => db.exec(`
      select record_ab_experiment_outcome('${orgA}', '${assignmentId}', true, false);
      select record_ab_experiment_outcome('${orgA}', '${secondId}',
        '{"replied":true,"converted":true}'::jsonb);
    `))
    expect(await value<number>(`
      select count(*)::int as v from ab_assignments
      where id = any(array['${assignmentId}'::uuid, '${secondId}'::uuid]) and replied
    `)).toBe(2)
    await setAuthUser(db, VIEWER_A)
    await expect(db.exec(`
      select record_ab_experiment_outcome('${orgA}', '${assignmentId}', true, true)
    `)).rejects.toThrow(/FORBIDDEN/)
    await setAuthUser(db, OWNER_A)
  })
})

describe('P4-B hardening', () => {
  it('keeps direct writes blocked, RLS forced, and functions hardened', async () => {
    await setAuthUser(db, OWNER_A)
    for (const table of TOUCHED_TABLES) {
      await expect(db.exec(
        `insert into ${table} (organization_id) values ('${orgA}')`,
      ), table).rejects.toThrow()
      await expect(db.exec(
        `update ${table} set organization_id = '${orgA}' where organization_id = '${orgA}'`,
      ), table).rejects.toThrow()
      await expect(db.exec(
        `delete from ${table} where organization_id = '${orgA}'`,
      ), table).rejects.toThrow()
    }
    await db.exec('reset role')
    const flags = await db.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(`
      select relname, relrowsecurity, relforcerowsecurity from pg_class
      where relname = any(array[${TOUCHED_TABLES.map((table) => `'${table}'`).join(',')}])
    `)
    expect(flags.rows).toHaveLength(TOUCHED_TABLES.length)
    expect(flags.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true)
    expect(await value<number>(`
      select count(*)::int as v from pg_policies
      where tablename = any(array[${TOUCHED_TABLES.map((table) => `'${table}'`).join(',')}])
        and cmd <> 'SELECT'
    `)).toBe(0)

    const functions = await db.query<{
      proname: string
      prosecdef: boolean
      proconfig: string[] | null
      anon_exec: boolean
      authenticated_exec: boolean
      service_exec: boolean
    }>(`
      select proname, prosecdef, proconfig,
        has_function_privilege('anon', oid, 'execute') as anon_exec,
        has_function_privilege('authenticated', oid, 'execute') as authenticated_exec,
        has_function_privilege('service_role', oid, 'execute') as service_exec
      from pg_proc
      where pronamespace = 'public'::regnamespace
        and proname = any(array[${P4B_RPCS.map((name) => `'${name}'`).join(',')}])
    `)
    expect(new Set(functions.rows.map((row) => row.proname))).toEqual(new Set(P4B_RPCS))
    for (const row of functions.rows) {
      expect(row.prosecdef, row.proname).toBe(true)
      expect(row.proconfig?.some((entry) => entry.replace(/\s/g, '') === 'search_path=public'), row.proname)
        .toBe(true)
      expect(row.anon_exec, row.proname).toBe(false)
      expect(row.authenticated_exec, row.proname).toBe(true)
    }
    const hasServiceExec = (name: string) =>
      functions.rows.filter((row) => row.proname === name).every((row) => row.service_exec)
    expect(hasServiceExec('apply_watchdog_incident_patch')).toBe(false)
    expect(hasServiceExec('stage_broadcast_recipients')).toBe(false)
    for (const name of [
      'record_connection_schema_snapshot', 'set_broadcast_campaign_status',
      'record_broadcast_delivery', 'conclude_ab_experiment', 'log_webhook_drift_incident',
      'assign_ab_experiment_variant', 'record_ab_experiment_outcome',
    ]) {
      expect(hasServiceExec(name), name).toBe(true)
    }
  })
})
