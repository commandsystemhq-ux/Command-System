import { decideControlMode, type ControlMode } from '../../lib/agents/controlModes'
import { detectDialect, dialectMirrorInstructions, type Dialect } from '../../lib/agents/dialectMirror'
import { scoreLead } from '../../lib/agents/leadScoring'
import { routeToAgent, SQUAD_AGENTS, type AgentName } from '../../lib/agents/squad'

export const MIN_NO_REPLY_SECONDS = 1_200
export const MAX_NO_REPLY_SECONDS = 15_552_000

export interface InboundPayload {
  organizationId: string
  channelId: string
  externalContactId: string
  externalMessageId: string
  contactName?: string
  text?: string
  voiceMediaId?: string
  dialect?: Dialect
  angry?: boolean
  vip?: boolean
}

export interface ConversationSnapshot {
  conversationId: string
  messageId: string
  controlMode: ControlMode
  humanTakeoverUntil: string | null
  startedAt: string
}

export interface AutomationRule {
  id: string
  actionType: string
  config: Record<string, unknown>
}

export interface WorkflowStore {
  ingestInbound(input: InboundPayload & { content: string }): Promise<ConversationSnapshot>
  updateLeadScore(input: {
    organizationId: string
    conversationId: string
    score: number
    temperature: 'hot' | 'warm' | 'cold'
    reasons: string[]
  }): Promise<void>
  setControlMode(input: {
    organizationId: string
    conversationId: string
    mode: ControlMode
    until: string | null
  }): Promise<void>
  ensureRule(organizationId: string, triggerType: string): Promise<string>
  createRun(input: {
    organizationId: string
    ruleId: string
    triggerEventId: string
    conversationId?: string
    status: string
    result?: Record<string, unknown>
  }): Promise<string>
  transitionRun(input: {
    organizationId: string
    runId: string
    status: string
    result?: Record<string, unknown>
  }): Promise<void>
  getFollowupState(input: {
    organizationId: string
    conversationId: string
    runId: string
    since: string
  }): Promise<{ hasReplied: boolean; controlMode: ControlMode; runPending: boolean }>
  appendOutbound(input: {
    organizationId: string
    conversationId: string
    text: string
    externalMessageId: string
  }): Promise<void>
  listOrganizationIds(): Promise<string[]>
  expireHumanTakeovers(organizationId: string): Promise<number>
  getRules(organizationId: string, triggerType: string): Promise<AutomationRule[]>
  getEnabledAgents(organizationId: string): Promise<AgentName[]>
  executeStageAction(input: {
    organizationId: string
    recordId: string
    rule: AutomationRule
  }): Promise<Record<string, unknown>>
  executeWebhookAction(input: {
    organizationId: string
    eventId: string
    eventType: string
    payload: Record<string, unknown>
    rule: AutomationRule
  }): Promise<Record<string, unknown>>
  getRenewalReminders(organizationId: string, now: Date): Promise<Array<Record<string, unknown>>>
}

export interface WorkflowDependencies {
  store: WorkflowStore
  transcribeVoice(mediaId: string, dialect?: Dialect): Promise<string>
  sendWhatsAppText(phoneNumber: string, text: string): Promise<{ messageId: string }>
  waitForSeconds(seconds: number): Promise<void>
  generateAgentReply?(input: {
    organizationId: string
    agent: 'sales' | 'support' | 'booking' | 'followup'
    content: string
    dialect: Dialect
    contactName?: string
  }): Promise<string | null>
}

export function validateNoReplyDelay(seconds: number): number {
  if (!Number.isInteger(seconds) || seconds < MIN_NO_REPLY_SECONDS || seconds > MAX_NO_REPLY_SECONDS) {
    throw new Error('INVALID_NO_REPLY_DELAY')
  }
  return seconds
}

