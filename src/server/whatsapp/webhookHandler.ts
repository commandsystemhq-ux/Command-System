import { createHmac, timingSafeEqual } from 'node:crypto'
import { routeWebhookEvent } from '../automation/triggerClient'

export type WhatsAppDeliveryStatus = 'sent' | 'delivered' | 'read' | 'failed'

export type ParsedWhatsAppEvent =
  | {
    type: 'message'
    phoneNumberId: string
    externalContactId: string
    externalMessageId: string
    contactName?: string
    text?: string
    audioMediaId?: string
  }
  | {
    type: 'status'
    phoneNumberId: string
    messageId: string
    recipientId: string
    status: WhatsAppDeliveryStatus
    timestamp: string
  }

interface MetaWebhookPayload {
  entry?: Array<{
    changes?: Array<{
      value?: {
        metadata?: { phone_number_id?: string }
        contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>
        messages?: Array<{
          id?: string
          from?: string
          type?: string
          text?: { body?: string }
          audio?: { id?: string; voice?: boolean }
        }>
        statuses?: Array<{
          id?: string
          recipient_id?: string
          status?: string
          timestamp?: string
          errors?: unknown[]
        }>
      }
    }>
  }>
}

export function verifyWhatsAppSignature(
  rawBody: string | Uint8Array,
  signature: string | null,
  appSecret: string | undefined,
): boolean {
  if (!signature || !appSecret) return false
  const match = /^sha256=([a-f0-9]{64})$/i.exec(signature.trim())
  if (!match) return false
  const expected = createHmac('sha256', appSecret).update(rawBody).digest()
  const supplied = Buffer.from(match[1], 'hex')
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

export function verifyHubChallenge(
  url: URL,
  verifyToken: string | undefined,
): string | null {
  const mode = url.searchParams.get('hub.mode')
  const supplied = url.searchParams.get('hub.verify_token')
  const challenge = url.searchParams.get('hub.challenge')
  if (mode !== 'subscribe' || !supplied || !challenge || !verifyToken) return null
  const suppliedBytes = Buffer.from(supplied)
  const expectedBytes = Buffer.from(verifyToken)
  if (suppliedBytes.length !== expectedBytes.length
    || !timingSafeEqual(suppliedBytes, expectedBytes)) return null
  return challenge
}

export function parseWhatsAppWebhook(payload: MetaWebhookPayload): ParsedWhatsAppEvent[] {
  const parsed: ParsedWhatsAppEvent[] = []
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value
      const phoneNumberId = value?.metadata?.phone_number_id
      if (!value || !phoneNumberId) continue
      for (const message of value.messages ?? []) {
        if (!message.id || !message.from) continue
        if (message.type === 'text' && message.text?.body) {
          const contactName = value.contacts?.find((contact) => contact.wa_id === message.from)?.profile?.name
          parsed.push({
            type: 'message',
            phoneNumberId,
            externalContactId: message.from,
            externalMessageId: message.id,
            ...(contactName === undefined ? {} : { contactName }),
            text: message.text.body,
          })
        } else if (message.type === 'audio' && message.audio?.id) {
          const contactName = value.contacts?.find((contact) => contact.wa_id === message.from)?.profile?.name
          parsed.push({
            type: 'message',
            phoneNumberId,
            externalContactId: message.from,
            externalMessageId: message.id,
            ...(contactName === undefined ? {} : { contactName }),
            audioMediaId: message.audio.id,
          })
        }
      }
      for (const status of value.statuses ?? []) {
        if (!status.id || !status.recipient_id || !status.timestamp
          || !['sent', 'delivered', 'read', 'failed'].includes(status.status ?? '')) continue
        parsed.push({
          type: 'status',
          phoneNumberId,
          messageId: status.id,
          recipientId: status.recipient_id,
          status: status.status as WhatsAppDeliveryStatus,
          timestamp: status.timestamp,
        })
      }
    }
  }
  return parsed
}

export async function GET(request: Request): Promise<Response> {
  const challenge = verifyHubChallenge(
    new URL(request.url),
    process.env.WHATSAPP_VERIFY_TOKEN,
  )
  return challenge === null
    ? new Response('Forbidden', { status: 403 })
    : new Response(challenge, { status: 200 })
}

export async function handleWhatsAppWebhook(
  request: Request,
  dispatch: (event: ParsedWhatsAppEvent) => Promise<void> = routeWebhookEvent,
): Promise<Response> {
  const rawBody = await request.text()
  if (!verifyWhatsAppSignature(
    rawBody,
    request.headers.get('x-hub-signature-256'),
    process.env.WHATSAPP_APP_SECRET,
  )) return new Response('Unauthorized', { status: 401 })

  let payload: MetaWebhookPayload
  try {
    payload = JSON.parse(rawBody) as MetaWebhookPayload
  } catch {
    return new Response('Invalid JSON', { status: 400 })
  }
  for (const event of parseWhatsAppWebhook(payload)) await dispatch(event)
  return new Response('EVENT_RECEIVED', { status: 200 })
}

export const POST = handleWhatsAppWebhook
