import { useEffect, useState } from 'react'
import { parseAuthCallback, stripAuthParamsFromUrl, type AuthCallbackInfo } from './authCallback'
import { emptyWorkspace, getP2BrowserClient, loadP2Workspace, type P2Workspace } from './live'
import { startWorkspaceSession } from './workspaceSession'

const INITIAL_WORKSPACE: P2Workspace = emptyWorkspace('loading')

function readCallback(): AuthCallbackInfo {
  return typeof window === 'undefined'
    ? { pending: false, kind: 'none', error: null }
    : parseAuthCallback(window.location)
}

/** Removes leftovers of a finished sign-in from the address bar (never before the exchange). */
function cleanAddressBar(workspace: P2Workspace) {
  if (typeof window === 'undefined' || workspace.status === 'loading') return
  stripAuthParamsFromUrl(window.location, window.history, { afterFailure: !workspace.hasSession })
}

export function useP2Workspace(demo: boolean): P2Workspace {
  // Read once, before Supabase processes (and clears) the sign-in result in the URL.
  const [callback] = useState(readCallback)
  const [workspace, setWorkspace] = useState<P2Workspace>(() =>
    demo ? { ...INITIAL_WORKSPACE, status: 'demo' } : INITIAL_WORKSPACE)

  useEffect(() => {
    if (demo) return
    let urlError = callback.error
    return startWorkspaceSession({
      client: getP2BrowserClient(),
      callbackPending: callback.pending,
      load: ({ graceOver }) => {
        const error = urlError
        urlError = null
        return loadP2Workspace(getP2BrowserClient(), {
          urlError: error,
          callbackPending: callback.pending && graceOver,
        })
      },
      onChange: (next) => {
        setWorkspace(next)
        cleanAddressBar(next)
      },
    })
  }, [demo, callback])

  return demo ? { ...INITIAL_WORKSPACE, status: 'demo' } : workspace
}
