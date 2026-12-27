import {
  validateSandboxRequest,
  type SandboxRunRequest,
  type SandboxRunResult,
  type SandboxRunner,
} from './runner'

export class LocalSimSandboxRunner implements SandboxRunner {
  async run(input: SandboxRunRequest): Promise<SandboxRunResult> {
    const request = validateSandboxRequest(input)
    const failed = request.source.includes('SIMULATED_FAILURE')
    return {
      exitCode: failed ? 1 : 0,
      stdout: failed ? '' : 'LocalSim: completed',
      stderr: failed ? 'LocalSim: simulated failure' : '',
      durationMs: 0,
    }
  }

}

export { LocalSimSandboxRunner as LocalSim }
