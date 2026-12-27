import type {
  AutomationRule,
  ConversationSnapshot,
  WorkflowStore,
} from './workflowHandlers'
import type { AgentName } from '../../lib/agents/squad'

const DEMO_ORG = 'demo-organization'
const DEMO_CHANNEL = 'demo-whatsapp-channel'

export class LocalAutomationStore implements WorkflowStore {
  private readonly conversations = new Map<string, {
    mode: 'shadow' | 'autopilot' | 'human_takeover'
    latestInbound: number
  }>()
  private readonly runs = new Map<string, string>()
  private readonly runStatuses = new Map<string, string>()
  private readonly runConversations = new Map<string, string>()
  private readonly runTriggers = new Map<string, string>()
  private readonly messages = new Map<string, ConversationSnapshot>()
  private runSequence = 0

  async ingestInbound(input: {
    organizationId: string
    externalContactId: string
    externalMessageId: string
    content: string
  }): Promise<ConversationSnapshot> {
    const duplicate = this.messages.get(input.externalMessageId)
    if (duplicate) {
      const current = this.conversations.get(duplicate.conversationId)
      return current ? { ...duplicate, controlMode: current.mode } : duplicate
    }
    const conversationId = `demo-conversation-${input.externalContactId}`
    const state = this.conversations.get(conversationId) ?? { mode: 'shadow' as const, latestInbound: 0 }
    for (const [runId, runConversationId] of this.runConversations) {
      if (runConversationId === conversationId
        && this.runTriggers.get(runId) === 'no_reply'
        && this.runStatuses.get(runId) === 'pending') {
        this.runStatuses.set(runId, 'cancelled')
      }
    }
    state.latestInbound = Math.max(Date.now(), state.latestInbound + 1)
    this.conversations.set(conversationId, state)
    const snapshot = {
      conversationId,
      messageId: `demo-message-${input.externalMessageId}`,
      controlMode: state.mode,
      humanTakeoverUntil: null,
      startedAt: new Date(state.latestInbound).toISOString(),
    }
    this.messages.set(input.externalMessageId, snapshot)
    return snapshot
  }

  async updateLeadScore() {}

  async setControlMode(input: { conversationId: string; mode: 'shadow' | 'autopilot' | 'human_takeover' }) {
    const state = this.conversations.get(input.conversationId)
    if (state) state.mode = input.mode
  }

  async ensureRule(_organizationId: string, triggerType: string) {
    return `demo-rule-${triggerType}`
  }

  async createRun(input: {
    triggerEventId: string
    status: string
    ruleId: string
    conversationId?: string
  }) {
    const existing = this.runs.get(input.triggerEventId)
    if (existing) return existing
    this.runSequence += 1
    const runId = `demo-run-${this.runSequence}`
    this.runs.set(input.triggerEventId, runId)
    this.runStatuses.set(runId, input.status)
    this.runTriggers.set(runId, input.ruleId.replace('demo-rule-', ''))
    if (input.conversationId) this.runConversations.set(runId, input.conversationId)
    return runId
  }

  async transitionRun(input: { runId: string; status: string }) {
    this.runStatuses.set(input.runId, input.status)
  }

  async getFollowupState(input: { conversationId: string; runId: string; since: string }) {
    const state = this.conversations.get(input.conversationId)
    return {
      hasReplied: (state?.latestInbound ?? 0) > new Date(input.since).getTime(),
      controlMode: state?.mode ?? 'shadow',
      runPending: this.runStatuses.get(input.runId) === 'pending',
    }
  }

  async appendOutbound() {}

  async listOrganizationIds() {
    return [DEMO_ORG]
  }

  async expireHumanTakeovers() {
    return 0
  }

  async getRules(_organizationId: string, triggerType: string): Promise<AutomationRule[]> {
    return [{ id: `demo-rule-${triggerType}`, actionType: 'append_crm_activity', config: {} }]
  }

  async getEnabledAgents(): Promise<AgentName[]> {
    return ['sales', 'support', 'booking', 'followup']
  }

  async executeStageAction(input: { rule: AutomationRule; recordId: string }) {
    return { actionType: input.rule.actionType, recordId: input.recordId, demo: true }
  }

  async executeWebhookAction(input: { eventId: string; eventType: string }) {
    return { eventId: input.eventId, eventType: input.eventType, demo: true }
  }

  async getRenewalReminders() {
    return []
  }

  resolveWhatsAppChannel() {
    return { organizationId: DEMO_ORG, channelId: DEMO_CHANNEL }
  }
}
