import { afterEach, describe, expect, it } from 'vitest'
import {
  generateSmartAgentReply,
  type AiQuotaSnapshot,
  type AiUsageRecord,
} from '../../src/server/ai/smartAgent'
import {
  createOpenAIWhisperAdapter,
  transcribeWhatsAppVoiceNote,
} from '../../src/server/whatsapp/voiceTranscriber'

const savedEnvironment = new Map<string, string | undefined>()

function setEnvironment(values: Record<string, string>) {
  for (const [key, value] of Object.entries(values)) {
    if (!savedEnvironment.has(key)) savedEnvironment.set(key, process.env[key])
    process.env[key] = value
  }
}

afterEach(() => {
  for (const [key, value] of savedEnvironment) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  savedEnvironment.clear()
})

const availableQuota: AiQuotaSnapshot = {
  monthlyTokenLimit: 500_000,
  monthlyBudgetUsd: 100,
  currentPeriodTokens: 1_000,
  currentPeriodCostUsd: 0.1,
  hardStopEnabled: true,
}

describe('server-side voice transcription and AI routing', () => {
  it('builds the configured Arabic STT request and transcribes voice notes end to end', async () => {
    setEnvironment({
      WHATSAPP_ACCESS_TOKEN: 'meta-token',
      WHATSAPP_GRAPH_API_VERSION: 'v24.0',
      STT_API_KEY: 'stt-token',
      STT_BASE_URL: 'https://stt.example.test/v1',
      STT_MODEL: 'whisper-large-v3-turbo',
    })
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input)
      calls.push({ url, init })
      if (calls.length === 1) {
        return new Response(JSON.stringify({
          url: 'https://media.test/voice.ogg',
          mime_type: 'audio/ogg',
        }))
      }
      if (calls.length === 2) return new Response(new Uint8Array([1, 2, 3]))
      const headers = new Headers(init?.headers)
      const form = init?.body as FormData
      expect(headers.get('authorization')).toBe('Bearer stt-token')
      expect(form.get('model')).toBe('whisper-large-v3-turbo')
      expect(form.get('language')).toBe('ar')
      expect(form.get('prompt')).toContain('saudi_najdi')
      return new Response(JSON.stringify({ text: 'أبغى أحجز موعد' }))
    }

    const transcript = await transcribeWhatsAppVoiceNote('media-id', {
      fetcher,
      timeoutMs: 500,
      dialect: 'saudi_najdi',
      adapter: createOpenAIWhisperAdapter('stt-token', fetcher, {
        baseUrl: 'https://stt.example.test/v1',
        model: 'whisper-large-v3-turbo',
        timeoutMs: 500,
      }),
    })
    expect(transcript).toBe('أبغى أحجز موعد')
    expect(calls.map((call) => call.url)).toEqual([
      'https://graph.facebook.com/v24.0/media-id',
      'https://media.test/voice.ogg',
      'https://stt.example.test/v1/audio/transcriptions',
    ])
  })

  it('enforces STT request timeouts even when the mocked fetch never settles', async () => {
    const adapter = createOpenAIWhisperAdapter('stt-token', async () => (
      new Promise<Response>(() => {})
    ), { baseUrl: 'https://stt.example.test/v1', timeoutMs: 5 })
    await expect(adapter.transcribe({
      audio: new Uint8Array([1]).buffer,
      contentType: 'audio/ogg',
      language: 'ar',
    })).rejects.toThrow('STT_REQUEST_TIMEOUT')
  })

  it('routes a real agent request, applies preflight quotas, and atomically meters actual usage', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    const usage: AiUsageRecord[] = []
    const responseFetch: typeof fetch = async (input, init) => {
      requests.push({ url: String(input), init })
      return new Response(JSON.stringify({
        model: 'gpt-4o',
        choices: [{ message: { content: 'أهلًا، يسعدني مساعدتك.' } }],
        usage: { prompt_tokens: 120, completion_tokens: 18 },
      }))
    }
    const result = await generateSmartAgentReply({
      organizationId: 'org-1',
      agent: 'sales',
      content: 'كم سعر المنتج؟',
      dialect: 'saudi_najdi',
      contactName: 'ريم',
    }, {
      apiKey: 'ai-server-key',
      baseUrl: 'https://ai.example.test/v1',
      fetcher: responseFetch,
      loadQuota: async () => availableQuota,
      recordUsage: async (record) => { usage.push(record) },
    })

    expect(result).toEqual({ text: 'أهلًا، يسعدني مساعدتك.', modelId: 'gpt-4o' })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe('https://ai.example.test/v1/chat/completions')
    expect(new Headers(requests[0]?.init?.headers).get('authorization')).toBe('Bearer ai-server-key')
    expect(JSON.parse(String(requests[0]?.init?.body))).toMatchObject({
      model: 'gpt-4o',
      messages: [
        { role: 'system', content: expect.stringContaining('saudi_najdi') },
        { role: 'user', content: 'كم سعر المنتج؟' },
      ],
    })
    expect(usage).toHaveLength(1)
    expect(usage[0]).toMatchObject({
      organizationId: 'org-1',
      modelId: 'gpt-4o',
      inputTokens: 120,
      outputTokens: 18,
    })
  })

  it('rejects calls before contacting the provider when the token quota is exhausted', async () => {
    let requestCount = 0
    const exhausted = { ...availableQuota, monthlyTokenLimit: 20, currentPeriodTokens: 20 }
    await expect(generateSmartAgentReply({
      organizationId: 'org-1',
      agent: 'support',
      content: 'أحتاج مساعدة',
      dialect: 'saudi_hijazi',
    }, {
      apiKey: 'ai-server-key',
      baseUrl: 'https://ai.example.test/v1',
      fetcher: async () => {
        requestCount += 1
        return new Response('{}')
      },
      loadQuota: async () => exhausted,
      recordUsage: async () => {},
    })).rejects.toThrow('QUOTA_EXCEEDED')
    expect(requestCount).toBe(0)
  })

  it('times out stalled AI requests without recording usage', async () => {
    let recorded = false
    await expect(generateSmartAgentReply({
      organizationId: 'org-1',
      agent: 'booking',
      content: 'أريد حجز موعد',
      dialect: 'emirati',
    }, {
      apiKey: 'ai-server-key',
      baseUrl: 'https://ai.example.test/v1',
      timeoutMs: 5,
      fetcher: async () => new Promise<Response>(() => {}),
      loadQuota: async () => availableQuota,
      recordUsage: async () => { recorded = true },
    })).rejects.toThrow('AI_REQUEST_TIMEOUT')
    expect(recorded).toBe(false)
  })
})
