import { createClient } from '@supabase/supabase-js'
import { schedules } from '@trigger.dev/sdk'
import { z } from 'zod'
import { SUBSCRIPTION_PLANS } from '../../src/lib/billing/plans'
import { createWhatsAppCloudClient } from '../../src/server/whatsapp/cloudClient'
import { runExecutiveBriefs } from '../../src/server/analytics/briefRunner'
import { synthesizeExecutiveBrief } from '../../src/server/analytics/briefTts'

const configSchema = z.object({
  organization_id: z.string().uuid(),
  owner_phone: z.string().min(3).max(40),
  schedule_time_utc: z.string(),
  format: z.enum(['text', 'voice']),
  dialect: z.string().min(1).nullable(),
})

const metricSchema = z.object({
  metric_date: z.string(),
  hours_saved: z.coerce.number(),
  carts_recovered: z.coerce.number(),
  appointments_booked: z.coerce.number(),
  deals_won: z.coerce.number(),
  estimated_revenue_usd: z.coerce.number(),
})

function serviceClient() {
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('SUPABASE_SERVICE_CONFIGURATION_REQUIRED')
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
}

export const executiveBriefTask = schedules.task({
  id: 'daily-executive-brief',
  cron: '* * * * *',
  run: async () => {
    const client = serviceClient()
    const whatsapp = createWhatsAppCloudClient()
    const templateName = process.env.EXECUTIVE_BRIEF_TEMPLATE_NAME
    const results = await runExecutiveBriefs({
      async loadConfigs() {
        const { data, error } = await client
          .from('executive_brief_configs')
          .select('organization_id, owner_phone, schedule_time_utc, format, dialect')
          .eq('is_active', true)
        if (error) throw new Error('EXECUTIVE_BRIEF_CONFIG_LOAD_FAILED')
        return configSchema.array().parse(data).map((row) => ({
          organizationId: row.organization_id,
          ownerPhone: row.owner_phone,
          scheduleTimeUtc: row.schedule_time_utc,
          format: row.format,
          dialect: row.dialect ?? 'msa',
        }))
      },
      async loadMetrics(organizationId, date) {
        const { data, error } = await client
          .from('roi_metrics_daily')
          .select('metric_date, hours_saved, carts_recovered, appointments_booked, deals_won, estimated_revenue_usd')
          .eq('organization_id', organizationId)
          .eq('metric_date', date)
        if (error) throw new Error('EXECUTIVE_BRIEF_METRICS_LOAD_FAILED')
        return metricSchema.array().parse(data).map((row) => ({
          metricDate: row.metric_date,
          hoursSaved: row.hours_saved,
          cartsRecovered: row.carts_recovered,
          appointmentsBooked: row.appointments_booked,
          dealsWon: row.deals_won,
          estimatedRevenueUsd: row.estimated_revenue_usd,
        }))
      },
      async loadOrganizationName(organizationId) {
        const { data, error } = await client.from('organizations')
          .select('name').eq('id', organizationId).single()
        if (error || !data?.name) throw new Error('EXECUTIVE_BRIEF_ORGANIZATION_LOAD_FAILED')
        return data.name
      },
      async loadPlanPrice(organizationId) {
        const { data, error } = await client.from('billing_subscriptions')
          .select('plan_code').eq('organization_id', organizationId)
          .eq('status', 'active').order('updated_at', { ascending: false }).limit(1).maybeSingle()
        if (error) throw new Error('EXECUTIVE_BRIEF_PLAN_LOAD_FAILED')
        const plan = SUBSCRIPTION_PLANS.find((item) => item.id === data?.plan_code)
        if (!plan) throw new Error('EXECUTIVE_BRIEF_PLAN_PRICE_UNAVAILABLE')
        return plan.monthlyUsd
      },
      async hasBrief(organizationId, date) {
        const { data, error } = await client.from('executive_brief_logs')
          .select('id').eq('organization_id', organizationId).eq('brief_date', date)
          .in('delivery_status', ['live', 'mock'])
          .limit(1).maybeSingle()
        if (error) throw new Error('EXECUTIVE_BRIEF_LOG_CHECK_FAILED')
        return Boolean(data)
      },
      synthesize: synthesizeExecutiveBrief,
      async sendText(to, text) {
        const result = templateName
          ? await whatsapp.sendTemplate(to, templateName, 'en_US', [{
            type: 'body',
            parameters: [{ type: 'text', text: text.slice(0, 900) }],
          }])
          : await whatsapp.sendText(to, text)
        return result.mode
      },
      async sendAudio(to, audio, mimeType) {
        return (await whatsapp.sendAudio(to, audio, mimeType)).mode
      },
      async record(input) {
        const { error } = await client.rpc('record_executive_brief', {
          p_org_id: input.organizationId,
          p_brief_date: input.date,
          p_format: input.format,
          p_summary: input.summary,
          p_audio_meta: input.audioMeta,
          p_delivery_status: input.deliveryStatus,
        })
        if (error) throw new Error('EXECUTIVE_BRIEF_RECORD_FAILED')
      },
    })
    return { processed: results.length, results }
  },
})
