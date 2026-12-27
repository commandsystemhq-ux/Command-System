import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'

export type P2WorkspaceStatus = 'demo' | 'loading' | 'signed_out' | 'no_org' | 'ready' | 'error'

export interface P2Workspace {
  status: P2WorkspaceStatus
  client: SupabaseClient | null
  organizationId: string | null
  organizationName: string | null
  role: 'owner' | 'manager' | 'agent' | 'viewer' | null
  accessToken: string | null
  error?: string
}

export interface InboxConversation {
  id: string
  external_contact_id: string
  contact_name: string | null
  control_mode: 'shadow' | 'autopilot' | 'human_takeover'
  human_takeover_until: string | null
  assigned_user_id: string | null
  lead_score: number
  lead_temperature: 'hot' | 'warm' | 'cold'
  lead_score_reasons: string[]
  created_at: string
  updated_at: string
}

export interface InboxMessage {
  id: string
  direction: 'inbound' | 'outbound'
  content: string
  metadata: Record<string, unknown>
  created_at: string
}

export interface InboxDraft {
  id: string
  content: string
}

const conversationSchema = z.object({
  id: z.string().uuid(),
  external_contact_id: z.string(),
  contact_name: z.string().nullable(),
  control_mode: z.enum(['shadow', 'autopilot', 'human_takeover']),
  human_takeover_until: z.string().nullable(),
  assigned_user_id: z.string().uuid().nullable(),
  lead_score: z.number(),
  lead_temperature: z.enum(['hot', 'warm', 'cold']),
  lead_score_reasons: z.array(z.string()),
  created_at: z.string(),
  updated_at: z.string(),
})

const messageSchema = z.object({
  id: z.string().uuid(),
  direction: z.enum(['inbound', 'outbound']),
  content: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  created_at: z.string(),
})

let browserClient: SupabaseClient | null = null

export function getP2BrowserClient(): SupabaseClient | null {
  const url = import.meta.env.VITE_SUPABASE_URL
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY
  if (!url || !key) return null
  browserClient ??= createClient(url, key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  })
  return browserClient
}

export async function loadP2Workspace(): Promise<P2Workspace> {
  const client = getP2BrowserClient()
  if (!client) {
    return {
      status: 'demo',
      client: null,
      organizationId: null,
      organizationName: null,
      role: null,
      accessToken: null,
    }
  }
  const { data: sessionResult, error: sessionError } = await client.auth.getSession()
  if (sessionError) return workspaceError(client, 'تعذر التحقق من جلسة الدخول.')
  const session = sessionResult.session
  if (!session) {
    return {
      status: 'signed_out',
      client,
      organizationId: null,
      organizationName: null,
      role: null,
      accessToken: null,
    }
  }
  const { data: membershipRows, error: membershipError } = await client
    .from('organization_members')
    .select('organization_id, role')
    .eq('user_id', session.user.id)
    .order('created_at', { ascending: true })
    .limit(1)
  if (membershipError) return workspaceError(client, 'تعذر تحميل عضوية المؤسسة.')
  const membership = membershipRows?.[0]
  if (!membership || !isRole(membership.role)) {
    return {
      status: 'no_org',
      client,
      organizationId: null,
      organizationName: null,
      role: null,
      accessToken: session.access_token,
    }
  }
  const { data: organization, error: organizationError } = await client
    .from('organizations')
    .select('name')
    .eq('id', membership.organization_id)
    .maybeSingle()
  if (organizationError) return workspaceError(client, 'تعذر تحميل اسم المؤسسة.')
  return {
    status: 'ready',
    client,
    organizationId: membership.organization_id,
    organizationName: organization?.name ?? null,
    role: membership.role,
    accessToken: session.access_token,
  }
}

export async function loadInboxConversations(
  client: SupabaseClient,
  organizationId: string,
): Promise<InboxConversation[]> {
  const { data, error } = await client
    .from('conversations')
    .select('id, external_contact_id, contact_name, control_mode, human_takeover_until, assigned_user_id, lead_score, lead_temperature, lead_score_reasons, created_at, updated_at')
    .eq('organization_id', organizationId)
    .order('updated_at', { ascending: false })
  if (error) throw new Error('INBOX_CONVERSATIONS_LOAD_FAILED')
  const result = conversationSchema.array().safeParse(data)
  if (!result.success) throw new Error('INBOX_CONVERSATIONS_INVALID')
  return result.data
}

export async function loadInboxMessages(
  client: SupabaseClient,
  organizationId: string,
  conversationId: string,
): Promise<InboxMessage[]> {
  const { data, error } = await client
    .from('messages')
    .select('id, direction, content, metadata, created_at')
    .eq('organization_id', organizationId)
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: true })
  if (error) throw new Error('INBOX_MESSAGES_LOAD_FAILED')
  const result = messageSchema.array().safeParse(data)
  if (!result.success) throw new Error('INBOX_MESSAGES_INVALID')
  return result.data
}

export async function loadInboxDraft(
  client: SupabaseClient,
  organizationId: string,
  conversationId: string,
): Promise<InboxDraft | null> {
  const { data, error } = await client
    .from('automation_runs')
    .select('id, result')
    .eq('organization_id', organizationId)
    .eq('conversation_id', conversationId)
    .eq('status', 'draft')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw new Error('INBOX_DRAFT_LOAD_FAILED')
  if (!data || !data.result || typeof data.result !== 'object') return null
  const draft = (data.result as Record<string, unknown>).draft
  return typeof data.id === 'string' && typeof draft === 'string'
    ? { id: data.id, content: draft }
    : null
}

export async function callP2Api<T>(
  path: string,
  accessToken: string,
  body: Record<string, unknown>,
): Promise<T> {
  const base = import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') ?? ''
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    let errorCode = 'API_REQUEST_FAILED'
    try {
      const result = await response.json() as { error?: string }
      if (result.error) errorCode = result.error
    } catch {
      errorCode = 'API_REQUEST_FAILED'
    }
    throw new Error(errorCode)
  }
  return response.json() as Promise<T>
}

function workspaceError(client: SupabaseClient, message: string): P2Workspace {
  return {
    status: 'error',
    client,
    organizationId: null,
    organizationName: null,
    role: null,
    accessToken: null,
    error: message,
  }
}

function isRole(value: string): value is NonNullable<P2Workspace['role']> {
  return value === 'owner' || value === 'manager' || value === 'agent' || value === 'viewer'
}
