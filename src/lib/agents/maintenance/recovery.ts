import { join } from 'node:path'
import { z } from 'zod'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'

const minute = 60_000
const time = z.number().int().nonnegative()
export const recoveryReason = z.enum(['startup', 'service', 'scheduler', 'crash'])
export type RecoveryReason = z.infer<typeof recoveryReason>
const incident = z.object({
  reason: recoveryReason,
  since: time,
  tries: z.number().int().min(0).max(2),
  retiredLocal: z.literal(true).optional(),
})
const record = z.object({
  attempts: z.array(time).max(2),
  pending: incident
    .extend({
      blocked: z.boolean(),
    })
    .optional(),
  verifiedAt: time.optional(),
  last: incident.optional(),
})
type Recovery = z.infer<typeof record>
const file = (local: string) => join(local, 'agent-watchdog.json')
export const readRecovery = async (local: string) => record.parse((await readJson(file(local))) ?? { attempts: [] })

/** The shell starts a fresh watchdog on every reload, including after an upgrade. Reserve the
 * attempt before terminating anything. A rolling limit also covers brief, apparently healthy boots. */
export async function reserveRestart(local: string, cause: RecoveryReason, now: number) {
  return withProcessLock(file(local) + '.lock', async () => {
    const saved = await readRecovery(local)
    const pending = saved.pending ?? { reason: cause, since: now, tries: 0, blocked: false }
    if (pending.blocked) return 'blocked' as const
    const attempts = saved.attempts.filter((at) => now - at < 60 * minute)
    if (attempts.length >= 2 || pending.tries >= 2) {
      await writeJson(file(local), { ...saved, pending: { ...pending, blocked: true } })
      return 'blocked' as const
    }
    if (attempts.some((at) => now - at < 5 * minute)) {
      // A second incident can start during the cooldown after a verified recovery.
      if (!saved.pending) await writeJson(file(local), { attempts, pending })
      return 'wait' as const
    }
    attempts.push(now)
    await writeJson(file(local), { attempts, pending: { ...pending, reason: cause, tries: pending.tries + 1 } })
    return 'restart' as const
  })
}

export async function recordLocalFallback(local: string) {
  return withProcessLock(file(local) + '.lock', async () => {
    const saved = await readRecovery(local)
    if (!saved.pending) return
    saved.pending.retiredLocal = true
    await writeJson(file(local), saved)
  })
}

export async function confirmRecovery(local: string, now: number) {
  return withProcessLock(file(local) + '.lock', async () => {
    const saved = await readRecovery(local)
    if (!saved.pending) return
    await writeJson(file(local), { attempts: saved.attempts, verifiedAt: now, last: incident.parse(saved.pending) })
  })
}

export function recoveryMessage({ pending, verifiedAt }: Recovery) {
  if (!pending)
    return verifiedAt === undefined
      ? undefined
      : 'Last recovery verified. The service answered and a new scheduled pass completed.'
  const problem = {
    startup: 'Sky did not finish starting.',
    service: 'Sky stopped responding.',
    scheduler: 'Scheduled checks stopped progressing.',
    crash: 'The service exited unexpectedly.',
  }[pending.reason]
  if (!pending.tries && !pending.blocked) return problem + ' Sky is waiting five minutes between automatic restarts.'
  return (
    problem +
    (pending.blocked
      ? ' Automatic restarts stopped. Review the service logs and restart Sky after fixing the cause.'
      : ' Waiting for Sky to answer and a new scheduled pass to finish.')
  )
}

export async function recoveryIssues(local: string) {
  const saved = await readRecovery(local)
  if (!saved.pending) return []
  return [{ component: 'watchdog' as const, message: recoveryMessage(saved)!, href: '/automations' }]
}
