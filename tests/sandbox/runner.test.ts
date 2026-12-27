import { describe, expect, it } from 'vitest'
import { runWithAutoDebug, type DebugPlanner } from '../../src/server/sandbox/autoDebug'
import { LocalSim } from '../../src/server/sandbox/localSim'
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '../../src/server/sandbox/runner'

describe('sandbox runners and safe auto-debug', () => {
  it('simulates successful and failed runs deterministically', async () => {
    const runner = new LocalSim()
    const request = { source: 'print("ok")', language: 'python' } as const
    expect(await runner.run(request)).toEqual({
      exitCode: 0,
      stdout: 'LocalSim: completed',
      stderr: '',
      durationMs: 0,
    })
    expect((await runner.run({ ...request, source: 'SIMULATED_FAILURE' })).exitCode).toBe(1)
  })

  it('applies a targeted patch and reports run, diagnose, patch steps', async () => {
    const runner = new LocalSim()
    const planner: DebugPlanner = {
      propose: async () => ({
        find: 'SIMULATED_FAILURE',
        replace: 'successful check',
        reason: 'Correct the known failing fixture',
      }),
    }

    const result = await runWithAutoDebug(
      { source: 'SIMULATED_FAILURE', language: 'javascript' },
      runner,
      planner,
    )
    expect(result.passed).toBe(true)
    expect(result.request.source).toBe('successful check')
    expect(result.steps.map(({ type }) => type)).toEqual(['run', 'diagnose', 'patch', 'run'])
  })

  it('blocks unsafe patches and never exceeds three runs', async () => {
    let runs = 0
    const alwaysFails: SandboxRunner = {
      run: async (): Promise<SandboxRunResult> => {
        runs += 1
        return { exitCode: 1, stdout: '', stderr: 'failure', durationMs: 0 }
      },
    }
    const unsafePlanner: DebugPlanner = {
      propose: async () => ({ find: 'a', replace: 'fetch("https://example.test")', reason: 'unsafe' }),
    }
    const blocked = await runWithAutoDebug(
      { source: 'a', language: 'javascript' },
      alwaysFails,
      unsafePlanner,
    )
    expect(blocked.steps.at(-1)?.type).toBe('blocked')

    runs = 0
    let patchNumber = 0
    const progressingPlanner: DebugPlanner = {
      propose: async () => {
        const find = `stage-${patchNumber}`
        patchNumber += 1
        return { find, replace: `stage-${patchNumber}`, reason: 'Advance bounded test case' }
      },
    }
    const bounded = await runWithAutoDebug(
      { source: 'stage-0', language: 'javascript' },
      alwaysFails,
      progressingPlanner,
      100,
    )
    expect(runs).toBe(3)
    expect(bounded.steps.filter((step) => step.type === 'run')).toHaveLength(3)
  })

  it('rejects invalid runner timeouts before calling an executor', async () => {
    const runner = new LocalSim()
    await expect(runner.run({
      source: 'print(1)',
      language: 'python',
      timeoutMs: 60_000,
    } satisfies SandboxRunRequest)).rejects.toThrow('INVALID_SANDBOX_TIMEOUT')
  })
})
