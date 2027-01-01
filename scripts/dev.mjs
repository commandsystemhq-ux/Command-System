import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { loadEnv } from 'vite'

const root = process.cwd()
const env = { ...loadEnv('development', root, ''), ...process.env }
const tsxCli = resolve(root, 'node_modules', 'tsx', 'dist', 'cli.mjs')
const viteCli = resolve(root, 'node_modules', 'vite', 'bin', 'vite.js')
const children = [
  spawn(process.execPath, [tsxCli, 'watch', 'src/server/api/index.ts'], {
    cwd: root,
    env,
    stdio: 'inherit',
  }),
  spawn(process.execPath, [viteCli], {
    cwd: root,
    env,
    stdio: 'inherit',
  }),
]

let stopping = false

function stop(code) {
  if (stopping) return
  stopping = true
  process.exitCode = code
  for (const child of children) {
    if (child.exitCode === null && !child.killed) child.kill()
  }
}

for (const child of children) {
  child.on('error', () => stop(1))
  child.on('exit', (code) => {
    if (!stopping) stop(code ?? 1)
  })
}

process.once('SIGINT', () => stop(0))
process.once('SIGTERM', () => stop(0))
