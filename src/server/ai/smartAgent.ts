import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { calculateActualCostUsd, routeTask, type ModelTier } from '../../lib/ai/modelRouter'
import { dialectMirrorInstructions } from '../../lib/agents/dialectMirror'
import { SQUAD_AGENTS, type AgentName } from '../../lib/agents/squad'
import type { Dialect } from '../../lib/agents/dialectMirror'

export interface AiQuotaSnapshot {
  monthlyTokenLimit: number
  monthlyBudgetUsd: number
  currentPeriodTokens: number
  currentPeriodCostUsd: number
  hardStopEnabled: boolean
}

export interface AiUsageRecord {
  organizationId: string
  taskType: string
  tier: ModelTier
  modelId: string
  inputTokens: number
  outputTokens: number
  costUsd: number
}

export interface SmartAgentReplyInput {
  organizationId: string
  agent: AgentName
  content: string
  dialect: Dialect
  contactName?: string
}

export interface SmartAgentOptions {
  apiKey?: string
  baseUrl?: string
  timeoutMs?: number
  fetcher?: typeof fetch
  loadQuota?: (organizationId: string) => Promise<AiQuotaSnapshot>
  recordUsage?: (input: AiUsageRecord) => Promise<void>
}

interface ChatCompletionResponse {
  model?: string
  choices?: Array<{ message?: { content?: string | null } }>
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

let serviceClient: SupabaseClient | undefined

export async function generateSmartAgentReply(
  input: SmartAgentReplyInput,
  options: SmartAgentOptions = {},
): Promise<{ text: string; modelId: string } | null> {
  const apiKey = options.apiKey ?? process.env.AI_API_KEY
  if (!apiKey) return null
  const baseUrl = options.baseUrl ?? process.env.AI_BASE_URL
  if (!baseUrl) throw new Error('AI_CONFIGURATION_INCOMPLETE')
  const url = resolveChatCompletionUrl(baseUrl)
  const fetcher = options.fetcher ?? fetch
  const timeoutMs = options.timeoutMs ?? 30_000
  const taskType = SQUAD_AGENTS[input.agent].taskType
  const estimatedInputTokens = Math.max(1, Math.ceil((input.content.length + 700) / 4))
  const estimatedOutputTokens = 256
  const quota = await (options.loadQuota ?? loadQuota)(input.organizationId)
  const remainingTokens = Math.max(0, quota.monthlyTokenLimit - quota.currentPeriodTokens)
  const remainingBudgetUsd = Math.max(0, quota.monthlyBudgetUsd - quota.currentPeriodCostUsd)
  if (quota.hardStopEnabled
    && estimatedInputTokens + estimatedOutputTokens > remainingTokens) {
    throw new Error('QUOTA_EXCEEDED')
  }
  const route = routeTask({
    taskType,
    estimatedInputTokens,
    estimatedOutputTokens,
    remainingBudgetUsd,
    hardStopEnabled: quota.hardStopEnabled,
  })
  if (quota.hardStopEnabled && route.estimatedCostUsd > remainingBudgetUsd) {
    throw new Error('QUOTA_EXCEEDED')
  }

  const agent = SQUAD_AGENTS[input.agent]
  const name = input.contactName ? ` Customer name: ${input.contactName}.` : ''
  const systemPrompt = [
    `You are the ${input.agent} customer-service agent for Command System.`,
    `Customer dialect: ${input.dialect}.`,
    `Role: ${agent.purpose}.`,
    `Reply in the customer's language and follow these dialect instructions: ${dialectMirrorInstructions(input.dialect)}.`,
    'Be concise, helpful, and truthful. Never invent prices, availability, policies, or commitments.',
    'If the request is unsafe, unclear, or requires a person, say so briefly and do not claim an action was completed.',
    name,
  ].join(' ')

  const candidates = [route.primaryModel, ...route.fallbackModels]
  let lastError: Error | undefined
  for (const modelId of candidates) {
    let response: Response
    try {
      response = await fetchWithTimeout(fetcher, url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: modelId,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: input.content },
          ],
          max_tokens: estimatedOutputTokens,
          temperature: 0.2,
        }),
      }, timeoutMs)
    } catch (error) {
      lastError = error instanceof Error ? error : new Error('AI_REQUEST_FAILED')
      if (lastError.message === 'AI_REQUEST_TIMEOUT') throw lastError
      continue
    }
    if (!response.ok) {
      lastError = new Error(`AI_PROVIDER_ERROR:${response.status}`)
      continue
    }
    let result: ChatCompletionResponse
    try {
      result = await response.json() as ChatCompletionResponse
    } catch {
      throw new Error('AI_PROVIDER_RESPONSE_INVALID')
    }
    const text = result.choices?.[0]?.message?.content?.trim()
    if (!text) throw new Error('AI_PROVIDER_RESPONSE_EMPTY')
    const inputTokens = safeTokens(result.usage?.prompt_tokens, estimatedInputTokens)
    const outputTokens = safeTokens(result.usage?.completion_tokens, Math.max(1, Math.ceil(text.length / 4)))
    const pricedModel = result.model && isKnownModel(result.model) ? result.model : modelId
    const costUsd = calculateActualCostUsd(pricedModel, inputTokens, outputTokens)
    await (options.recordUsage ?? recordUsage)({
      organizationId: input.organizationId,
      taskType,
      tier: route.tier,
      modelId: pricedModel,
      inputTokens,
      outputTokens,
      costUsd,
    })
    return { text, modelId: pricedModel }
  }
  throw lastError ?? new Error('AI_PROVIDER_UNAVAILABLE')
}

