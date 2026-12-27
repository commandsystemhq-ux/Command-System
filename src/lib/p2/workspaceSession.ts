import type { SupabaseClient } from '@supabase/supabase-js'
import { emptyWorkspace, type P2Workspace } from './live'

export interface WorkspaceSessionOptions {
  client: SupabaseClient | null
  load: (context: { graceOver: boolean }) => Promise<P2Workspace>
  onChange: (workspace: P2Workspace) => void
  /** The URL carried `#access_token=` / `?code=` when the app opened. */
  callbackPending: boolean
  /** How long a "signed out" answer is ignored while that sign-in result is still being processed. */
  graceMs?: number
}

const REFRESH_EVENTS = new Set(['SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED'])
const DEFAULT_GRACE_MS = 4_000

/**
 * Keeps the workspace in sync with Supabase auth events.
 * - Only the newest load may update the UI, so a slow older answer can never overwrite a newer one.
 * - Auth events never trigger loads synchronously (calling auth methods inside the event callback
 *   can deadlock); they schedule one on the next tick.
 * - While an OAuth/magic-link result is still in the URL, a "signed out" answer keeps showing the
 *   loading state until a session event arrives or the grace period ends.
 */
export function startWorkspaceSession(options: WorkspaceSessionOptions): () => void {
  const { client, load, onChange } = options
  let stopped = false
  let latest = 0
  let pending = 0
  let graceOver = !options.callbackPending
  let graceTimer: ReturnType<typeof setTimeout> | undefined
  const timers = new Set<ReturnType<typeof setTimeout>>()

  const deliver = (workspace: P2Workspace) => {
    // A concrete sign-in error is already final; only an unexplained "signed out" is held back.
    if (workspace.status === 'signed_out' && !graceOver && !workspace.authNotice) return
    if (graceTimer !== undefined) {
      clearTimeout(graceTimer)
      graceTimer = undefined
    }
    onChange(workspace)
  }

  const run = () => {
    const mine = ++latest
    pending += 1
    void load({ graceOver })
      .then((workspace) => {
        if (!stopped && mine === latest) deliver(workspace)
      })
      .catch(() => {
        if (!stopped && mine === latest) {
          graceOver = true
          deliver(emptyWorkspace('error', { client, error: 'تعذر الاتصال بالخدمة.' }))
        }
      })
      .finally(() => { pending -= 1 })
  }

  const later = (action: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      if (!stopped) action()
    }, 0)
    timers.add(timer)
  }

  const subscription = client?.auth.onAuthStateChange((event, session) => {
    if (stopped) return
    if (event === 'SIGNED_OUT') {
      latest += 1
      graceOver = true
      deliver(emptyWorkspace('signed_out', { client }))
      return
    }
    if (event === 'INITIAL_SESSION') {
      // The load started on mount already answers this, unless it has finished.
      if (session && pending === 0) later(run)
      return
    }
    if (REFRESH_EVENTS.has(event) && session) later(run)
  })

  run()
  if (!graceOver) {
    graceTimer = setTimeout(() => {
      graceTimer = undefined
      graceOver = true
      if (!stopped) run()
    }, options.graceMs ?? DEFAULT_GRACE_MS)
  }

  return () => {
    stopped = true
    if (graceTimer !== undefined) clearTimeout(graceTimer)
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    subscription?.data.subscription.unsubscribe()
  }
}
