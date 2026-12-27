export interface ExecutiveBriefAudio {
  mode: 'live' | 'dry_run'
  mimeType: string
  audio?: Uint8Array
  provider: 'openai' | 'none'
}

export async function synthesizeExecutiveBrief(
  script: string,
  dialect: string,
  options: { apiKey?: string; fetcher?: typeof fetch } = {},
): Promise<ExecutiveBriefAudio> {
  if (!script.trim() || script.length > 12_000) throw new Error('EXECUTIVE_TTS_INPUT_INVALID')
  const apiKey = options.apiKey ?? process.env.OPENAI_API_KEY
  if (!apiKey) return { mode: 'dry_run', mimeType: 'audio/mpeg', provider: 'none' }
  const fetcher = options.fetcher ?? fetch
  const response = await fetcher('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini-tts',
      voice: dialect === 'egyptian' ? 'ash' : 'alloy',
      input: script,
      instructions: dialect === 'english'
        ? 'Speak in clear, professional English.'
        : `Speak in clear Arabic with a natural ${dialect} dialect.`,
      response_format: 'mp3',
    }),
  })
  if (!response.ok) throw new Error(`EXECUTIVE_TTS_API_ERROR:${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength === 0 || bytes.byteLength > 10 * 1024 * 1024) {
    throw new Error('EXECUTIVE_TTS_AUDIO_SIZE_INVALID')
  }
  return { mode: 'live', mimeType: 'audio/mpeg', audio: bytes, provider: 'openai' }
}
