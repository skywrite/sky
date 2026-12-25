import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { isProcessAlive, readJson } from '#lib/jobs/files.ts'
import { isolatedWorkerEnv } from '#lib/jobs/mod.ts'
import { machine, stateDir, vmName, type Roots } from '../runtime.ts'
import { directory, logEvent } from './state.ts'

export async function mediated(local: string, registration: string) {
  const data = await readJson<{ worker: number; pid: number; registration: string }>(
    join(directory(local), 'gateway.json'),
  )
  return !!data && data.registration === registration && isProcessAlive(data.pid) && isProcessAlive(data.worker)
}

export async function startMediated(binary: string, roots: Roots, registration: string) {
  const local = roots.DIR_SKY_LOCAL
  const token = randomBytes(32).toString('hex')
  const child = spawn(process.execPath, ['--no-env-file', fileURLToPath(new URL('./gateway.ts', import.meta.url))], {
    env: isolatedWorkerEnv(),
    detached: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  child.stdin.on('error', () => {})
  child.on('error', () => child.stdout.destroy())
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const next = async () => {
    const timer = setTimeout(() => child.kill(), 10000)
    try {
      return (await lines.next()).value
    } finally {
      clearTimeout(timer)
    }
  }
  let launched = false
  const vm = machine(binary, roots)
  try {
    child.stdin.write(JSON.stringify({ local, registration, token }) + '\n')
    const port = await next()
    if (!port || !/^\d{1,5}$/.test(port)) throw new Error('Network gateway could not start.')
    const result = await promisify(execFile)(
      binary,
      [
        '--state-dir',
        stateDir(roots),
        'machine',
        'start',
        '--name',
        vmName,
        '--mediated-egress',
        '--egress-interceptor',
        '127.0.0.1:' + port,
      ],
      { env: { ...isolatedWorkerEnv(), SMOLVM_INTERCEPTOR_TOKEN: token }, timeout: 240000 },
    )
    launched = true
    const current = await vm.inspect()
    if (!current?.pid || current.state !== 'running') throw new Error('No running VM to bind.')
    const id = current.mediation_machine_id ?? /mediation.*?([a-f0-9]{32})/i.exec(result.stdout)?.[1]
    child.stdin.write(JSON.stringify({ pid: current.pid, machine: id }) + '\n')
    if ((await next()) !== 'ready') throw new Error('Network binding failed.')
    await logEvent(local, 'network', 'complete', 'Host network mediation started', undefined, {
      operation: 'gateway start',
      evidence: 'confirmed',
    })
    child.unref()
  } catch {
    child.kill()
    if (launched) await vm.command(['stop', '--name', vmName], 90_000)
    throw new Error(
      'Could not start with host network controls. Check SmolVM, remove incompatible credential bindings and retry.',
    )
  } finally {
    child.stdin.end()
    child.stdout.destroy()
  }
}
