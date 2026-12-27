export type SandboxLanguage = 'javascript' | 'python'

export interface SandboxRunRequest {
  source: string
  language: SandboxLanguage
  timeoutMs?: number
}

export interface SandboxRunResult {
  exitCode: number
  stdout: string
  stderr: string
  durationMs: number
}

export interface SandboxRunner {
  run(request: SandboxRunRequest): Promise<SandboxRunResult>
}

export function validateSandboxRequest(request: SandboxRunRequest): Required<SandboxRunRequest> {
  if (typeof request.source !== 'string' || request.source.length === 0 || request.source.length > 50_000) {
    throw new Error('INVALID_SANDBOX_SOURCE')
  }
  if (request.language !== 'javascript' && request.language !== 'python') {
    throw new Error('UNSUPPORTED_SANDBOX_LANGUAGE')
  }
  const timeoutMs = request.timeoutMs ?? 5_000
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 10_000) {
    throw new Error('INVALID_SANDBOX_TIMEOUT')
  }
  return { ...request, timeoutMs }
}
