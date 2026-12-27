import type { P2Workspace } from './live'

/**
 * The login/onboarding screen is shown until the workspace is ready. A signed-in owner whose
 * workspace could not be loaded may continue with a local trial instead of being stuck.
 */
export function needsAuthGate(input: {
  previewMode: boolean
  workspace: Pick<P2Workspace, 'status' | 'hasSession'>
  trial: boolean
}): boolean {
  if (input.previewMode) return false
  if (input.workspace.status === 'ready') return false
  return !(input.trial && input.workspace.hasSession === true)
}
