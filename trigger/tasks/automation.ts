import { schedules, task } from '@trigger.dev/sdk'
import { createWorkflowDependencies } from '../../src/server/automation/runtime'
import {
  runIncomingWebhookWorkflow,
  runScheduledCronWorkflow,
  runStageChangeWorkflow,
} from '../../src/server/automation/workflowHandlers'

export const stageChangeAutomationTask = task({
  id: 'stage-change-automation',
  retry: { maxAttempts: 5 },
  run: (payload: {
    organizationId: string
    recordId: string
    fromStage: string
    toStage: string
  }) => runStageChangeWorkflow(payload, createWorkflowDependencies()),
})

export const scheduledCronTask = schedules.task({
  id: 'scheduled-renewal-and-handback',
  cron: { pattern: '0 9 * * *', timezone: 'Asia/Riyadh' },
  run: () => runScheduledCronWorkflow({}, {
    store: createWorkflowDependencies().store,
  }),
})

export const incomingWebhookTask = task({
  id: 'incoming-verified-webhook',
  retry: { maxAttempts: 5 },
  run: (payload: {
    organizationId: string
    eventId: string
    eventType: string
    payload: Record<string, unknown>
  }) => runIncomingWebhookWorkflow(payload, {
    store: createWorkflowDependencies().store,
  }),
})
