import { useEffect, useState } from 'react'
import { getP2BrowserClient, loadP2Workspace, type P2Workspace } from './live'

const INITIAL_WORKSPACE: P2Workspace = {
  status: 'loading',
  client: null,
  organizationId: null,
  organizationName: null,
  role: null,
  accessToken: null,
}

export function useP2Workspace(demo: boolean): P2Workspace {
  const [workspace, setWorkspace] = useState<P2Workspace>(() =>
    demo ? { ...INITIAL_WORKSPACE, status: 'demo' } : INITIAL_WORKSPACE)

  useEffect(() => {
    if (demo) return
    let active = true
    const load = async () => {
      try {
        const next = await loadP2Workspace()
        if (active) setWorkspace(next)
      } catch {
        if (active) {
          setWorkspace({ ...INITIAL_WORKSPACE, status: 'error', error: 'تعذر الاتصال بالخدمة.' })
        }
      }
    }
    void load()
    const client = getP2BrowserClient()
    const { data } = client?.auth.onAuthStateChange(() => { void load() }) ?? { data: null }
    return () => {
      active = false
      data?.subscription.unsubscribe()
    }
  }, [demo])

  return demo ? { ...INITIAL_WORKSPACE, status: 'demo' } : workspace
}
