import type { SupabaseClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyWorkspace, loadP2Workspace, type P2Workspace } from '../../src/lib/p2/live'
import { startWorkspaceSession } from '../../src/lib/p2/workspaceSession'

const USER_ID = '11111111-1111-4111-8111-111111111111'
const ORG_ID = '22222222-2222-4222-8222-222222222222'

interface FakeOptions {
  session?: boolean
  initError?: { message: string; code?: string; details?: { code?: string; error?: string } } | null
  membership?: { data: unknown; error: { code?: string; message?: string } | null }
  organization?: { data: { name: string } | null; error: { message: string } | null }
}

function fakeClient(options: FakeOptions = {}): SupabaseClient {
  const session = options.session === false
    ? null
    : { access_token: 'token-1', user: { id: USER_ID, email: 'owner@example.com' } }
  const membership = options.membership ?? { data: [{ organization_id: ORG_ID, role: 'owner' }], error: null }
  const organization = options.organization ?? { data: { name: 'عيادة الأمل' }, error: null }
  const chain = (result: unknown) => {
    const node: Record<string, unknown> = {}
    for (const method of ['select', 'eq', 'order']) node[method] = () => node
    node.limit = () => Promise.resolve(result)
    node.maybeSingle = () => Promise.resolve(result)
    return node
  }
  return {
    auth: {
      initialize: () => Promise.resolve({ error: options.initError ?? null }),
      getSession: () => Promise.resolve({ data: { session }, error: null }),
    },
    from: (table: string) => chain(table === 'organization_members' ? membership : organization),
  } as unknown as SupabaseClient
}

describe('loadP2Workspace', () => {
  it('opens the workspace for a signed-in member', async () => {
    expect(await loadP2Workspace(fakeClient())).toMatchObject({
      status: 'ready', organizationId: ORG_ID, organizationName: 'عيادة الأمل', role: 'owner',
      accessToken: 'token-1', hasSession: true, userEmail: 'owner@example.com',
    })
  })

  it('treats a new Google user without an organization as signed in, not signed out', async () => {
    expect(await loadP2Workspace(fakeClient({ membership: { data: [], error: null } }))).toMatchObject({
      status: 'no_org', hasSession: true, userEmail: 'owner@example.com', accessToken: 'token-1',
    })
  })

  it('keeps a valid session when the database tables are missing and says so in Arabic', async () => {
    const workspace = await loadP2Workspace(fakeClient({
      membership: { data: null, error: { code: 'PGRST205', message: 'Could not find the table' } },
    }))
    expect(workspace).toMatchObject({ status: 'error', hasSession: true, setupIssue: true, accessToken: 'token-1' })
    expect(workspace.error).toContain('مساحة العمل لسه ما اتجهّزتش')
  })

  it('keeps a valid session on any other membership failure', async () => {
    const workspace = await loadP2Workspace(fakeClient({
      membership: { data: null, error: { code: '500', message: 'boom' } },
    }))
    expect(workspace).toMatchObject({ status: 'error', hasSession: true, setupIssue: false })
    expect(workspace.error).toContain('جرّب تاني')
  })

  it('does not bounce a signed-in owner back to login because the organization name cannot be read', async () => {
    expect(await loadP2Workspace(fakeClient({ organization: { data: null, error: { message: 'denied' } } })))
      .toMatchObject({ status: 'ready', organizationName: null, hasSession: true })
  })

  it('shows the sign-in error from the URL on the login screen', async () => {
    const workspace = await loadP2Workspace(fakeClient({ session: false }), {
      urlError: { error: 'access_denied', code: 'bad_oauth_callback', description: 'Unable to exchange external code' },
    })
    expect(workspace.status).toBe('signed_out')
    expect(workspace.hasSession).toBeUndefined()
    expect(workspace.authNotice?.message).toContain('محاولة الدخول انتهت')
    expect(workspace.authNotice?.details).toBe('Unable to exchange external code')
  })

  it('surfaces the reason when Supabase fails to turn the callback into a session', async () => {
    const workspace = await loadP2Workspace(fakeClient({
      session: false,
      initError: { message: 'invalid JWT', details: { code: 'bad_jwt' } },
    }))
    expect(workspace.status).toBe('signed_out')
    expect(workspace.authNotice).toEqual({ message: 'ما قدرناش نكمّل تسجيل الدخول. جرّب تاني.', details: 'invalid JWT' })
  })

  it('explains a callback that was never processed once the grace period is over', async () => {
    const waiting = await loadP2Workspace(fakeClient({ session: false }), { callbackPending: false })
    expect(waiting.authNotice).toBeUndefined()
    const unprocessed = await loadP2Workspace(fakeClient({ session: false }), { callbackPending: true })
    expect(unprocessed.authNotice?.message).toContain('نفس المتصفح')
  })

  it('reports a broken connection setting instead of silently showing a demo', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'ref.supabase.co')
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'sb_publishable_x')
    expect(await loadP2Workspace(null)).toMatchObject({ status: 'error' })
    vi.unstubAllEnvs()
    vi.stubEnv('VITE_SUPABASE_URL', '')
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '')
    expect(await loadP2Workspace(null)).toMatchObject({ status: 'demo' })
    vi.unstubAllEnvs()
  })
})

type Listener = (event: string, session: unknown) => void

function sessionClient() {
  let listener: Listener | null = null
  const unsubscribe = vi.fn()
  const client = {
    auth: {
      onAuthStateChange: (callback: Listener) => {
        listener = callback
        return { data: { subscription: { unsubscribe } } }
      },
    },
  } as unknown as SupabaseClient
  return { client, emit: (event: string, session: unknown = { user: {} }) => listener?.(event, session), unsubscribe }
}

