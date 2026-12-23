import { spawn } from 'node:child_process'
import process from 'node:process'
import { paused } from '#lib/upgrade/gate.ts'
import type { Installation } from '#lib/upgrade/state.ts'
import { RELOAD_EXIT_CODE } from '#service/reload.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { retireLocalService } from './localSky.ts'
import {
  confirmRecovery,
  readRecovery,
  recordLocalFallback,
  requestReboot,
  reserveRestart,
  type RecoveryReason,
} from './recovery.ts'

const minute = 60_000
type Probe = 'alive' | 'missing' | 'upgrading'

async function probe(port: number): Promise<Probe> {
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/health', {
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    })
    const { status } = (await response.json()) as { status?: string }
    if (response.status === 503 && status === 'unavailable') return 'upgrading'
    if ((response.ok && status === 'healthy') || (response.status === 503 && status === 'degraded')) return 'alive'
  } catch {
    // A timeout is a single missed observation.
  }
  return 'missing'
}

/** Only this child's IPC channel can establish readiness and progress. A healthy response
 * from a stale listener or the previous worker's saved result cannot confirm recovery. */
export function watchProgress(now = () => performance.now()) {
  let since = now()
  let pulse: number | undefined
  let busy = false
  let scheduled = since
  let misses = 0
  let completed = false
  let revision = 0
  function message(value: unknown) {
    if (value === 'held' || value === 'idle') {
      revision++
      if (pulse === undefined) {
        scheduled = now()
        misses = 0
      }
      pulse = now()
      busy = value === 'held'
    }
    if (value === 'checked' || value === 'completed') {
      revision++
      scheduled = now()
      completed = value === 'completed'
    }
  }
  function observe(result: Probe) {
    if (result === 'upgrading') {
      since = scheduled = now()
      misses = 0
      completed = false
      return {}
    }
    const responsive = pulse !== undefined && now() - pulse < minute
    const alive = result === 'alive' && responsive
    misses = alive ? 0 : misses + 1
    let reason: RecoveryReason | undefined
    if (pulse === undefined) {
      if (now() - since >= 5 * minute && misses >= 3) reason = 'startup'
    } else if (misses >= 4) reason = 'service'
    else if (alive && now() - scheduled >= 5 * minute) reason = 'scheduler'
    if (reason) completed = false
    const observed = revision
    return {
      reason: responsive && busy ? undefined : reason,
      responsive,
      verified: alive && completed && !reason,
      // Recording an attempt can block on storage. Reassess a child that woke up meanwhile.
      unchanged: () => revision === observed,
    }
  }
  return { message, observe }
}

interface Options {
  install: Installation
  entry: string
  local: string
  port: number
  intervalMs?: number
  elapsed?: () => number
}

/** Run one service generation. Return to the shell on reload so its update recovery
 * program runs outside the checkout and the next process uses the installed runtime. */
export async function supervise({ install, entry, local, port, intervalMs = 15_000, elapsed }: Options) {
  const progress = watchProgress(elapsed)
  const child = spawn(process.execPath, ['--env-file=.env', 'run', entry, '--guest-service'], {
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  })
  let ended = false
  let code: number | null = null
  let stopping = false
  let terminating = false
  let wake: (() => void) | undefined
  let killTimer: ReturnType<typeof setTimeout> | undefined
  const finish = (status: number | null) => {
    ended = true
    code = status
    clearTimeout(killTimer)
    wake?.()
  }
  child.on('message', progress.message)
  child.once('error', () => {
    if (!child.pid) finish(1)
  })
  child.once('exit', finish)
  function terminate() {
    if (ended || terminating) return
    terminating = true
    child.kill('SIGTERM')
    // Never signal a process number from disk or the child's detached workers.
    killTimer = setTimeout(() => {
      if (!ended) child.kill('SIGKILL')
    }, 5000)
  }
  function stop() {
    stopping = true
    terminate()
    wake?.()
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  const wait = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, intervalMs)
      wake = () => {
        clearTimeout(timer)
        resolve()
      }
    })

  let reserved = false
  let blocked = false
  let requested = false
  let verifying: boolean | undefined
  let warned = false
  try {
    for (;;) {
      if (ended && stopping) return 0
      if (ended && (code === RELOAD_EXIT_CODE || reserved || paused(install.root))) {
        if (reserved && child.pid && (await retireLocalService(install, child.pid)))
          await recordLocalFallback(local).catch(() => console.warn('Could not record the local Sky fallback.'))
        return RELOAD_EXIT_CODE
      }
      if (stopping || terminating) {
        await wait()
        continue
      }
      try {
        if (verifying === undefined) {
          verifying = !!(await readRecovery(local)).pending
          if (ended || stopping) continue
        }
        let reason: RecoveryReason | undefined = 'crash'
        let responsive = false
        let unchanged: (() => boolean) | undefined
        if (!ended) {
          const result = paused(install.root) ? 'upgrading' : await probe(port)
          if (ended || stopping) continue
          const check = progress.observe(paused(install.root) ? 'upgrading' : result)
          if (check.verified && (verifying || reserved)) {
            await confirmRecovery(local, epochMillisecondsNow())
            verifying = reserved = blocked = false
            console.info('Sky recovered. The service answered and a scheduled pass completed.')
          }
          reason = check.reason
          responsive = !!check.responsive
          unchanged = check.unchanged
        }
        if (reason && !blocked && !stopping && !paused(install.root)) {
          const action = reserved ? 'restart' : await reserveRestart(local, reason, epochMillisecondsNow())
          verifying = true
          if (action === 'blocked') {
            blocked = true
            console.warn('Sky automatic restart limit reached. Check sky agent:maintenance --health.')
          }
          if (action === 'restart') {
            reserved = true
            if (ended) continue
            if (!stopping && !paused(install.root) && unchanged?.()) {
              console.warn('Sky watchdog requested a service restart (' + reason + ').')
              if (responsive && child.connected) child.send('reload')
              else terminate()
            }
          }
        }
        if (ended && blocked && !requested && !stopping && !paused(install.root)) {
          await requestReboot(local)
          requested = true
        }
        warned = false
      } catch {
        // A broken budget must never disable a running service or create a supervisor loop.
        if (!warned) console.warn('Could not check automatic recovery. Check local Sky storage.')
        warned = true
      }
      await wait()
    }
  } finally {
    process.off('SIGTERM', stop)
    process.off('SIGINT', stop)
  }
}
