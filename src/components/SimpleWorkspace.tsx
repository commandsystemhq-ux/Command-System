import { lazy, Suspense, useState } from 'react'
import type { CommandSystem } from '../lib/app/useCommandSystem'
import { needsAuthGate } from '../lib/p2/authGate'
import { AuthGate } from './simple/AuthGate'
import { WelcomeChat } from './simple/WelcomeChat'
import './SimpleWorkspace.css'

// The CRM/inbox/simulator screens are only needed after the system is built.
const ReadyWorkspace = lazy(() => import('./simple/ReadyWorkspace').then((module) => ({ default: module.ReadyWorkspace })))

/** The only customer-facing shell: a welcome chat first, then a chat + CRM split workspace. */
export function SimpleWorkspace({ system }: { system: CommandSystem }) {
  const { workspace, phase, previewMode } = system
  const [trial, setTrial] = useState(false)
  if (needsAuthGate({ previewMode, workspace, trial })) {
    return <div className="sw-app dark"><AuthGate workspace={workspace} onTrial={() => setTrial(true)} /></div>
  }
  if (phase !== 'ready') {
    return <div className="sw-app dark"><WelcomeChat system={system} /></div>
  }
  return (
    <Suspense fallback={<div className="sw-app dark"><p className="sw-progress" role="status"><span className="sw-pulse" />لحظة واحدة…</p></div>}>
      <ReadyWorkspace system={system} />
    </Suspense>
  )
}
