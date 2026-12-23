import process from 'node:process'
import type { JobRecord } from '#lib/jobs/mod.ts'
import { type LogEvent, type Logger, beginEvent } from '#shared/log.ts'
import { hold, holding, type ActivityHold } from './activity.ts'

export type ScheduleCheck = (tick: LogEvent, release: ActivityHold) => Promise<'checked' | 'completed' | undefined>

/** A saved result can predate a restart. A pass we started or saw running must finish
 * before we can vouch for the scheduler, even if the first HTTP probe was healthy. */
export function workerProgress() {
  let observed: string | undefined
  return (job: Pick<JobRecord<unknown>, 'id' | 'status' | 'result'> | null, active: string) => {
    const completed = job?.status === 'complete' && job.result && job.id === observed
    observed = active
    if (job?.status === 'failed') return
    return completed ? ('completed' as const) : ('checked' as const)
  }
}

/** Guest scheduling must still run when an unrelated sync in the main minute tick hangs.
 * The actual work stays in its detached, single-owner worker, even across a service restart. */
export function guestScheduler(check: ScheduleCheck, log: Logger, upgrading: () => boolean) {
  let checking = false
  const busy = () => upgrading() || holding().length > (checking ? 1 : 0)
  async function run() {
    if (checking || upgrading()) return
    checking = true
    const release = hold('scheduled automation status check')
    const tick = beginEvent(log, 'scheduled-pass', { level: 'debug' })
    try {
      const progress = await check(tick, release)
      if (progress) process.send?.(progress)
      tick.emit()
    } catch (error) {
      tick.fail(error)
    } finally {
      release()
      checking = false
    }
  }
  return { run, busy }
}

export function startGuestScheduler(
  scheduler: ReturnType<typeof guestScheduler>,
  interval: number,
  restart: () => void,
) {
  const pulse = () => process.send?.(scheduler.busy() ? 'held' : 'idle')
  process.on('message', (message) => {
    // The parent saw a recent idle pulse. Recheck admission and all other work right at exit.
    if (message === 'reload' && !scheduler.busy()) restart()
  })
  pulse()
  setInterval(pulse, 10_000)
  void scheduler.run()
  setInterval(scheduler.run, interval)
}
