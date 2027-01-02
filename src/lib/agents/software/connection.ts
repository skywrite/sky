import { spawn } from 'node:child_process'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { isolatedWorkerEnv } from '#lib/jobs/mod.ts'
import type { Roots } from '../runtime.ts'

export interface Binding {
  binary: string
  key: string
  registration: string
  owner: string
  roots: Roots
  /** Private owner money directory (`DIR_USER_DATA/money`) for mediated purchasing operations. */
  moneyDir?: string
  /** Host-only notebook root. Guest messages cannot choose this path. */
  ownerNotebookDir?: string
  datasetRoots?: import('#lib/datasets/providers/source.ts').Roots
}

// Keep raw guest frames out of the owner's service. The only output is ready/begin/end.
// The broker exits on owner disconnect. A detached package job can safely finish.
export function launchBroker(
  binding: Binding,
  hold: () => () => void,
  closed: () => void,
  capability: 'software' | 'broker' = 'software',
) {
  const file =
    capability === 'software'
      ? new URL('./broker.ts', import.meta.url)
      : new URL('../broker/worker.ts', import.meta.url)
  const child = spawn(process.execPath, ['--no-env-file', fileURLToPath(file)], {
    env: isolatedWorkerEnv(),
  })
  let release: (() => void) | undefined
  let ready = false
  let stopped = false
  const timer = setTimeout(() => stop(), 25_000)
  function stop() {
    if (stopped) return
    stopped = true
    release?.()
    clearTimeout(timer)
    child.stdin.end()
    if (child.exitCode === null)
      setTimeout(() => {
        if (child.exitCode === null) child.kill()
      }, 3000).unref()
    closed()
  }
  child.once('exit', stop)
  child.on('error', stop)
  child.stdin.on('error', stop)
  child.stdout.on('error', stop)
  child.stderr.resume()
  child.stdout.on('data', (data: Buffer) => {
    if (stopped) return
    for (const signal of data.toString()) {
      if (signal === 'R' && !ready) {
        ready = true
        clearTimeout(timer)
      } else if (signal === 'B' && ready && !release) release = hold()
      else if (signal === 'E' && release) {
        release()
        release = undefined
      } else return stop()
    }
  })
  child.stdin.write(JSON.stringify(binding) + '\n')
  return { stop, ready: () => ready && !stopped }
}
