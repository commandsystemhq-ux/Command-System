import { createClient } from '@supabase/supabase-js'
import { schedules, task } from '@trigger.dev/sdk'
import { runBroadcastBatch } from '../../src/server/commerce/broadcastRunner'
import { createBroadcastRunnerDeps } from '../../src/server/commerce/broadcastSupabaseStore'

function serviceClient() {
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('SUPABASE_SERVICE_CONFIGURATION_REQUIRED')
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } })
}

async function runTick(scope: { organizationId?: string; campaignId?: string }) {
  const results = await runBroadcastBatch(createBroadcastRunnerDeps(serviceClient()), {
    now: new Date(),
    ...scope,
  })
  return { processed: results.length, results }
}

/** Immediate run, triggered right after a campaign is scheduled. */
export const smartBroadcastTask = task({
  id: 'smart-broadcast-run',
  retry: { maxAttempts: 3 },
  run: (payload: { organizationId?: string; campaignId?: string } = {}) => runTick(payload),
})

/**
 * Per-minute worker: every tick sends at most `max_per_minute` messages per campaign, re-checks
 * quiet hours and opt-outs at send time, and defers anything that falls inside quiet hours.
 */
export const smartBroadcastCronTask = schedules.task({
  id: 'smart-broadcast-cron',
  cron: '* * * * *',
  run: () => runTick({}),
})
