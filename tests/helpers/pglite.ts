import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

export async function createP0Database(options: { includeSecurityDefinerLockdown?: boolean } = {}) {
  const db = new PGlite()
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated;
    create schema auth;
    create table auth.users (id uuid primary key);
    create or replace function auth.uid()
    returns uuid
    language sql
    stable
    as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create or replace function auth.role()
    returns text
    language sql
    stable
    as $$
      select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), current_user)
    $$;
  `)

  const migrations = [
    '202612270001_p0_schema.sql',
    '202612270002_p0_rls.sql',
    '202612270003_p0_rpc.sql',
    '202612270004_p1_crm.sql',
    '202612270005_p2_agents_billing.sql',
    '202612270006_p2c_live_hardening.sql',
    '202612270007_p3_retention_core.sql',
    '202612270008_p3b_gates_and_merge.sql',
    '202612270009_p4_power_and_commerce.sql',
    '202612270010_p4b_broadcast_ab_watchdog.sql',
    ...(options.includeSecurityDefinerLockdown === false ? [] : ['202612300011_lockdown_security_definer_rpcs.sql']),
    '202612310012_airtable_core_engine.sql',
    '202612310013_airtable_relations_and_formulas.sql',
    '202701010014_airtable_p6_p7_p8.sql',
    '202701010015_airtable_p9_p10.sql',
    '202701010016_airtable_primary_field.sql',
    '202701010017_airtable_primary_field_backfill.sql',
  ]
  for (const migration of migrations) {
    const sql = await readFile(
      resolve(process.cwd(), 'supabase/migrations', migration),
      'utf8',
    )
    await db.exec(sql)
  }
  await db.exec(`
    grant select on
      profiles, organizations, organization_members, organization_secrets,
      audit_logs, organization_usage_limits, ai_usage_events,
      onboarding_sessions, onboarding_messages, system_blueprints, sandbox_runs,
      sandbox_steps, stress_test_results, crm_entities, crm_records, crm_activities,
      whatsapp_channels, conversations, messages, automation_rules, automation_runs,
      webhook_endpoints, billing_subscriptions, billing_events, manual_payment_requests,
      token_topup_ledger, whatsapp_delivery_status_events,
      knowledge_sources, memory_entries, knowledge_gaps, blueprint_versions, crm_relations,
      duplicate_merge_logs, team_routing_rules, conversation_internal_notes, sla_policies,
      sla_timers, roi_metrics_daily, executive_brief_configs, executive_brief_logs,
      branches, currency_rates, tax_profiles, integration_connections, workflow_graphs,
      webhook_drift_incidents, commerce_documents, payment_links, payment_webhook_events,
      broadcast_campaigns, broadcast_recipients, ab_experiments, ab_assignments,
      at_workspaces, at_bases, at_tables, at_fields, at_records, at_views, at_operations,
      at_record_comments
    to anon, authenticated;
  `)
  return db
}

export async function setAuthUser(db: PGlite, userId: string | null) {
  await db.exec(
    `select set_config('request.jwt.claim.sub', ${userId ? `'${userId}'` : `''`}, false);
     select set_config('request.jwt.claim.role', '${userId ? 'authenticated' : 'anon'}', false);
     set role ${userId ? 'authenticated' : 'anon'};`,
  )
}
