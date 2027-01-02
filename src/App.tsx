import { lazy, Suspense } from 'react'
import { SimpleWorkspace } from './components/SimpleWorkspace'
import { AirtableShell } from './components/airtable/AirtableShell'
import { useAppRoute, type AppRoute } from './lib/app/route'
import { useCommandSystem, type SystemPhase } from './lib/app/useCommandSystem'

// The operator console (all internal screens) is a separate chunk that customers never download.
const AdminConsole = lazy(() => import('./components/AdminConsole').then((module) => ({ default: module.AdminConsole })))
const UiPreview = lazy(() => import('./components/ui/UiPreview').then((module) => ({ default: module.UiPreview })))

export interface AppProps {
  /** Test seams: force a route or starting phase instead of reading the URL / saved workspace. */
  route?: AppRoute
  initialPhase?: SystemPhase
}

function WorkspaceApp({ route, initialPhase }: AppProps) {
  const system = useCommandSystem(initialPhase ? { initialPhase } : {})
  if (route === 'admin') {
    return (
      <Suspense fallback={<p role="status">جارٍ التحميل…</p>}>
        <AdminConsole system={system} />
      </Suspense>
    )
  }
  return <SimpleWorkspace system={system} FullWorkspace={AirtableShell} />
}

function App({ route, initialPhase }: AppProps = {}) {
  const urlRoute = useAppRoute()
  const active = route ?? urlRoute
  if (active === 'ui-preview') {
    return (
      <Suspense fallback={<p role="status">جارٍ التحميل…</p>}>
        <UiPreview />
      </Suspense>
    )
  }
  return <WorkspaceApp route={active} initialPhase={initialPhase} />
}

export default App
