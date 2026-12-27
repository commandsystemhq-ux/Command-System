import { createClient } from '@supabase/supabase-js'
import { processCreemWebhook } from './providers'

export async function handleCreemWebhook(request: Request): Promise<Response> {
  const secret = process.env.CREEM_WEBHOOK_SECRET
  if (!secret) return new Response('Webhook not configured', { status: 503 })
  const length = Number(request.headers.get('content-length') ?? '0')
  if (length > 1_000_000) return new Response('Payload too large', { status: 413 })
  const rawBody = await request.text()
  if (new TextEncoder().encode(rawBody).byteLength > 1_000_000) {
    return new Response('Payload too large', { status: 413 })
  }
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !serviceKey) return new Response('Billing backend not configured', { status: 503 })
  const client = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const billingClient = {
    rpc(name: string, args: Record<string, unknown>) {
      return client.rpc(name, args)
    },
  }
  try {
    await processCreemWebhook(
      rawBody,
      request.headers.get('creem-signature'),
      billingClient,
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CREEM_WEBHOOK_ERROR'
    const status = message === 'INVALID_CREEM_WEBHOOK_SIGNATURE' ? 401 : 400
    return new Response(message, { status })
  }
  return new Response('EVENT_RECEIVED', { status: 200 })
}

export const POST = handleCreemWebhook
