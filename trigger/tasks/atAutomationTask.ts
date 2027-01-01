import { task } from '@trigger.dev/sdk'
import { boundedLoop, protectedAutomationChain, substituteAutomationVariables } from '../../src/lib/airtable/automationEngine'
import { createCustomApiClient } from '../../src/server/automation/customApiClient'

export type AirtableAutomationPayload = {
  organizationId: string
  automationId: string
  originAutomationId?: string
  chainIds?: string[]
  record?: Record<string, unknown>
  payload?: Record<string, unknown>
  steps: Array<{ id: string; action: string; config: Record<string, unknown> }>
}

export const atAutomationTask = task({
  id: 'airtable-automation',
  retry: { maxAttempts: 3 },
  run: async (input: AirtableAutomationPayload) => {
    const chain = [...(input.chainIds ?? []), input.automationId]
    if (!protectedAutomationChain(input.originAutomationId ?? input.automationId, chain)) {
      return { status: 'blocked', reason: 'automation_loop_protection', steps: [] }
    }
    const context = {
      record: input.record,
      payload: input.payload,
      steps: {} as Record<string, unknown>,
    }
    const results = boundedLoop(input.steps, (step) => step, 100).map((step) => {
      const config = Object.fromEntries(Object.entries(step.config).map(([key, value]) => [
        key,
        typeof value === 'string'
          ? substituteAutomationVariables(value, context)
          : value,
      ]))
      if (step.action === 'http_request') {
        const endpoint = typeof config.url === 'string' ? config.url : ''
        if (!endpoint) return { id: step.id, status: 'error', error: 'HTTP_URL_REQUIRED' }
        const client = createCustomApiClient({ endpoint })
        return client.request({
          method: config.method === 'POST' ? 'POST' : 'GET',
          body: config.body,
        }).then((response) => ({ id: step.id, status: 'success', statusCode: response.status }))
      }
      if (step.action === 'run_script') {
        return { id: step.id, status: 'blocked', error: 'RUN_SCRIPT_REQUIRES_APPROVED_SANDBOX' }
      }
      return { id: step.id, status: 'success', action: step.action, config }
    })
    const resolved = await Promise.all(results)
    return { status: resolved.every((item) => item.status !== 'error') ? 'success' : 'error', steps: resolved }
  },
})
