import { task } from '@trigger.dev/sdk'
import { createWorkflowDependencies } from '../../src/server/automation/runtime'
import {
  buildFollowupMessage,
  processInboundWorkflow,
  runNoReplyWorkflow,
  validateNoReplyDelay,
  type InboundPayload,
} from '../../src/server/automation/workflowHandlers'

export interface NoReplyPayload {
  organizationId: string
  conversationId: string
  runId: string
  phoneNumber: string
  message: string
  delaySeconds: number
  startedAt: string
}

export const processInboundWhatsappTask = task({
  id: 'process-inbound-whatsapp',
  retry: { maxAttempts: 5 },
  run: async (payload: InboundPayload) => {
    const dependencies = createWorkflowDependencies()
    const result = await processInboundWorkflow(payload, dependencies)
    const phoneNumber = payload.externalContactId
    await noReplyFollowupTask.trigger({
      organizationId: payload.organizationId,
      conversationId: result.conversationId,
      runId: result.noReplyRunId,
      phoneNumber,
      message: buildFollowupMessage(result.dialect),
      delaySeconds: result.noReplyDelaySeconds,
      startedAt: result.noReplyStartedAt,
    })
    return result
  },
})

export const noReplyFollowupTask = task({
  id: 'no-reply-followup',
  retry: { maxAttempts: 5 },
  run: async (payload: NoReplyPayload) => {
    const seconds = validateNoReplyDelay(payload.delaySeconds)
    return runNoReplyWorkflow(
      { ...payload, delaySeconds: seconds },
      createWorkflowDependencies((duration) => import('@trigger.dev/sdk').then(({ wait }) =>
        wait.for({ seconds: duration }))),
    )
  },
})