function mirroredReply(dialect: Dialect, name: string | undefined): string {
  const contact = name ? ` ${name}` : ''
  switch (dialect) {
    case 'english':
      return `Hi${contact}, thanks for reaching out. We are happy to help with your request.`
    case 'spanish':
      return `Hola${contact}, gracias por escribirnos. Con gusto te ayudamos con tu solicitud.`
    case 'saudi_najdi':
      return `هلا${contact}، أبشر، يسعدنا نساعدك بكل اللي تحتاجه.`
    case 'saudi_hijazi':
      return `يا هلا${contact}، أكيد نقدر نساعدك بكل اللي تحتاجه.`
    case 'emirati':
      return `مرحبا${contact}، أكيد بنساعدك بكل سرور.`
    case 'kuwaiti':
      return `هلا${contact}، أكيد نقدر نخدمك بكل اللي تحتاجه.`
    case 'egyptian':
      return `أهلًا${contact}، تحت أمرك، نقدر نساعدك بكل اللي تحتاجه.`
    case 'levantine':
      return `أهلًا${contact}، أكيد منساعدك بكل سرور.`
  }
}

export function buildFollowupMessage(dialect: Dialect): string {
  if (dialect === 'english') return 'Hi, just checking in. Would you still like help?'
  if (dialect === 'spanish') return 'Hola, solo queríamos saber si todavía necesitas ayuda.'
  return 'مرحبًا، هل ما زلت بحاجة إلى مساعدتنا؟'
}

