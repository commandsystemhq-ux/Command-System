import { isIP } from 'node:net'
import { z } from 'zod'

export type SearchCitation = {
  title: string
  url: string
  snippet: string
}

type SearchProvider = 'tavily' | 'brave' | 'serper'

const tavilySchema = z.object({
  results: z.array(z.object({
    title: z.string(),
    url: z.string(),
    content: z.string().optional(),
  })).optional(),
}).passthrough()

const braveSchema = z.object({
  web: z.object({
    results: z.array(z.object({
      title: z.string(),
      url: z.string(),
      description: z.string().optional(),
    })).optional(),
  }).optional(),
}).passthrough()

const serperSchema = z.object({
  organic: z.array(z.object({
    title: z.string(),
    link: z.string(),
    snippet: z.string().optional(),
  })).optional(),
}).passthrough()

const MAX_RESPONSE_BYTES = 1_000_000
const SEARCH_TIMEOUT_MS = 8_000

export async function searchWeb(query: string): Promise<SearchCitation[]> {
  const normalizedQuery = query.trim()
  if (!normalizedQuery || normalizedQuery.length > 500) throw new Error('OMNI_SEARCH_QUERY_INVALID')

  const configuredProvider = selectProvider()
  if (!configuredProvider) throw new Error('OMNI_SEARCH_NOT_CONFIGURED')

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS)
  try {
    const response = await requestSearch(configuredProvider.provider, configuredProvider.apiKey, normalizedQuery, controller.signal)
    if (!response.ok) throw new Error(`OMNI_SEARCH_PROVIDER_ERROR:${response.status}`)
    const contentLength = Number(response.headers.get('content-length') ?? 0)
    if (contentLength > MAX_RESPONSE_BYTES) throw new Error('OMNI_SEARCH_RESPONSE_TOO_LARGE')
    const text = await response.text()
    if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) throw new Error('OMNI_SEARCH_RESPONSE_TOO_LARGE')

    let payload: unknown
    try {
      payload = JSON.parse(text) as unknown
    } catch {
      throw new Error('OMNI_SEARCH_RESPONSE_INVALID')
    }
    return parseCitations(configuredProvider.provider, payload)
  } finally {
    clearTimeout(timeout)
  }
}

function selectProvider(): { provider: SearchProvider; apiKey: string } | null {
  const tavilyKey = process.env.TAVILY_API_KEY?.trim()
  if (tavilyKey) return { provider: 'tavily', apiKey: tavilyKey }
  const braveKey = process.env.BRAVE_SEARCH_API_KEY?.trim()
  if (braveKey) return { provider: 'brave', apiKey: braveKey }
  const serperKey = process.env.SERPER_API_KEY?.trim()
  if (serperKey) return { provider: 'serper', apiKey: serperKey }
  return null
}

function requestSearch(provider: SearchProvider, apiKey: string, query: string, signal: AbortSignal): Promise<Response> {
  return provider === 'tavily'
    ? fetch('https://api.tavily.com/search', {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ api_key: apiKey, query, max_results: 5, search_depth: 'basic' }),
    })
    : provider === 'brave'
      ? fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`, {
        method: 'GET',
        redirect: 'error',
        signal,
        headers: { 'X-Subscription-Token': apiKey, accept: 'application/json' },
      })
      : fetch('https://google.serper.dev/search', {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'X-API-KEY': apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({ q: query, num: 5 }),
      })
}

function parseCitations(provider: SearchProvider, payload: unknown): SearchCitation[] {
  if (provider === 'tavily') {
    const parsed = tavilySchema.safeParse(payload)
    if (!parsed.success) throw new Error('OMNI_SEARCH_RESPONSE_INVALID')
    return (parsed.data.results ?? []).flatMap((result) => citation(result.title, result.url, result.content))
  }
  if (provider === 'brave') {
    const parsed = braveSchema.safeParse(payload)
    if (!parsed.success) throw new Error('OMNI_SEARCH_RESPONSE_INVALID')
    return (parsed.data.web?.results ?? []).flatMap((result) => citation(result.title, result.url, result.description))
  }
  const parsed = serperSchema.safeParse(payload)
  if (!parsed.success) throw new Error('OMNI_SEARCH_RESPONSE_INVALID')
  return (parsed.data.organic ?? []).flatMap((result) => citation(result.title, result.link, result.snippet))
}

function citation(title: string, rawUrl: string, snippet: string | undefined): SearchCitation[] {
  const safeTitle = title.trim().slice(0, 300)
  const safeSnippet = (snippet ?? '').trim().slice(0, 1200)
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return []
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    !safeTitle
    || url.protocol !== 'https:'
    || url.username
    || url.password
    || !host
    || isIP(host)
    || host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
  ) return []
  return [{ title: safeTitle, url: url.toString(), snippet: safeSnippet }]
}
