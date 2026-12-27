import {
  validateSandboxRequest,
  type SandboxRunRequest,
  type SandboxRunResult,
  type SandboxRunner,
} from './runner'

const SCRIPT_PATHS = {
  javascript: '/home/user/command-system-runner.js',
  python: '/home/user/command-system-runner.py',
} as const

const COMMANDS = {
  javascript: 'node /home/user/command-system-runner.js',
  python: 'python /home/user/command-system-runner.py',
} as const
const MAX_OUTPUT_LENGTH = 10_000

export class E2BSandboxRunner implements SandboxRunner {
  private readonly apiKey: string | undefined

  constructor(apiKey = process.env.E2B_API_KEY) {
    this.apiKey = apiKey
  }

  async run(input: SandboxRunRequest): Promise<SandboxRunResult> {
    const request = validateSandboxRequest(input)
    if (!this.apiKey) throw new Error('E2B_API_KEY_REQUIRED')
    const startedAt = Date.now()
    const { Sandbox } = await import('e2b')
    const sandbox = await Sandbox.create({
      apiKey: this.apiKey,
      timeoutMs: request.timeoutMs,
      network: { allowOut: [], dnsServers: [] },
    })
    try {
      await sandbox.files.write(SCRIPT_PATHS[request.language], request.source)
      const result = await sandbox.commands.run(COMMANDS[request.language], {
        timeoutMs: request.timeoutMs,
        background: false,
        retainOutput: true,
      })
      return {
        exitCode: result.exitCode,
        stdout: result.stdout.slice(0, MAX_OUTPUT_LENGTH),
        stderr: result.stderr.slice(0, MAX_OUTPUT_LENGTH),
        durationMs: Date.now() - startedAt,
      }
    } finally {
      await sandbox.kill()
    }
  }
}