export async function processInboundWorkflow(
  input: InboundPayload,
  dependencies: WorkflowDependencies,
) {
  if (!input.text?.trim() && !input.voiceMediaId) throw new Error('INBOUND_CONTENT_REQUIRED')
  const initialText = input.text?.trim() ?? ''
  let dialect = input.dialect ?? detectDialect(initialText)
  const content = input.voiceMediaId
    ? await dependencies.transcribeVoice(input.voiceMediaId, dialect)
    : initialText
  if (!content.trim()) throw new Error('EMPTY_TRANSCRIPTION')
  dialect = input.dialect ?? detectDialect(content)

  const conversation = await dependencies.store.ingestInbound({ ...input, content })
  const derivedAnger = /غاضب|منزعج|سيئ|شكوى|angry|furious|terrible|complaint/i.test(content)
  const score = scoreLead({
    purchaseIntent: /أشتري|اشتري|شراء|سعر|شراء|buy|price|purchase/i.test(content),
    asksPrice: /سعر|كم|price|cost/i.test(content),
    urgency: /اليوم|حالاً|عاجل|today|urgent|asap/i.test(content),
    replied: true,
    negativeSentiment: input.angry || derivedAnger,
    vip: input.vip,
  })
  await dependencies.store.updateLeadScore({
    organizationId: input.organizationId,
    conversationId: conversation.conversationId,
    score: score.score,
    temperature: score.temperature,
    reasons: score.reasons,
  })

  const decision = decideControlMode({
    mode: conversation.controlMode,
    humanTakeoverUntil: conversation.humanTakeoverUntil
      ? new Date(conversation.humanTakeoverUntil)
      : null,
    angry: input.angry || derivedAnger,
    vip: input.vip,
  })
  if (decision.mode !== conversation.controlMode
    || decision.humanTakeoverUntil?.toISOString() !== conversation.humanTakeoverUntil) {
    await dependencies.store.setControlMode({
      organizationId: input.organizationId,
      conversationId: conversation.conversationId,
      mode: decision.mode,
      until: decision.humanTakeoverUntil?.toISOString() ?? null,
    })
  }

  let route = await routeToAgent(content)
  const enabledAgents = await dependencies.store.getEnabledAgents(input.organizationId)
  if (enabledAgents.length === 0) throw new Error('NO_AGENTS_ENABLED')
  if (!enabledAgents.includes(route.agent.name)) {
    const fallbackAgent = enabledAgents[0]
    route = {
      ...route,
      agent: SQUAD_AGENTS[fallbackAgent],
      intent: fallbackAgent,
      confidence: Math.min(route.confidence, 0.6),
      usedOfflineFallback: true,
      fallbackReason: 'selected agent is disabled',
    }
  }
  let reply = mirroredReply(dialect, input.contactName)
  if (decision.createDraft || decision.shouldSend) {
    const generatedReply = await dependencies.generateAgentReply?.({
      organizationId: input.organizationId,
      agent: route.agent.name,
      content,
      dialect,
      ...(input.contactName === undefined ? {} : { contactName: input.contactName }),
    })
    reply = generatedReply?.trim() || reply
  }
  const mirroringInstructions = dialectMirrorInstructions(dialect)
  let automationRunId: string | null = null
  if (decision.createDraft || decision.shouldSend) {
    const ruleId = await dependencies.store.ensureRule(input.organizationId, 'whatsapp_message')
    automationRunId = await dependencies.store.createRun({
      organizationId: input.organizationId,
      ruleId,
      triggerEventId: input.externalMessageId,
      conversationId: conversation.conversationId,
      status: decision.createDraft ? 'draft' : 'running',
      result: {
        draft: reply,
        dialect,
        dialectInstructions: mirroringInstructions,
        agentPurpose: route.agent.purpose,
        agent: route.agent.name,
        leadScore: score.score,
        escalation: decision.escalated,
      },
    })
    if (decision.shouldSend) {
      const sent = await dependencies.sendWhatsAppText(input.externalContactId, reply)
      await dependencies.store.appendOutbound({
        organizationId: input.organizationId,
        conversationId: conversation.conversationId,
        text: reply,
        externalMessageId: sent.messageId,
      })
      await dependencies.store.transitionRun({
        organizationId: input.organizationId,
        runId: automationRunId,
        status: 'completed',
      })
    }
  }

  const noReplyRuleId = await dependencies.store.ensureRule(input.organizationId, 'no_reply')
  const noReplyRule = (await dependencies.store.getRules(input.organizationId, 'no_reply'))
    .find((rule) => rule.id === noReplyRuleId)
  const configuredDelay = noReplyRule?.config.delay_seconds
  const noReplyDelaySeconds = validateNoReplyDelay(
    typeof configuredDelay === 'number' ? configuredDelay : MIN_NO_REPLY_SECONDS,
  )
  const noReplyRunId = await dependencies.store.createRun({
    organizationId: input.organizationId,
    ruleId: noReplyRuleId,
    triggerEventId: `no-reply:${input.externalMessageId}`,
    conversationId: conversation.conversationId,
    status: 'pending',
  })
  return {
    conversationId: conversation.conversationId,
    messageId: conversation.messageId,
    automationRunId,
    noReplyRunId,
    noReplyDelaySeconds,
    noReplyStartedAt: conversation.startedAt,
    dialect,
    score,
    agent: route.agent.name,
    mode: decision.mode,
    escalated: decision.escalated,
    draftCreated: decision.createDraft,
    sent: decision.shouldSend,
  }
}

