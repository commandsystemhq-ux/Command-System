import {
  validateSandboxRequest,
  type SandboxRunRequest,
  type SandboxRunResult,
  type SandboxRunner,
} from './runner'

export interface DebugPatch {
  find: string
  replace: string
  reason: string
}

export interface DebugContext {
  request: SandboxRunRequest
  result: SandboxRunResult
  attempt: number
}

export interface DebugPlanner {
  propose(context: DebugContext): Promise<DebugPatch | null>
}

export type AutoDebugStep =
  | { type: 'run'; attempt: number; exitCode: number }
  | { type: 'diagnose'; attempt: number; summary: string }
  | { type: 'patch'; attempt: number; reason: string }
  | { type: 'blocked'; attempt: number; reason: string }

export interface AutoDebugResult {
  request: SandboxRunRequest
  result: SandboxRunResult
  steps: AutoDebugStep[]
  passed: boolean
}

const MAX_SOURCE_LENGTH = 50_000
const DISALLOWED_PATCH_CONTENT = /\b(?:eval|Function|fetch|XMLHttpRequest|WebSocket|process|require|child_process|exec|spawn)\b|https?:\/\//i

function applySafePatch(source: string, patch: DebugPatch): string | null {
  if (
    !patch.find
    || patch.find.length > 1_000
    || patch.replace.length > 1_000
    || patch.reason.trim().length === 0
    || patch.reason.length > 240
  ) return null
  const firstIndex = source.indexOf(patch.find)
  if (firstIndex === -1 || source.indexOf(patch.find, firstIndex + patch.find.length) !== -1) return null
  if (DISALLOWED_PATCH_CONTENT.test(patch.replace)) return null
  const updated = `${source.slice(0, firstIndex)}${patch.replace}${source.slice(firstIndex + patch.find.length)}`
  return updated.length <= MAX_SOURCE_LENGTH ? updated : null
}

export async function runWithAutoDebug(
  input: SandboxRunRequest,
  runner: SandboxRunner,
  planner?: DebugPlanner,
  maxAttempts = 3,
): Promise<AutoDebugResult> {
  const initial = validateSandboxRequest(input)
  const attempts = Number.isInteger(maxAttempts) ? Math.min(3, Math.max(1, maxAttempts)) : 3
  const steps: AutoDebugStep[] = []
  let request = initial
  let result = await runner.run(request)
  steps.push({ type: 'run', attempt: 1, exitCode: result.exitCode })

  for (let attempt = 2; result.exitCode !== 0 && planner && attempt <= attempts; attempt += 1) {
    steps.push({
      type: 'diagnose',
      attempt: attempt - 1,
      summary: result.stderr.slice(0, 240) || 'Execution returned a non-zero status',
    })
    const patch = await planner.propose({ request, result, attempt: attempt - 1 })
    if (!patch) break
    const updatedSource = applySafePatch(request.source, patch)
    if (updatedSource === null) {
      steps.push({ type: 'blocked', attempt: attempt - 1, reason: 'Unsafe or ambiguous patch' })
      break
    }
    request = { ...request, source: updatedSource }
    steps.push({ type: 'patch', attempt: attempt - 1, reason: patch.reason })
    result = await runner.run(request)
    steps.push({ type: 'run', attempt, exitCode: result.exitCode })
  }

  return { request, result, steps, passed: result.exitCode === 0 }
}
