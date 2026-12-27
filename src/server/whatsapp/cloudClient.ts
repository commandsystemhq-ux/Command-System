export interface WhatsAppMessageResult {
  messageId: string
  mode: 'live' | 'mock'
}

export interface WhatsAppCloudOptions {
  accessToken?: string
  phoneNumberId?: string
  graphApiVersion?: string
  fetcher?: typeof fetch
}

export interface WhatsAppCloudClient {
  sendText(to: string, text: string): Promise<WhatsAppMessageResult>
  sendTemplate(to: string, templateName: string, language: string, components?: unknown[]): Promise<WhatsAppMessageResult>
  sendAudio(to: string, audio: Uint8Array, mimeType?: string): Promise<WhatsAppMessageResult>
  markAsRead(messageId: string): Promise<{ mode: 'live' | 'mock' }>
}

let mockMessageSequence = 0

export function createWhatsAppCloudClient(
  options: WhatsAppCloudOptions = {},
): WhatsAppCloudClient {
  const accessToken = options.accessToken ?? process.env.WHATSAPP_ACCESS_TOKEN
  const phoneNumberId = options.phoneNumberId ?? process.env.WHATSAPP_PHONE_NUMBER_ID
  const graphApiVersion = options.graphApiVersion
    ?? process.env.WHATSAPP_GRAPH_API_VERSION
    ?? 'v24.0'
  const fetcher = options.fetcher ?? fetch
  const configured = Boolean(accessToken && phoneNumberId)
  if (Boolean(accessToken) !== Boolean(phoneNumberId)) {
    throw new Error('WHATSAPP_CLOUD_CREDENTIALS_INCOMPLETE')
  }

  const request = async (
    body: Record<string, unknown>,
  ): Promise<WhatsAppMessageResult> => {
    if (!configured) {
      mockMessageSequence += 1
      return { messageId: `mock-message-${mockMessageSequence}`, mode: 'mock' }
    }
    const response = await fetcher(
      `https://graph.facebook.com/${graphApiVersion}/${phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      },
    )
    if (!response.ok) throw new Error(`WHATSAPP_API_ERROR:${response.status}`)
    const result = await response.json() as {
      messages?: Array<{ id?: string }>
    }
    const messageId = result.messages?.[0]?.id
    if (!messageId) throw new Error('WHATSAPP_API_MISSING_MESSAGE_ID')
    return { messageId, mode: 'live' }
  }

  return {
    sendText: (to, text) => request({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { preview_url: false, body: text },
    }),
    sendTemplate: (to, templateName, language, components) => request({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'template',
      template: {
        name: templateName,
        language: { code: language },
        ...(components === undefined ? {} : { components }),
      },
    }),
    async sendAudio(to, audio, mimeType = 'audio/mpeg') {
      if (audio.byteLength === 0 || audio.byteLength > 10 * 1024 * 1024
        || !['audio/mpeg', 'audio/ogg', 'audio/mp4'].includes(mimeType)) {
        throw new Error('WHATSAPP_AUDIO_INPUT_INVALID')
      }
      if (!configured) {
        mockMessageSequence += 1
        return { messageId: `mock-message-${mockMessageSequence}`, mode: 'mock' }
      }
      const form = new FormData()
      form.append('messaging_product', 'whatsapp')
      const audioBuffer = new ArrayBuffer(audio.byteLength)
      new Uint8Array(audioBuffer).set(audio)
      form.append('file', new Blob([audioBuffer], { type: mimeType }), 'executive-brief.mp3')
      const upload = await fetcher(
        `https://graph.facebook.com/${graphApiVersion}/${phoneNumberId}/media`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${accessToken}` },
          body: form,
        },
      )
      if (!upload.ok) throw new Error(`WHATSAPP_MEDIA_UPLOAD_ERROR:${upload.status}`)
      const media = await upload.json() as { id?: string }
      if (!media.id) throw new Error('WHATSAPP_MEDIA_UPLOAD_MISSING_ID')
      return request({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'audio',
        audio: { id: media.id },
      })
    },
    async markAsRead(messageId) {
      if (!configured) return { mode: 'mock' }
      const response = await fetcher(
        `https://graph.facebook.com/${graphApiVersion}/${phoneNumberId}/messages`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${accessToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            status: 'read',
            message_id: messageId,
          }),
        },
      )
      if (!response.ok) throw new Error(`WHATSAPP_API_ERROR:${response.status}`)
      return { mode: 'live' }
    },
  }
}