async function loadQuota(organizationId: string): Promise<AiQuotaSnapshot> {
  const client = getServiceClient()
  const { data, error } = await client
    .from('organization_usage_limits')
    .select('monthly_token_limit, monthly_budget_usd, current_period_tokens, current_period_cost_usd, hard_stop_enabled')
    .eq('organization_id', organizationId)
    .single()
  if (error) throw new Error('AI_USAGE_LIMITS_UNAVAILABLE')
  return {
    monthlyTokenLimit: Number(data.monthly_token_limit),
    monthlyBudgetUsd: Number(data.monthly_budget_usd),
    currentPeriodTokens: Number(data.current_period_tokens),
    currentPeriodCostUsd: Number(data.current_period_cost_usd),
    hardStopEnabled: data.hard_stop_enabled,
  }
}

async function recordUsage(input: AiUsageRecord): Promise<void> {
  const { error } = await getServiceClient().rpc('record_ai_usage', {
    p_org_id: input.organizationId,
    p_task_type: input.taskType,
    p_model_tier: input.tier,
    p_model_id: input.modelId,
    p_input_tokens: input.inputTokens,
    p_output_tokens: input.outputTokens,
    p_cost_usd: input.costUsd,
  })
  if (error) {
    if (error.message.includes('QUOTA_EXCEEDED')) throw new Error('QUOTA_EXCEEDED')
    throw new Error('AI_USAGE_METERING_FAILED')
  }
}

function getServiceClient(): SupabaseClient {
  if (serviceClient) return serviceClient
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('SUPABASE_SERVER_CONFIGURATION_REQUIRED')
  serviceClient = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  return serviceClient
}

function resolveChatCompletionUrl(value: string): string {
  let base: URL
  try {
    base = new URL(value)
  } catch {
    throw new Error('AI_BASE_URL_INVALID')
  }
  if (base.protocol !== 'https:' && base.hostname !== 'localhost') {
    throw new Error('AI_BASE_URL_INVALID')
  }
  const path = base.pathname.replace(/\/+$/, '')
  if (path.endsWith('/chat/completions')) return base.toString()
  base.pathname = `${path}/chat/completions`.replace(/^\/?/, '/')
  return base.toString()
}

function safeTokens(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : fallback
}

function isKnownModel(modelId: string): boolean {
  try {
    calculateActualCostUsd(modelId, 0, 0)
    return true
  } catch {
    return false
  }
}

async function fetchWithTimeout(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new Error('INVALID_AI_TIMEOUT')
  }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error('AI_REQUEST_TIMEOUT'))
    }, timeoutMs)
  })
  try {
    return await Promise.race([
      fetcher(url, { ...init, signal: controller.signal }),
      timeout,
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
