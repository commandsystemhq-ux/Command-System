import type { Dialect } from '../../lib/agents/dialectMirror'

export interface VoiceTranscriptionInput {
  audio: ArrayBuffer
  contentType: string
  language: 'ar'
  dialect?: Dialect
}

export interface VoiceTranscriptionAdapter {
  transcribe(input: VoiceTranscriptionInput): Promise<string>
}

export interface VoiceTranscriberOptions {
  accessToken?: string
  graphApiVersion?: string
  dialect?: Dialect
  adapter?: VoiceTranscriptionAdapter
  fetcher?: typeof fetch
  timeoutMs?: number
}

export function createOpenAIWhisperAdapter(
  apiKey: string,
  fetcher: typeof fetch = fetch,
  options: { baseUrl?: string; model?: string; timeoutMs?: number } = {},
): VoiceTranscriptionAdapter {
  return {
    async transcribe(input) {
      const form = new FormData()
      form.append('file', new Blob([input.audio], { type: input.contentType }), 'voice-note.ogg')
      form.append('model', options.model ?? process.env.STT_MODEL ?? 'whisper-1')
      form.append('language', input.language)
      if (input.dialect) form.append('prompt', `Arabic dialect: ${input.dialect}`)
      const baseUrl = (options.baseUrl ?? process.env.STT_BASE_URL ?? 'https://api.openai.com/v1')
        .replace(/\/+$/, '')
      const endpoint = baseUrl.endsWith('/audio/transcriptions')
        ? baseUrl
        : `${baseUrl}/audio/transcriptions`
      const response = await fetchWithTimeout(fetcher, endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}` },
        body: form,
      }, options.timeoutMs ?? 20_000)
      if (!response.ok) throw new Error(`VOICE_TRANSCRIPTION_ERROR:${response.status}`)
      const result = await response.json() as { text?: string }
      if (!result.text?.trim()) throw new Error('VOICE_TRANSCRIPTION_EMPTY')
      return result.text
    },
  }
}

export async function transcribeWhatsAppVoiceNote(
  mediaId: string,
  options: VoiceTranscriberOptions = {},
): Promise<string> {
  const accessToken = options.accessToken ?? process.env.WHATSAPP_ACCESS_TOKEN
  if (!accessToken) {
    if (process.env.NODE_ENV === 'production') throw new Error('WHATSAPP_MEDIA_CONFIGURATION_REQUIRED')
    return `[تفريغ صوتي تجريبي ${mediaId}]`
  }
  const fetcher = options.fetcher ?? fetch
  const timeoutMs = options.timeoutMs ?? 20_000
  const graphApiVersion = options.graphApiVersion
    ?? process.env.WHATSAPP_GRAPH_API_VERSION
    ?? 'v24.0'
  const metadataResponse = await fetchWithTimeout(fetcher,
    `https://graph.facebook.com/${graphApiVersion}/${encodeURIComponent(mediaId)}`,
    { headers: { authorization: `Bearer ${accessToken}` } },
    timeoutMs,
  )
  if (!metadataResponse.ok) throw new Error(`WHATSAPP_MEDIA_LOOKUP_ERROR:${metadataResponse.status}`)
  const metadata = await metadataResponse.json() as { url?: string; mime_type?: string }
  if (!metadata.url) throw new Error('WHATSAPP_MEDIA_URL_MISSING')
  const mediaResponse = await fetchWithTimeout(fetcher, metadata.url, {
    headers: { authorization: `Bearer ${accessToken}` },
  }, timeoutMs)
  if (!mediaResponse.ok) throw new Error(`WHATSAPP_MEDIA_DOWNLOAD_ERROR:${mediaResponse.status}`)
  const audio = await mediaResponse.arrayBuffer()
  const sttApiKey = process.env.STT_API_KEY ?? process.env.OPENAI_API_KEY
  const adapter = options.adapter
    ?? (sttApiKey ? createOpenAIWhisperAdapter(sttApiKey, fetcher, {
      timeoutMs,
    }) : undefined)
  if (!adapter) {
    if (process.env.NODE_ENV !== 'production') return `[تفريغ صوتي تجريبي ${mediaId}]`
    throw new Error('VOICE_TRANSCRIPTION_ADAPTER_NOT_CONFIGURED')
  }
  const transcript = await adapter.transcribe({
    audio,
    contentType: metadata.mime_type ?? 'audio/ogg',
    language: 'ar',
    ...(options.dialect === undefined ? {} : { dialect: options.dialect }),
  })
  if (!transcript.trim()) throw new Error('VOICE_TRANSCRIPTION_EMPTY')
  return transcript
}

async function fetchWithTimeout(
  fetcher: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new Error('INVALID_STT_TIMEOUT')
  }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error('STT_REQUEST_TIMEOUT'))
    }, timeoutMs)
  })
  try {
    return await Promise.race([
      fetcher(input, { ...init, signal: controller.signal }),
      timeout,
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
