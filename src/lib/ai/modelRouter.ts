export type ModelTier = 'fast' | 'balanced' | 'reasoning'

export interface ModelCatalogEntry {
  tier: ModelTier
  primaryModel: string
  fallbackModels: string[]
  inputUsdPer1M: number
  outputUsdPer1M: number
}

export const MODEL_CATALOG: Record<ModelTier, ModelCatalogEntry> = {
  fast: {
    tier: 'fast',
    primaryModel: 'gpt-4o-mini',
    fallbackModels: ['gemini-2.0-flash', 'claude-3-haiku'],
    inputUsdPer1M: 0.15,
    outputUsdPer1M: 0.60,
  },
  balanced: {
    tier: 'balanced',
    primaryModel: 'gpt-4o',
    fallbackModels: ['claude-3.5-sonnet', 'gemini-1.5-pro'],
    inputUsdPer1M: 2.50,
    outputUsdPer1M: 10,
  },
  reasoning: {
    tier: 'reasoning',
    primaryModel: 'o3-mini',
    fallbackModels: ['claude-3.7-sonnet', 'gpt-4.1'],
    inputUsdPer1M: 1.10,
    outputUsdPer1M: 4.40,
  },
}

const FAST_TASKS = new Set([
  'greeting', 'intent_classification', 'lead_tagging', 'faq_simple', 'sentiment',
])
const REASONING_TASKS = new Set([
  'sandbox_build', 'auto_debug', 'architecture_plan', 'complex_workflow', 'security_audit',
])

export function classifyTask(taskType: string): ModelTier {
  if (FAST_TASKS.has(taskType)) return 'fast'
  if (REASONING_TASKS.has(taskType)) return 'reasoning'
  return 'balanced'
}

export function estimateCostUsd(
  tier: ModelTier,
  inputTokens: number,
  outputTokens: number,
  catalog: Record<ModelTier, ModelCatalogEntry> = MODEL_CATALOG,
): number {
  const model = catalog[tier]
  const cost = (inputTokens / 1_000_000) * model.inputUsdPer1M
    + (outputTokens / 1_000_000) * model.outputUsdPer1M
  return Number(cost.toFixed(6))
}

export interface RouteInput {
  taskType: string
  estimatedInputTokens: number
  estimatedOutputTokens: number
  complexityHint?: 'low' | 'medium' | 'high'
  remainingBudgetUsd?: number
  hardStopEnabled?: boolean
}

export interface RouteResult {
  tier: ModelTier
  primaryModel: string
  fallbackModels: string[]
  estimatedCostUsd: number
  reason: string
  downgraded?: boolean
}

export function routeTask(input: RouteInput): RouteResult {
  let tier = classifyTask(input.taskType)
  if (input.complexityHint === 'high' && tier === 'balanced') tier = 'reasoning'
  if (input.complexityHint === 'low' && tier === 'balanced') tier = 'fast'

  let cost = estimateCostUsd(tier, input.estimatedInputTokens, input.estimatedOutputTokens)
  const remaining = input.remainingBudgetUsd
  let downgraded = false
  if (remaining !== undefined && cost > remaining) {
    if (tier === 'reasoning') {
      tier = 'balanced'
      cost = estimateCostUsd(tier, input.estimatedInputTokens, input.estimatedOutputTokens)
      downgraded = cost <= remaining
    }
    if (cost > remaining && tier === 'balanced') {
      tier = 'fast'
      cost = estimateCostUsd(tier, input.estimatedInputTokens, input.estimatedOutputTokens)
      downgraded = cost <= remaining
    }
  }

  if (remaining !== undefined && cost > remaining && input.hardStopEnabled === true) {
    throw new Error('QUOTA_EXCEEDED')
  }

  const model = MODEL_CATALOG[tier]
  return {
    tier,
    primaryModel: model.primaryModel,
    fallbackModels: model.fallbackModels,
    estimatedCostUsd: cost,
    downgraded,
    reason: downgraded
      ? 'تم خفض مستوى النموذج ليبقى تقدير التكلفة ضمن الميزانية المتاحة'
      : 'تم اختيار المستوى بناءً على نوع المهمة وتعقيدها والميزانية',
  }
}

export function calculateActualCostUsd(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const entry = Object.values(MODEL_CATALOG).find(
    (model) => model.primaryModel === modelId || model.fallbackModels.includes(modelId),
  )
  if (!entry) throw new Error(`Unknown model: ${modelId}`)
  const cost = (inputTokens / 1_000_000) * entry.inputUsdPer1M
    + (outputTokens / 1_000_000) * entry.outputUsdPer1M
  return Number(cost.toFixed(6))
}

export interface MockExecutor {
  (modelId: string): Promise<unknown>
}

export async function executeWithRouting(
  input: RouteInput,
  executor: MockExecutor,
): Promise<{ result: unknown; modelId: string; route: RouteResult }> {
  const route = routeTask(input)
  const candidates = [route.primaryModel, ...route.fallbackModels]
  let lastError: unknown
  for (const modelId of candidates) {
    try {
      return { result: await executor(modelId), modelId, route }
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('All routed models failed')
}
