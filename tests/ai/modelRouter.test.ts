import { describe, expect, it } from 'vitest'
import {
  calculateActualCostUsd,
  executeWithRouting,
  routeTask,
} from '../../src/lib/ai/modelRouter'

describe('smart model router', () => {
  it('routes fast tasks', () => {
    expect(routeTask({
      taskType: 'intent_classification',
      estimatedInputTokens: 100,
      estimatedOutputTokens: 50,
    }).tier).toBe('fast')
  })

  it('routes balanced and reasoning tasks', () => {
    expect(routeTask({
      taskType: 'sales_reply', estimatedInputTokens: 100, estimatedOutputTokens: 100,
    }).tier).toBe('balanced')
    expect(routeTask({
      taskType: 'security_audit', estimatedInputTokens: 100, estimatedOutputTokens: 100,
    }).tier).toBe('reasoning')
  })

  it('calculates exact USD cost per million tokens', () => {
    expect(calculateActualCostUsd('gpt-4o-mini', 1_000_000, 1_000_000)).toBe(0.75)
    expect(calculateActualCostUsd('gpt-4o', 100_000, 50_000)).toBe(0.75)
  })

  it('falls back after primary-model failure', async () => {
    const tried: string[] = []
    const result = await executeWithRouting({
      taskType: 'greeting',
      estimatedInputTokens: 10,
      estimatedOutputTokens: 10,
    }, async (modelId) => {
      tried.push(modelId)
      if (modelId === 'gpt-4o-mini') throw new Error('primary failed')
      return 'ok'
    })
    expect(tried).toEqual(['gpt-4o-mini', 'gemini-2.0-flash'])
    expect(result.result).toBe('ok')
  })

  it('blocks hard-stop quota and downgrades when possible', () => {
    expect(() => routeTask({
      taskType: 'architecture_plan',
      estimatedInputTokens: 1_000_000,
      estimatedOutputTokens: 1_000_000,
      remainingBudgetUsd: 0.01,
      hardStopEnabled: true,
    })).toThrow('QUOTA_EXCEEDED')

    const downgraded = routeTask({
      taskType: 'architecture_plan',
      estimatedInputTokens: 100,
      estimatedOutputTokens: 100,
      remainingBudgetUsd: 1,
      hardStopEnabled: false,
    })
    expect(downgraded.downgraded).toBe(false)
  })
})
