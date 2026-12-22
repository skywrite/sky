import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import * as config from '#config'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { currentInstallation } from '#lib/upgrade/current.ts'
import { recheck, type Range } from '#lib/upgrade/discovery.ts'
import { green, production } from '#lib/upgrade/engine.ts'
import { participate, paused, participants } from '#lib/upgrade/gate.ts'
import { gitText, remoteHead } from '#lib/upgrade/git.ts'
import { policy, type Installation } from '#lib/upgrade/state.ts'
import { updateProblem } from '#lib/upgrade/status.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { readHeartbeat } from '../heartbeat.ts'
import { delegateToTerminalAgent, terminalGuest } from '../terminal/mod.ts'
import { grant, maintain, readDuty } from './duty.ts'
import { supervise } from './loop.ts'

const gate = 'autonomous-ready'
type Pending = {
  target: string
  range?: Range
  scope: string
  gate?: string
  retryAt?: number
  plan?: string
  current?: boolean
}
const pendingFile = (i: Installation) => join(i.state, 'pending.json')

async function pending(i: Installation, target: string) {
  const p = await readJson<Pending>(pendingFile(i))
  const held = await readJson<{ target: string }>(join(i.state, 'restored.json'))
  const settings = await policy(i)
  if (
    paused(i.root) ||
    held?.target === target ||
    p?.current ||
    p?.gate !== gate ||
    p?.target !== target ||
    p.range?.target !== target ||
    p.scope !== (settings.migrate ? 'notebook' : 'app') ||
    (p.plan && !settings.migrate) ||
    settings.mode !== 'autonomous'
  )
    return
  return p
}

// Wake the existing scheduler. It rechecks consent, CI, the target, the active workload, the checkout
// and any notebook plan. A retry never approves a notebook change.
export async function requestRetry(i: Installation, target: string, access: string) {
  await withProcessLock(join(i.root, 'upgrade-lock'), async () => {
    const p = await pending(i, target)
    if (!p || !access || (await grant(i)) !== access)
      throw new Error('The failed update is no longer eligible for an automatic retry.')
    await writeJson(pendingFile(i), { ...p, retryAt: undefined })
  })
}

async function healthy(i: Installation, target: string) {
  if (paused(i.root) || (await updateProblem(i))) return false
  const boot = await readJson<{ head: string; pid: number; error?: boolean }>(join(i.root, 'boot.json'))
  if (
    boot?.head !== target ||
    boot.error ||
    !(await participants(i.root)).some((p) => p.kind === 'service' && p.supervised && p.pid === boot.pid)
  )
    return false
  const [active, running] = await Promise.all([stat(process.execPath), stat('/proc/' + boot.pid + '/exe')])
  if (
    active.dev !== running.dev ||
    active.ino !== running.ino ||
    Bun.version !== (await readFile(join(i.code, '.bun-version'), 'utf8')).trim()
  )
    return false
  const res = await fetch('http://127.0.0.1:9999/health', { redirect: 'error', signal: AbortSignal.timeout(5000) })
  const check = (await res.json()) as { status?: string }
  return res.ok && check.status === 'healthy'
}

export async function maintainGuest(name?: string) {
  if (!terminalGuest()) return
  const i = currentInstallation()
  if (!i.headless || i.code !== '/home/sky/sky-app' || !(await grant(i))) return
  const identity = agentIdentity(readSkyConfigFile()?.parsed.agent)
  if (!identity) return
  const authorized = async () => {
    const settings = await policy(i)
    return (
      terminalGuest() &&
      !paused(i.root) &&
      settings.mode === 'autonomous' &&
      (await readHeartbeat(config, name))?.status === 'active'
    )
  }
  const saved = await readDuty(i)
  if (saved?.phase !== 'waiting' && saved?.phase !== 'working' && !(await updateProblem(i))) return
  const leave = await participate(i.root, 'worker')
  try {
    return await maintain({
      identity,
      install: i,
      authorized,
      evidence: async () => ({ build: await gitText(i.code, 'rev-parse', 'HEAD'), event: await updateProblem(i) }),
      eligible: async (target, original, signal) => {
        const p = await pending(i, target)
        if (!p?.range || p.range.buildHead !== original) return false
        const failure = await updateProblem(i)
        if (failure?.phase !== 'failed' || failure.target !== target || failure.gate !== gate) return false
        await recheck(i, p.range)
        if ((await remoteHead(i.code, signal)) !== target) return false
        await green(i, target, production, gate, signal)
        return true
      },
      decide: supervise,
      terminal: delegateToTerminalAgent,
      retry: (target, access) => requestRetry(i, target, access),
      healthy: (target) => healthy(i, target).catch(() => false),
    })
  } finally {
    leave()
  }
}
