import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import {
  describeAuthError,
  UNPROCESSED_CALLBACK_NOTICE,
  type AuthNotice,
  type AuthUrlError,
} from './authCallback'

export type P2WorkspaceStatus = 'demo' | 'loading' | 'signed_out' | 'no_org' | 'ready' | 'error'

export interface P2Workspace {
  status: P2WorkspaceStatus
  client: SupabaseClient | null
  organizationId: string | null
  organizationName: string | null
  role: 'owner' | 'manager' | 'agent' | 'viewer' | null
  accessToken: string | null
  error?: string
  /** True whenever a valid Supabase session exists, even if the workspace could not be loaded. */
  hasSession?: boolean
  userEmail?: string | null
  /** Plain-Arabic reason shown on the login screen (sign-in error returned in the URL, etc.). */
  authNotice?: AuthNotice
  /** The database has not been prepared yet (missing tables/functions). */
  setupIssue?: boolean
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

const SERVICE_PATH_SUFFIX = /\/(?:rest|auth|storage|realtime|functions)\/v1\/?$/i

/**
 * Accepts the project URL as pasted from a dashboard: strips a trailing service path such as
 * `/rest/v1` so OAuth never navigates the browser to `.../rest/v1/auth/v1/authorize`.
 */
export function normalizeSupabaseUrl(value: string | undefined | null): string | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const path = url.pathname.replace(SERVICE_PATH_SUFFIX, '').replace(/\/+$/, '')
  return `${url.origin}${path}`
}

export function getP2BrowserClient(): SupabaseClient | null {
  const url = normalizeSupabaseUrl(import.meta.env.VITE_SUPABASE_URL)
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim()
  if (!url || !key) return null
  browserClient ??= createClient(url, key, {
    // `detectSessionInUrl` lets Supabase exchange `#access_token=` / `?code=` when the client starts.
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  })
  return browserClient
}

export function emptyWorkspace(status: P2WorkspaceStatus, extra: Partial<P2Workspace> = {}): P2Workspace {
  return {
    status,
    client: null,
    organizationId: null,
    organizationName: null,
    role: null,
    accessToken: null,
    ...extra,
  }
}

export function isDatabaseSetupError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false
  if (['PGRST205', 'PGRST202', '42P01', '42883', '3F000'].includes(error.code ?? '')) return true
  return /schema cache|does not exist/i.test(error.message ?? '')
}

export const SETUP_NOT_READY_MESSAGE
  = 'حسابك شغال ✅ لكن مساحة العمل لسه ما اتجهّزتش على الخادم. ممكن تكمّل بنسخة تجريبية دلوقتي.'
export const WORKSPACE_LOAD_FAILED_MESSAGE
  = 'حسابك شغال ✅ لكن معرفناش نحمّل مساحة عملك دلوقتي. جرّب تاني بعد لحظة.'
export const CONNECTION_CONFIG_MESSAGE = 'إعدادات الاتصال بالخادم مش مظبوطة.'

type AuthErrorLike = { message?: string; code?: string; details?: { code?: string; error?: string } }

export async function loadP2Workspace(
  client: SupabaseClient | null = getP2BrowserClient(),
  options: { urlError?: AuthUrlError | null; callbackPending?: boolean } = {},
): Promise<P2Workspace> {
  if (!client) {
    // Without a client the build had no (valid) Supabase settings: never silently look like a demo.
    return import.meta.env.VITE_SUPABASE_URL || import.meta.env.VITE_SUPABASE_ANON_KEY
      ? emptyWorkspace('error', { error: CONNECTION_CONFIG_MESSAGE })
      : emptyWorkspace('demo')
  }
  // `initialize()` resolves after any `#access_token=` / `?code=` in the URL was processed, and it
  // reports why that failed instead of silently leaving the user signed out.
  const init = await client.auth.initialize()
  const { data: sessionResult, error: sessionError } = await client.auth.getSession()
  if (sessionError) return workspaceError(client, 'تعذر التحقق من جلسة الدخول.')
  const session = sessionResult.session
  if (!session) {
    let authNotice: AuthNotice | undefined
    if (options.urlError) authNotice = describeAuthError(options.urlError)
    else if (init.error) {
      const failure = init.error as AuthErrorLike
      authNotice = describeAuthError({
        error: failure.details?.error,
        code: failure.details?.code ?? failure.code,
        message: failure.message,
      })
    }
    else if (options.callbackPending) authNotice = UNPROCESSED_CALLBACK_NOTICE
    return emptyWorkspace('signed_out', { client, ...(authNotice ? { authNotice } : {}) })
  }
  const identity = { hasSession: true, userEmail: session.user.email ?? null }
  const { data: membershipRows, error: membershipError } = await client
    .from('organization_members')
    .select('organization_id, role')
    .eq('user_id', session.user.id)
    .order('created_at', { ascending: true })
    .limit(1)
  if (membershipError) {
    const setupIssue = isDatabaseSetupError(membershipError)
    return emptyWorkspace('error', {
      client,
      accessToken: session.access_token,
      ...identity,
      setupIssue,
      error: setupIssue ? SETUP_NOT_READY_MESSAGE : WORKSPACE_LOAD_FAILED_MESSAGE,
    })
  }
  const membership = membershipRows?.[0]
  if (!membership || !isRole(membership.role)) {
    return emptyWorkspace('no_org', { client, accessToken: session.access_token, ...identity })
  }
  // The organization name is cosmetic: failing to read it must never send a signed-in owner away.
  const { data: organization } = await client
    .from('organizations')
    .select('name')
    .eq('id', membership.organization_id)
    .maybeSingle()
  return {
    status: 'ready',
    client,
    organizationId: membership.organization_id,
    organizationName: organization?.name ?? null,
    role: membership.role,
    accessToken: session.access_token,
    ...identity,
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
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
    const responseType = contentType.includes('html')
      ? 'HTML'
      : contentType.includes('json')
        ? 'JSON'
        : 'TEXT'
    let reason = responseType
    if (responseType === 'JSON') {
      try {
        const result: unknown = await response.json()
        if (
          typeof result === 'object'
          && result !== null
          && 'error' in result
          && typeof result.error === 'string'
          && /^[A-Z][A-Z0-9_]{0,63}$/.test(result.error)
        ) {
          reason = result.error
        }
      } catch {
        reason = 'INVALID_JSON'
      }
    }
    throw new Error(`API_REQUEST_FAILED:HTTP_${response.status}_${reason}`)
  }
  return response.json() as Promise<T>
}

function workspaceError(client: SupabaseClient, message: string): P2Workspace {
  return emptyWorkspace('error', { client, error: message })
}

function isRole(value: string): value is NonNullable<P2Workspace['role']> {
  return value === 'owner' || value === 'manager' || value === 'agent' || value === 'viewer'
}