const ready: P2Workspace = emptyWorkspace('ready', { organizationId: ORG_ID, hasSession: true })
const signedOut: P2Workspace = emptyWorkspace('signed_out')

describe('startWorkspaceSession', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('applies the first load, then reacts to SIGNED_IN on the next tick (never inside the event callback)', async () => {
    const { client, emit } = sessionClient()
    const load = vi.fn().mockResolvedValue(signedOut)
    const onChange = vi.fn()
    startWorkspaceSession({ client, load, onChange, callbackPending: false })
    await vi.advanceTimersByTimeAsync(0)
    expect(onChange).toHaveBeenLastCalledWith(signedOut)

    load.mockResolvedValue(ready)
    emit('SIGNED_IN')
    expect(load).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(load).toHaveBeenCalledTimes(2)
    expect(onChange).toHaveBeenLastCalledWith(ready)
  })

  it('handles INITIAL_SESSION once the first load has finished, but does not double-load while it is running', async () => {
    const { client, emit } = sessionClient()
    let finish: (workspace: P2Workspace) => void = () => {}
    const load = vi.fn().mockImplementation(() => new Promise<P2Workspace>((resolve) => { finish = resolve }))
    const onChange = vi.fn()
    startWorkspaceSession({ client, load, onChange, callbackPending: false })
    emit('INITIAL_SESSION')
    await vi.advanceTimersByTimeAsync(0)
    expect(load).toHaveBeenCalledTimes(1)
    finish(ready)
    await vi.advanceTimersByTimeAsync(0)
    emit('INITIAL_SESSION')
    await vi.advanceTimersByTimeAsync(0)
    expect(load).toHaveBeenCalledTimes(2)
    emit('INITIAL_SESSION', null)
    await vi.advanceTimersByTimeAsync(0)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('reloads on TOKEN_REFRESHED so API calls always use the fresh access token', async () => {
    const { client, emit } = sessionClient()
    const load = vi.fn().mockResolvedValue(ready)
    startWorkspaceSession({ client, load, onChange: vi.fn(), callbackPending: false })
    await vi.advanceTimersByTimeAsync(0)
    emit('TOKEN_REFRESHED')
    await vi.advanceTimersByTimeAsync(0)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('lets only the newest load update the screen', async () => {
    const { client, emit } = sessionClient()
    const resolvers: Array<(workspace: P2Workspace) => void> = []
    const load = vi.fn().mockImplementation(() => new Promise<P2Workspace>((resolve) => { resolvers.push(resolve) }))
    const onChange = vi.fn()
    startWorkspaceSession({ client, load, onChange, callbackPending: false })
    emit('SIGNED_IN')
    await vi.advanceTimersByTimeAsync(0)
    expect(resolvers).toHaveLength(2)
    resolvers[1]?.(ready)
    await vi.advanceTimersByTimeAsync(0)
    resolvers[0]?.(signedOut)
    await vi.advanceTimersByTimeAsync(0)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(ready)
  })

  it('keeps showing the loading state for an unexplained "signed out" while a sign-in result is still being processed', async () => {
    const { client, emit } = sessionClient()
    const load = vi.fn().mockResolvedValue(signedOut)
    const onChange = vi.fn()
    startWorkspaceSession({ client, load, onChange, callbackPending: true, graceMs: 4_000 })
    await vi.advanceTimersByTimeAsync(0)
    expect(onChange).not.toHaveBeenCalled()
    load.mockResolvedValue(ready)
    emit('SIGNED_IN')
    await vi.advanceTimersByTimeAsync(0)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(ready)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('falls back to the login screen after the grace period if nothing arrived', async () => {
    const { client } = sessionClient()
    const load = vi.fn().mockResolvedValue(signedOut)
    const onChange = vi.fn()
    startWorkspaceSession({ client, load, onChange, callbackPending: true, graceMs: 4_000 })
    await vi.advanceTimersByTimeAsync(3_999)
    expect(onChange).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2)
    expect(load).toHaveBeenLastCalledWith({ graceOver: true })
    expect(onChange).toHaveBeenCalledWith(signedOut)
  })

  it('shows a concrete sign-in error immediately instead of waiting', async () => {
    const { client } = sessionClient()
    const withError = emptyWorkspace('signed_out', { authNotice: { message: 'لغيت تسجيل الدخول قبل ما يكتمل. جرّب تاني.' } })
    const onChange = vi.fn()
    startWorkspaceSession({ client, load: vi.fn().mockResolvedValue(withError), onChange, callbackPending: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(onChange).toHaveBeenCalledWith(withError)
  })

  it('signs out immediately on SIGNED_OUT and ignores loads that were still running', async () => {
    const { client, emit } = sessionClient()
    let finish: (workspace: P2Workspace) => void = () => {}
    const load = vi.fn().mockImplementation(() => new Promise<P2Workspace>((resolve) => { finish = resolve }))
    const onChange = vi.fn()
    startWorkspaceSession({ client, load, onChange, callbackPending: true })
    emit('SIGNED_OUT', null)
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ status: 'signed_out' }))
    finish(ready)
    await vi.advanceTimersByTimeAsync(0)
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('turns a failed load into a clear error state and stops cleanly', async () => {
    const { client, emit, unsubscribe } = sessionClient()
    const load = vi.fn().mockRejectedValue(new Error('network'))
    const onChange = vi.fn()
    const stop = startWorkspaceSession({ client, load, onChange, callbackPending: false })
    await vi.advanceTimersByTimeAsync(0)
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ status: 'error' }))
    stop()
    expect(unsubscribe).toHaveBeenCalledOnce()
    emit('SIGNED_IN')
    await vi.advanceTimersByTimeAsync(10)
    expect(load).toHaveBeenCalledTimes(1)
  })
})
