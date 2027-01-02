import { lazy, Suspense, useState, type ComponentType } from 'react'
import type { CommandSystem } from '../lib/app/useCommandSystem'
import { needsAuthGate } from '../lib/p2/authGate'
import type { AirtableShellProps } from './airtable/AirtableShell'
import { AuthGate } from './simple/AuthGate'
import { WelcomeChat } from './simple/WelcomeChat'
import './ui/tokens.css'
import './SimpleWorkspace.css'

// The CRM/inbox/simulator screens are only needed after the system is built.
const ReadyWorkspace = lazy(() => import('./simple/ReadyWorkspace').then((module) => ({ default: module.ReadyWorkspace })))

/** The only customer-facing shell: a welcome chat first, then a chat + CRM split workspace. */
export function SimpleWorkspace({ system, FullWorkspace }: {
  system: CommandSystem
  FullWorkspace: ComponentType<AirtableShellProps>
}) {
  const { workspace, phase, previewMode } = system
  const [trial, setTrial] = useState(false)
  const [fullWorkspace, setFullWorkspace] = useState(false)
  if (needsAuthGate({ previewMode, workspace, trial })) {
    return <div className="sw-app dark"><AuthGate workspace={workspace} onTrial={() => setTrial(true)} /></div>
  }
  if (phase !== 'ready') {
    return <div className="sw-app dark"><WelcomeChat system={system} /></div>
  }
  if (fullWorkspace) {
    return (
      <FullWorkspace
        system={system}
        onReturnToTrial={() => setFullWorkspace(false)}
      />
    )
  }
  return (
    <Suspense fallback={<div className="sw-app dark"><p className="sw-progress" role="status"><span className="sw-pulse" />لحظة واحدة…</p></div>}>
      <ReadyWorkspace system={system} onOpenFullWorkspace={() => setFullWorkspace(true)} />
    </Suspense>
  )
}
