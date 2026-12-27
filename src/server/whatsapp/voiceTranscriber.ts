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
  adapter?: VoiceTranscriptionAdapter
  fetcher?: typeof fetch
}

export function createOpenAIWhisperAdapter(
  apiKey: string,
  fetcher: typeof fetch = fetch,
): VoiceTranscriptionAdapter {
  return {
    async transcribe(input) {
      const form = new FormData()
      form.append('file', new Blob([input.audio], { type: input.contentType }), 'voice-note.ogg')
      form.append('model', 'whisper-1')
      form.append('language', input.language)
      if (input.dialect) form.append('prompt', `Arabic dialect: ${input.dialect}`)
      const response = await fetcher('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}` },
        body: form,
      })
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
  if (!accessToken) return `[تفريغ صوتي تجريبي ${mediaId}]`
  const fetcher = options.fetcher ?? fetch
  const graphApiVersion = options.graphApiVersion
    ?? process.env.WHATSAPP_GRAPH_API_VERSION
    ?? 'v24.0'
  const metadataResponse = await fetcher(
    `https://graph.facebook.com/${graphApiVersion}/${encodeURIComponent(mediaId)}`,
    { headers: { authorization: `Bearer ${accessToken}` } },
  )
  if (!metadataResponse.ok) throw new Error(`WHATSAPP_MEDIA_LOOKUP_ERROR:${metadataResponse.status}`)
  const metadata = await metadataResponse.json() as { url?: string; mime_type?: string }
  if (!metadata.url) throw new Error('WHATSAPP_MEDIA_URL_MISSING')
  const mediaResponse = await fetcher(metadata.url, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (!mediaResponse.ok) throw new Error(`WHATSAPP_MEDIA_DOWNLOAD_ERROR:${mediaResponse.status}`)
  const audio = await mediaResponse.arrayBuffer()
  const openAiKey = process.env.OPENAI_API_KEY
  const adapter = options.adapter
    ?? (openAiKey ? createOpenAIWhisperAdapter(openAiKey, fetcher) : undefined)
  if (!adapter) throw new Error('VOICE_TRANSCRIPTION_ADAPTER_NOT_CONFIGURED')
  const transcript = await adapter.transcribe({
    audio,
    contentType: metadata.mime_type ?? 'audio/ogg',
    language: 'ar',
  })
  if (!transcript.trim()) throw new Error('VOICE_TRANSCRIPTION_EMPTY')
  return transcript
}
