import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { decideControlMode } from '../../src/lib/agents/controlModes'
import { GET, handleWhatsAppWebhook, parseWhatsAppWebhook, verifyHubChallenge, verifyWhatsAppSignature } from '../../src/server/whatsapp/webhookHandler'
import { createOpenAIWhisperAdapter, transcribeWhatsAppVoiceNote } from '../../src/server/whatsapp/voiceTranscriber'
import { processInboundWorkflow, type WorkflowDependencies } from '../../src/server/automation/workflowHandlers'
import { createWhatsAppCloudClient } from '../../src/server/whatsapp/cloudClient'
import { RecordingWorkflowStore } from '../helpers/workflowStore'
import { createP0Database, setAuthUser } from '../helpers/pglite'

const OWNER = '61000000-0000-4000-8000-000000000001'

function signed(rawBody: string, secret: string) {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`
}

describe('WhatsApp webhook and control modes', () => {
  it('fails closed on absent or invalid signatures and accepts a valid HMAC', () => {
    const rawBody = '{"object":"whatsapp_business_account"}'
    const signature = signed(rawBody, 'test-app-secret')
    expect(verifyWhatsAppSignature(rawBody, signature, 'test-app-secret')).toBe(true)
    expect(verifyWhatsAppSignature(rawBody, signature, undefined)).toBe(false)
    expect(verifyWhatsAppSignature(rawBody, null, 'test-app-secret')).toBe(false)
    expect(verifyWhatsAppSignature(rawBody, `sha256=${'0'.repeat(64)}`, 'test-app-secret')).toBe(false)
    expect(verifyWhatsAppSignature(`${rawBody} `, signature, 'test-app-secret')).toBe(false)
  })

  it('verifies the Meta hub challenge and parses text, audio, and delivery status events', async () => {
    const url = new URL('https://example.test/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=abc123')
    expect(verifyHubChallenge(url, 'verify-me')).toBe('abc123')
    expect(verifyHubChallenge(url, 'wrong-token')).toBeNull()

    const events = parseWhatsAppWebhook({
      entry: [{
        changes: [{
          value: {
            metadata: { phone_number_id: 'phone-1' },
            contacts: [{ wa_id: '15550001', profile: { name: 'Amina' } }],
            messages: [
              { id: 'wamid-text', from: '15550001', type: 'text', text: { body: 'مرحبا' } },
              { id: 'wamid-audio', from: '15550001', type: 'audio', audio: { id: 'media-1', voice: true } },
            ],
            statuses: [
              { id: 'wamid-text', recipient_id: '15550001', status: 'sent', timestamp: '1' },
              { id: 'wamid-text', recipient_id: '15550001', status: 'delivered', timestamp: '2' },
              { id: 'wamid-text', recipient_id: '15550001', status: 'read', timestamp: '3' },
              { id: 'wamid-text', recipient_id: '15550001', status: 'failed', timestamp: '4' },
              { id: 'ignored', recipient_id: '15550001', status: 'unknown', timestamp: '5' },
            ],
          },
        }],
      }],
    })
    expect(events.map((event) => event.type)).toEqual(['message', 'message', 'status', 'status', 'status', 'status'])
    expect(events[0]).toMatchObject({ type: 'message', text: 'مرحبا', contactName: 'Amina' })
    expect(events[1]).toMatchObject({ type: 'message', audioMediaId: 'media-1' })

    process.env.WHATSAPP_VERIFY_TOKEN = 'verify-me'
    const response = await GET(
      new Request(url),
    )
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('abc123')
    delete process.env.WHATSAPP_VERIFY_TOKEN
  })

  it('rejects an unsigned POST and dispatches only verified payloads', async () => {
    const raw = JSON.stringify({ entry: [] })
    const previousSecret = process.env.WHATSAPP_APP_SECRET
    process.env.WHATSAPP_APP_SECRET = 'app-secret'
    const dispatch = vi.fn(async () => {})
    const bad = await handleWhatsAppWebhook(new Request('https://example.test/hook', {
      method: 'POST',
      body: raw,
    }), dispatch)
    expect(bad.status).toBe(401)
    const good = await handleWhatsAppWebhook(new Request('https://example.test/hook', {
      method: 'POST',
      headers: { 'x-hub-signature-256': signed(raw, 'app-secret') },
      body: raw,
    }), dispatch)
    expect(good.status).toBe(200)
    expect(dispatch).not.toHaveBeenCalled()
    if (previousSecret === undefined) delete process.env.WHATSAPP_APP_SECRET
    else process.env.WHATSAPP_APP_SECRET = previousSecret
  })

  it('downloads Meta voice media and transcribes through the Arabic adapter', async () => {
    const calls: string[] = []
    const fetcher: typeof fetch = async (input) => {
      calls.push(String(input))
      if (calls.length === 1) {
        return new Response(JSON.stringify({ url: 'https://media.test/audio', mime_type: 'audio/ogg' }))
      }
      return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/ogg' } })
    }
    let observed: { language: string; contentType: string } | undefined
    const adapter = createOpenAIWhisperAdapter('server-key', fetcher)
    const transcriptionAdapter = {
      async transcribe(input: { audio: ArrayBuffer; contentType: string; language: 'ar' }) {
        observed = { language: input.language, contentType: input.contentType }
        return 'أبغى أحجز موعد'
      },
    }
    const transcript = await transcribeWhatsAppVoiceNote('media-id', {
      accessToken: 'meta-token',
      fetcher,
      adapter: transcriptionAdapter,
    })
    expect(transcript).toBe('أبغى أحجز موعد')
    expect(calls).toEqual([
      'https://graph.facebook.com/v24.0/media-id',
      'https://media.test/audio',
    ])
    expect(observed).toEqual({ language: 'ar', contentType: 'audio/ogg' })
    expect(adapter).toHaveProperty('transcribe')
    const openAiResponse = await createOpenAIWhisperAdapter('openai-key', async (input, init) => {
      expect(String(input)).toBe('https://api.openai.com/v1/audio/transcriptions')
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer openai-key')
      return new Response(JSON.stringify({ text: 'transcribed by whisper' }))
    }).transcribe({
      audio: new Uint8Array([1, 2]).buffer,
      contentType: 'audio/ogg',
      language: 'ar',
      dialect: 'saudi_najdi',
    })
    expect(openAiResponse).toBe('transcribed by whisper')
    await expect(transcribeWhatsAppVoiceNote('offline-media', { fetcher: undefined }))
      .resolves.toContain('offline-media')
  })

  it('sends text and approved templates through Graph API and uses a dry-run fallback without credentials', async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = []
    const client = createWhatsAppCloudClient({
      accessToken: 'meta-token',
      phoneNumberId: 'phone-1',
      fetcher: async (input, init) => {
        requests.push({
          url: String(input),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        })
        return new Response(JSON.stringify({ messages: [{ id: `wamid-${requests.length}` }] }))
      },
    })
    await expect(client.sendText('15550001', 'Hello')).resolves.toMatchObject({ mode: 'live' })
    await client.sendTemplate('15550001', 'approved_template', 'en_US')
    await client.markAsRead('wamid-1')
    expect(requests).toHaveLength(3)
    expect(requests[0].body).toMatchObject({
      messaging_product: 'whatsapp',
      type: 'text',
      to: '15550001',
    })
    expect(requests[1].body).toMatchObject({
      type: 'template',
      template: { name: 'approved_template', language: { code: 'en_US' } },
    })
    expect(requests[2].body).toMatchObject({ status: 'read', message_id: 'wamid-1' })
    await expect(createWhatsAppCloudClient().sendText('15550001', 'Dry run'))
      .resolves.toMatchObject({ mode: 'mock' })
    expect(() => createWhatsAppCloudClient({ accessToken: 'partial' }))
      .toThrow('WHATSAPP_CLOUD_CREDENTIALS_INCOMPLETE')
  })

  it('uploads and sends executive brief audio, with a credential-free dry-run path', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const client = createWhatsAppCloudClient({
      accessToken: 'meta-token',
      phoneNumberId: 'phone-1',
      fetcher: async (input, init) => {
        calls.push({ url: String(input), init })
        return String(input).endsWith('/media')
          ? new Response(JSON.stringify({ id: 'media-1' }))
          : new Response(JSON.stringify({ messages: [{ id: 'wamid-audio' }] }))
      },
    })
    await expect(client.sendAudio('15550001', new Uint8Array([1, 2, 3])))
      .resolves.toMatchObject({ messageId: 'wamid-audio', mode: 'live' })
    expect(calls).toHaveLength(2)
    expect(calls[0]?.init?.body).toBeInstanceOf(FormData)
    expect(JSON.parse(String(calls[1]?.init?.body))).toMatchObject({
      type: 'audio',
      audio: { id: 'media-1' },
    })
    await expect(createWhatsAppCloudClient().sendAudio('15550001', new Uint8Array([1])))
      .resolves.toMatchObject({ mode: 'mock' })
    await expect(client.sendAudio('15550001', new Uint8Array(), 'audio/mpeg'))
      .rejects.toThrow('WHATSAPP_AUDIO_INPUT_INVALID')
  })

  it('creates a Shadow draft, escalates anger and VIPs, and supports approval and handback', async () => {
    const store = new RecordingWorkflowStore()
    const sent: string[] = []
    const dependencies: WorkflowDependencies = {
      store,
      transcribeVoice: async () => 'أحتاج مساعدة',
      sendWhatsAppText: async (_phone, text) => {
        sent.push(text)
        return { messageId: 'outbound-1' }
      },
      waitForSeconds: async () => {},
    }
    const draft = await processInboundWorkflow({
      organizationId: 'org-1',
      channelId: 'channel-1',
      externalContactId: '15550001',
      externalMessageId: 'inbound-1',
      text: 'هل المنتج متوفر؟',
    }, dependencies)
    expect(draft.draftCreated).toBe(true)
    expect(store.calls.some((call) =>
      call.name === 'createRun' && call.input?.status === 'draft')).toBe(true)
    expect(store.calls.some((call) => call.name === 'createRun'
      && typeof call.input?.result === 'object'
      && call.input.result !== null
      && 'dialectInstructions' in call.input.result)).toBe(true)
    expect(sent).toHaveLength(0)

    store.mode = 'autopilot'
    const autopilot = await processInboundWorkflow({
      organizationId: 'org-1',
      channelId: 'channel-1',
      externalContactId: '15550001',
      externalMessageId: 'inbound-autopilot',
      text: 'What is the price?',
    }, dependencies)
    expect(autopilot).toMatchObject({ mode: 'autopilot', sent: true })
    expect(sent).toHaveLength(1)

    const angry = await processInboundWorkflow({
      organizationId: 'org-1',
      channelId: 'channel-1',
      externalContactId: '15550001',
      externalMessageId: 'inbound-2',
      text: 'I am angry about this terrible service',
    }, dependencies)
    expect(angry).toMatchObject({ mode: 'human_takeover', escalated: true, sent: false })
    expect(store.calls.some((call) => call.name === 'setControlMode')).toBe(true)
    expect(sent).toHaveLength(1)

    const vip = decideControlMode({ mode: 'autopilot', vip: true, now: new Date('2026-12-27T00:00:00Z') })
    expect(vip).toMatchObject({ mode: 'human_takeover', escalated: true, shouldSend: false })
    const handback = decideControlMode({
      mode: 'human_takeover',
      humanTakeoverUntil: new Date('2026-12-26T00:00:00Z'),
      now: new Date('2026-12-27T00:00:00Z'),
    })
    expect(handback).toMatchObject({ mode: 'shadow', handedBack: true, createDraft: true })
  })

  it('approves a Shadow Mode draft only through the P2-A RPC', async () => {
    const db = await createP0Database()
    await setAuthUser(db, OWNER)
    await db.exec(`select create_organization('Shadow Approval', 'shadow-approval')`)
    const orgId = (await db.query<{ id: string }>(
      `select id from organizations where slug = 'shadow-approval'`,
    )).rows[0].id
    const channelId = (await db.query<{ id: string }>(`
      select upsert_whatsapp_channel('${orgId}', 'Main', '+15550003') as id
    `)).rows[0].id
    await db.exec(`select ingest_inbound_message('${orgId}', '${channelId}', '15550001', 'Hello', 'shadow-inbound')`)
    const conversationId = (await db.query<{ id: string }>(
      `select id from conversations where organization_id = '${orgId}'`,
    )).rows[0].id
    const ruleId = (await db.query<{ id: string }>(`
      select upsert_automation_rule('${orgId}', 'Replies', 'whatsapp_message', 'agent_reply') as id
    `)).rows[0].id
    const runId = (await db.query<{ id: string }>(`
      select create_automation_run('${orgId}', '${ruleId}', 'shadow-event', '${conversationId}', 'draft') as id
    `)).rows[0].id
    await db.exec(`select approve_shadow_draft('${orgId}', '${runId}')`)
    expect((await db.query<{ status: string }>(
      `select status from automation_runs where id = '${runId}'`,
    )).rows[0].status).toBe('approved')
  })
})
