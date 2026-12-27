import type {
  AutomationRule,
  ConversationSnapshot,
  WorkflowStore,
} from '../../src/server/automation/workflowHandlers'
import type { AgentName } from '../../src/lib/agents/squad'

export class RecordingWorkflowStore implements WorkflowStore {
  readonly calls: Array<{ name: string; input?: Record<string, unknown> }> = []
  mode: 'shadow' | 'autopilot' | 'human_takeover' = 'shadow'
  hasReplied = false
  runPending = true
  organizationIds = ['org-1']
  expiredCount = 1
  reminders: Array<Record<string, unknown>> = [{ id: 'reminder-1' }]
  rules: AutomationRule[] = [{ id: 'rule-1', actionType: 'append_crm_activity', config: {} }]
  enabledAgents: AgentName[] = ['sales', 'support', 'booking', 'followup']
  private runSequence = 0

  async ingestInbound(input: { externalMessageId: string }): Promise<ConversationSnapshot> {
    this.calls.push({ name: 'ingestInbound', input })
    return {
      conversationId: 'conversation-1',
      messageId: `message-${input.externalMessageId}`,
      controlMode: this.mode,
      humanTakeoverUntil: null,
      startedAt: '2026-12-27T12:00:00.000Z',
    }
  }

  async updateLeadScore(input: Record<string, unknown>) { this.calls.push({ name: 'updateLeadScore', input }) }

  async setControlMode(input: Record<string, unknown>) {
    this.calls.push({ name: 'setControlMode', input })
    this.mode = input.mode as typeof this.mode
  }

  async ensureRule(_organizationId: string, triggerType: string) {
    this.calls.push({ name: 'ensureRule', input: { triggerType } })
    return `rule-${triggerType}`
  }

  async createRun(input: Record<string, unknown>) {
    this.calls.push({ name: 'createRun', input })
    this.runSequence += 1
    return `run-${this.runSequence}`
  }

  async transitionRun(input: Record<string, unknown>) {
    this.calls.push({ name: 'transitionRun', input })
    if (input.status !== 'pending') this.runPending = false
  }

  async getFollowupState() {
    this.calls.push({ name: 'getFollowupState' })
    return { hasReplied: this.hasReplied, controlMode: this.mode, runPending: this.runPending }
  }

  async appendOutbound(input: Record<string, unknown>) { this.calls.push({ name: 'appendOutbound', input }) }
  async listOrganizationIds() { this.calls.push({ name: 'listOrganizationIds' }); return this.organizationIds }

  async expireHumanTakeovers(organizationId: string) {
    this.calls.push({ name: 'expireHumanTakeovers', input: { organizationId } })
    return this.expiredCount
  }

  async getRules(_organizationId: string, triggerType: string) {
    this.calls.push({ name: 'getRules', input: { triggerType } })
    return this.rules
  }

  async getEnabledAgents(): Promise<AgentName[]> {
    this.calls.push({ name: 'getEnabledAgents' })
    return this.enabledAgents
  }

  async executeStageAction(input: Record<string, unknown>) {
    this.calls.push({ name: 'executeStageAction', input })
    return { executed: true }
  }

  async executeWebhookAction(input: Record<string, unknown>) {
    this.calls.push({ name: 'executeWebhookAction', input })
    return { dispatched: true }
  }

  async getRenewalReminders(organizationId: string, now: Date) {
    this.calls.push({ name: 'getRenewalReminders', input: { organizationId, now: now.toISOString() } })
    return this.reminders
  }
}
