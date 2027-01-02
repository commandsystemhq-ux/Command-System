import { afterEach, describe, expect, it } from 'vitest'
import { planOmniRequest } from '../../src/server/ai/omni'

const originalEnvironment = {
  aiKey: process.env.AI_API_KEY,
  aiBaseUrl: process.env.AI_BASE_URL,
  tavilyKey: process.env.TAVILY_API_KEY,
  braveKey: process.env.BRAVE_SEARCH_API_KEY,
  serperKey: process.env.SERPER_API_KEY,
}

afterEach(() => {
  restoreEnvironment('AI_API_KEY', originalEnvironment.aiKey)
  restoreEnvironment('AI_BASE_URL', originalEnvironment.aiBaseUrl)
  restoreEnvironment('TAVILY_API_KEY', originalEnvironment.tavilyKey)
  restoreEnvironment('BRAVE_SEARCH_API_KEY', originalEnvironment.braveKey)
  restoreEnvironment('SERPER_API_KEY', originalEnvironment.serperKey)
})

describe('Omni live planning requirements', () => {
  it('refuses to generate a deterministic plan when the server LLM is not configured', async () => {
    delete process.env.AI_API_KEY
    delete process.env.AI_BASE_URL
    const result = planOmniRequest({
      organizationId: '93000000-0000-4000-8000-000000000001',
      request: 'أنشئ جدول المشاريع مع حقول الاسم والحالة',
      tables: [],
    })
    await expect(result).rejects.toThrow('OMNI_AI_NOT_CONFIGURED')
  })

  it('requires a configured search provider only for explicit web-search requests', async () => {
    process.env.AI_API_KEY = 'test-key'
    process.env.AI_BASE_URL = 'https://ai.example/v1'
    delete process.env.TAVILY_API_KEY
    delete process.env.BRAVE_SEARCH_API_KEY
    delete process.env.SERPER_API_KEY
    const result = planOmniRequest({
      organizationId: '93000000-0000-4000-8000-000000000001',
      request: 'ابحث لي على الويب عن آخر تحديثات المنتج',
      tables: [],
    })
    await expect(result).rejects.toThrow('OMNI_SEARCH_NOT_CONFIGURED')
  })
})

function restoreEnvironment(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}