export async function runNoReplyWorkflow(
  input: {
    organizationId: string
    conversationId: string
    runId: string
    phoneNumber: string
    message: string
    delaySeconds: number
    startedAt: string
  },
  dependencies: WorkflowDependencies,
) {
  const delaySeconds = validateNoReplyDelay(input.delaySeconds)
  await dependencies.waitForSeconds(delaySeconds)
  const state = await dependencies.store.getFollowupState({
    organizationId: input.organizationId,
    conversationId: input.conversationId,
    runId: input.runId,
    since: input.startedAt,
  })
  if (state.hasReplied || state.controlMode === 'human_takeover' || !state.runPending) {
    if (state.runPending) {
      await dependencies.store.transitionRun({
        organizationId: input.organizationId,
        runId: input.runId,
        status: 'cancelled',
      })
    }
    return { sent: false, cancelled: true, reason: state.hasReplied ? 'customer_replied' : 'human_or_run_state' }
  }
  if (state.controlMode === 'shadow') {
    const ruleId = await dependencies.store.ensureRule(input.organizationId, 'no_reply')
    await dependencies.store.createRun({
      organizationId: input.organizationId,
      ruleId,
      triggerEventId: `followup-draft:${input.runId}`,
      conversationId: input.conversationId,
      status: 'draft',
      result: { draft: input.message, source: 'no_reply_followup' },
    })
    await dependencies.store.transitionRun({
      organizationId: input.organizationId,
      runId: input.runId,
      status: 'completed',
    })
    return { sent: false, draftCreated: true }
  }
  const sent = await dependencies.sendWhatsAppText(input.phoneNumber, input.message)
  await dependencies.store.appendOutbound({
    organizationId: input.organizationId,
    conversationId: input.conversationId,
    text: input.message,
    externalMessageId: sent.messageId,
  })
  await dependencies.store.transitionRun({
    organizationId: input.organizationId,
    runId: input.runId,
    status: 'completed',
  })
  return { sent: true, messageId: sent.messageId }
}

export async function runStageChangeWorkflow(
  input: { organizationId: string; recordId: string; fromStage: string; toStage: string },
  dependencies: Pick<WorkflowDependencies, 'store'>,
) {
  const rules = await dependencies.store.getRules(input.organizationId, 'stage_change')
  const outcomes: Array<{ ruleId: string; result: Record<string, unknown> }> = []
  for (const rule of rules) {
    const runId = await dependencies.store.createRun({
      organizationId: input.organizationId,
      ruleId: rule.id,
      triggerEventId: `${input.recordId}:${input.fromStage}:${input.toStage}`,
      status: 'running',
      result: { recordId: input.recordId, fromStage: input.fromStage, toStage: input.toStage },
    })
    try {
      const result = await dependencies.store.executeStageAction({
        organizationId: input.organizationId,
        recordId: input.recordId,
        rule,
      })
      await dependencies.store.transitionRun({
        organizationId: input.organizationId,
        runId,
        status: 'completed',
        result,
      })
      outcomes.push({ ruleId: rule.id, result })
    } catch (error) {
      await dependencies.store.transitionRun({
        organizationId: input.organizationId,
        runId,
        status: 'failed',
        result: { error: error instanceof Error ? error.message : 'stage action failed' },
      })
      throw error
    }
  }
  return outcomes
}

export async function runScheduledCronWorkflow(
  input: { now?: string } = {},
  dependencies: Pick<WorkflowDependencies, 'store'>,
) {
  const now = input.now ? new Date(input.now) : new Date()
  if (Number.isNaN(now.getTime())) throw new Error('INVALID_CRON_TIME')
  const organizationIds = await dependencies.store.listOrganizationIds()
  const results = []
  for (const organizationId of organizationIds) {
    const handedBack = await dependencies.store.expireHumanTakeovers(organizationId)
    const renewalReminders = await dependencies.store.getRenewalReminders(organizationId, now)
    results.push({ organizationId, handedBack, renewalReminders: renewalReminders.length })
  }
  return results
}

export async function runIncomingWebhookWorkflow(
  input: {
    organizationId: string
    eventId: string
    eventType: string
    payload: Record<string, unknown>
  },
  dependencies: Pick<WorkflowDependencies, 'store'>,
) {
  const rules = await dependencies.store.getRules(input.organizationId, 'webhook')
  const dispatched: string[] = []
  for (const rule of rules) {
    const runId = await dependencies.store.createRun({
      organizationId: input.organizationId,
      ruleId: rule.id,
      triggerEventId: input.eventId,
      status: 'running',
      result: { eventType: input.eventType },
    })
    const result = await dependencies.store.executeWebhookAction({ ...input, rule })
    await dependencies.store.transitionRun({
      organizationId: input.organizationId,
      runId,
      status: 'completed',
      result,
    })
    dispatched.push(runId)
  }
  return { dispatchedRunIds: dispatched }
}
