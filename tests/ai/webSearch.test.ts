import { afterEach, describe, expect, it, vi } from 'vitest'
import { searchWeb } from '../../src/server/ai/webSearch'

const originalEnvironment = {
  tavilyKey: process.env.TAVILY_API_KEY,
  braveKey: process.env.BRAVE_SEARCH_API_KEY,
  serperKey: process.env.SERPER_API_KEY,
}
const originalFetch = globalThis.fetch

afterEach(() => {
  restoreEnvironment('TAVILY_API_KEY', originalEnvironment.tavilyKey)
  restoreEnvironment('BRAVE_SEARCH_API_KEY', originalEnvironment.braveKey)
  restoreEnvironment('SERPER_API_KEY', originalEnvironment.serperKey)
  globalThis.fetch = originalFetch
  vi.useRealTimers()
})

describe('server web search adapter', () => {
  it('reports missing server configuration without attempting a request', async () => {
    delete process.env.TAVILY_API_KEY
    delete process.env.BRAVE_SEARCH_API_KEY
    delete process.env.SERPER_API_KEY
    const fetchMock = vi.fn<typeof fetch>()
    globalThis.fetch = fetchMock

    await expect(searchWeb('current product news')).rejects.toThrow('OMNI_SEARCH_NOT_CONFIGURED')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('normalizes valid Tavily results and drops non-HTTPS or private citations', async () => {
    process.env.TAVILY_API_KEY = 'test-key'
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      results: [
        { title: 'Official source', url: 'https://example.org/docs', content: 'Verified result' },
        { title: 'Local target', url: 'https://127.0.0.1/admin', content: 'Must be dropped' },
        { title: 'Plain HTTP', url: 'http://example.org', content: 'Must be dropped' },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))

    await expect(searchWeb('verified query')).resolves.toEqual([{
      title: 'Official source',
      url: 'https://example.org/docs',
      snippet: 'Verified result',
    }])
    expect(globalThis.fetch).toHaveBeenCalledWith('https://api.tavily.com/search', expect.objectContaining({
      method: 'POST',
      redirect: 'error',
    }))
  })

  it('fails closed when a search provider returns a redirect or error status', async () => {
    process.env.BRAVE_SEARCH_API_KEY = 'test-key'
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 503 }))
    await expect(searchWeb('query')).rejects.toThrow('OMNI_SEARCH_PROVIDER_ERROR:503')
  })
})

function restoreEnvironment(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}
