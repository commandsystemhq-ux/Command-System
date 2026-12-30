import { lazy, Suspense } from 'react'
import { AirtableShell } from './components/airtable/AirtableShell'
import { useAppRoute, type AppRoute } from './lib/app/route'
import { useCommandSystem, type SystemPhase } from './lib/app/useCommandSystem'

// The operator console (all internal screens) is a separate chunk that customers never download.
const AdminConsole = lazy(() => import('./components/AdminConsole').then((module) => ({ default: module.AdminConsole })))

export interface AppProps {
  /** Test seams: force a route or starting phase instead of reading the URL / saved workspace. */
  route?: AppRoute
  initialPhase?: SystemPhase
}

function App({ route, initialPhase }: AppProps = {}) {
  const urlRoute = useAppRoute()
  const system = useCommandSystem(initialPhase ? { initialPhase } : {})
  const active = route ?? urlRoute
  if (active === 'admin') {
    return (
      <Suspense fallback={<p role="status">جارٍ التحميل…</p>}>
        <AdminConsole system={system} />
      </Suspense>
    )
  }
  return <AirtableShell system={system} />
}

export default App
