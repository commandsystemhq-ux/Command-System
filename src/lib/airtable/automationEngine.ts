export type AutomationTrigger =
  | 'record_created' | 'record_updated' | 'record_matches_conditions' | 'record_enters_view'
  | 'form_submitted' | 'scheduled_time' | 'webhook_received' | 'button_clicked'

export type AutomationAction =
  | 'create_record' | 'update_record' | 'find_records' | 'send_email' | 'send_whatsapp'
  | 'http_request' | 'slack_message' | 'run_script'

export type AutomationStep = {
  id: string
  action: AutomationAction
  config: Record<string, unknown>
}

export type AutomationRunContext = {
  record?: Record<string, unknown>
  payload?: Record<string, unknown>
  steps: Readonly<Record<string, unknown>>
}

export function substituteAutomationVariables(template: string, context: AutomationRunContext): string {
  return template.replace(/\{\{([^{}]+)\}\}/gu, (_match, path: string) => {
    const clean = path.trim()
    let value: unknown
    if (clean.startsWith('record.')) value = context.record?.[clean.slice(7)]
    else if (clean.startsWith('payload.')) value = context.payload?.[clean.slice(8)]
    else if (clean.startsWith('step')) {
      const parts = clean.split('.')
      const step = context.steps[parts[0] ?? '']
      value = typeof step === 'object' && step !== null
        ? (step as Record<string, unknown>)[parts.slice(1).join('.')]
        : step
    }
    return value === null || value === undefined ? '' : String(value)
  })
}

export function protectedAutomationChain(originId: string, chain: readonly string[]): boolean {
  if (chain.length > 25) return false
  return !chain.includes(originId)
}

export function isAutomationTrigger(value: unknown): value is AutomationTrigger {
  return typeof value === 'string' && [
    'record_created','record_updated','record_matches_conditions','record_enters_view',
    'form_submitted','scheduled_time','webhook_received','button_clicked',
  ].includes(value)
}

export function boundedLoop<T>(items: readonly T[], iterate: (item: T, index: number) => T, maxIterations = 100): T[] {
  return [...items.slice(0, maxIterations)].map(iterate)
}
