import { spawn } from 'node:child_process'
import * as path from 'node:path'
import { connectivity, intervalMs } from './connectivity.ts'
import { prepareBootstrap } from './safety.ts'
import { nextPoll } from './schedule.ts'
import { nowMs, policy, type Installation } from './state.ts'

export function launchDelay(started: number, now: number, retryAt?: number) {
  if (retryAt && retryAt > now) return Math.min(intervalMs, retryAt - now)
  const remaining = started + intervalMs - now
  return remaining > 0 && remaining <= intervalMs ? remaining : intervalMs
}

// An overdue timer is a portable wake signal, including in a suspended guest.
export const wakeGraceMs = (due: number, now: number) => (now - due > 30_000 ? 10_000 : 0)

/** Supervise one independent updater at a time. A service restart cannot kill the
 * switch, and subsequent attempts always load the newly installed source. */
export function startScheduler(install: Installation, onError: (error: unknown) => void) {
  let stopped = false
  let timer: ReturnType<typeof setTimeout>
  void prepareBootstrap(install.root).catch(() => {})
  const schedule = (delay: number) => {
    if (stopped) return
    const due = nowMs() + delay
    timer = setTimeout(() => {
      const grace = wakeGraceMs(due, nowMs())
      if (grace) schedule(grace)
      else void launch()
    }, delay)
  }
  const launch = async () => {
    const started = nowMs()
    let watching = false
    try {
      const settings = await policy(install)
      if (settings.mode === 'off') return
      watching = true
      if (!(await nextPoll(install, settings)) || stopped) return
      const child = spawn(process.execPath, ['--env-file=.env', 'run', 'lib/upgrade/tick.ts'], {
        cwd: path.join(install.code, 'src'),
        // The service owns this checkout and notebook. A config edit during
        // the night must not redirect its child to another installation.
        env: { ...process.env, SKY_CODE_DIR: install.code, SKY_DIR: install.notebook },
        stdio: 'ignore',
        detached: true,
      })
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', (code) =>
          code === 0 ? resolve() : reject(new Error('Sky upgrade check failed. See sky upgrade:status.')),
        )
      })
    } catch (error) {
      onError(error)
    } finally {
      const state = watching && !stopped ? await connectivity(install).catch(onError) : null
      schedule(launchDelay(started, nowMs(), state?.retryAt))
    }
  }
  void launch()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
