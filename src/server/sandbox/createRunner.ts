import { E2BSandboxRunner } from './e2bRunner'
import { LocalSimSandboxRunner } from './localSim'
import type { SandboxRunner } from './runner'

export function createSandboxRunner(apiKey = process.env.E2B_API_KEY): SandboxRunner {
  return apiKey ? new E2BSandboxRunner(apiKey) : new LocalSimSandboxRunner()
}
