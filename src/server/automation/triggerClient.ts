import type { ParsedWhatsAppEvent } from '../whatsapp/webhookHandler'
import {
  hasSupabaseServiceConfiguration,
  resolveWhatsAppChannel,
  updateWhatsAppDeliveryStatus,
} from './supabaseStore'
import { createWorkflowDependencies } from './runtime'
import { LocalAutomationStore } from './localStore'
import {
  processInboundWorkflow,
  runIncomingWebhookWorkflow,
  runScheduledCronWorkflow,
  runStageChangeWorkflow,
  type InboundPayload,
} from './workflowHandlers'

export async function dispatchInboundWhatsapp(payload: InboundPayload) {
  if (process.env.TRIGGER_SECRET_KEY) {
    const { processInboundWhatsappTask } = await import('../../../trigger/tasks/whatsapp')
    return processInboundWhatsappTask.trigger(payload)
  }
  const dependencies = createWorkflowDependencies()
  const result = await processInboundWorkflow(payload, dependencies)
  return { ...result, followupScheduledLocally: true }
}

export async function dispatchStageChange(payload: {
  organizationId: string
  recordId: string
  fromStage: string
  toStage: string
}) {
  if (process.env.TRIGGER_SECRET_KEY) {
    const { stageChangeAutomationTask } = await import('../../../trigger/tasks/automation')
    return stageChangeAutomationTask.trigger(payload)
  }
  return runStageChangeWorkflow(payload, createWorkflowDependencies())
}

export async function dispatchIncomingWebhook(payload: {
  organizationId: string
  eventId: string
  eventType: string
  payload: Record<string, unknown>
}) {
  if (process.env.TRIGGER_SECRET_KEY) {
    const { incomingWebhookTask } = await import('../../../trigger/tasks/automation')
    return incomingWebhookTask.trigger(payload)
  }
  return runIncomingWebhookWorkflow(payload, {
    store: createWorkflowDependencies().store,
  })
}

export async function dispatchSmartBroadcast(payload: {
  organizationId: string
  campaignId: string
}): Promise<'trigger' | 'local'> {
  if (process.env.TRIGGER_SECRET_KEY) {
    const { smartBroadcastTask } = await import('../../../trigger/tasks/smartBroadcastTask')
    await smartBroadcastTask.trigger(payload)
    return 'trigger'
  }
  // Without Trigger.dev the per-minute worker is not running, so run one tick inline (dry-run safe).
  if (hasSupabaseServiceConfiguration()) {
    const { createClient } = await import('@supabase/supabase-js')
    const { runBroadcastBatch } = await import('../commerce/broadcastRunner')
    const { createBroadcastRunnerDeps } = await import('../commerce/broadcastSupabaseStore')
    const client = createClient(
      process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? '',
      process.env.SUPABASE_SERVICE_ROLE_KEY ?? '',
      { auth: { autoRefreshToken: false, persistSession: false } },
    )
    await runBroadcastBatch(createBroadcastRunnerDeps(client), { now: new Date(), ...payload })
  }
  return 'local'
}
export async function dispatchScheduledCron(input: { now?: string } = {}) {
  if (process.env.TRIGGER_SECRET_KEY) {
    const { scheduledCronTask } = await import('../../../trigger/tasks/automation')
    const timestamp = input.now ? new Date(input.now) : new Date()
    if (Number.isNaN(timestamp.getTime())) throw new Error('INVALID_CRON_TIME')
    return scheduledCronTask.trigger({
      scheduleId: 'manual-trigger',
      type: 'IMPERATIVE',
      timestamp,
      timezone: 'UTC',
      upcoming: [],
    })
  }
  return runScheduledCronWorkflow(input, { store: createWorkflowDependencies().store })
}

export async function routeWebhookEvent(event: ParsedWhatsAppEvent): Promise<void> {
  const local = !process.env.TRIGGER_SECRET_KEY && !hasSupabaseServiceConfiguration()
  const channel = local
    ? (new LocalAutomationStore()).resolveWhatsAppChannel()
    : await resolveWhatsAppChannel(event.phoneNumberId)
  if (event.type === 'message') {
    await dispatchInboundWhatsapp({
      organizationId: channel.organizationId,
      channelId: channel.channelId,
      externalContactId: event.externalContactId,
      externalMessageId: event.externalMessageId,
      ...(event.contactName === undefined ? {} : { contactName: event.contactName }),
      ...(event.text === undefined ? {} : { text: event.text }),
      ...(event.audioMediaId === undefined ? {} : { voiceMediaId: event.audioMediaId }),
    })
    return
  }
  if (hasSupabaseServiceConfiguration()) {
    await updateWhatsAppDeliveryStatus(event)
    return
  }
  await dispatchIncomingWebhook({
    organizationId: channel.organizationId,
    eventId: `${event.messageId}:${event.status}:${event.timestamp}`,
    eventType: `whatsapp.status.${event.status}`,
    payload: { ...event },
  })
}
