import { join } from 'node:path'
import { z } from 'zod'
import { boot, isProcessAlive, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { participants, paused } from '#lib/upgrade/gate.ts'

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
      reboot: z.object({ boot: z.uuid(), requester: z.number().int().positive() }).optional(),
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

/** Only a watchdog whose service has exited may ask. Keep the original boot until verification
 * so even another crash immediately after the VM starts cannot request a second reboot. */
export async function requestReboot(local: string, currentBoot = boot) {
  if (!currentBoot) return
  await withProcessLock(file(local) + '.lock', async () => {
    const saved = await readRecovery(local)
    const pending = saved.pending
    if (!pending?.blocked || pending.tries < 2 || pending.reboot) return
    pending.reboot = { boot: currentBoot, requester: process.pid }
    await writeJson(file(local), saved)
  })
}

export async function requestedReboot(local: string, root: string, currentBoot = boot) {
  const pending = (await readRecovery(local)).pending
  if (!pending?.blocked || pending.tries !== 2) return
  const request = pending.reboot
  if (!request || request.boot !== currentBoot || !isProcessAlive(request.requester)) return
  if ((await participants(root)).length || paused(root)) return
  return request.boot
}

// A fixed, unprivileged host probe also works when the guest HTTP server is down.
if (import.meta.main) {
  const { managedGuest } = await import('../managedGuest.ts')
  if (managedGuest()) {
    const { DIR_SKY_LOCAL } = await import('#config')
    const { currentInstallation } = await import('#lib/upgrade/current.ts')
    const request = await requestedReboot(DIR_SKY_LOCAL, currentInstallation().root)
    if (request) console.log(request)
  }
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
  if (pending.reboot?.boot && pending.reboot.boot === boot)
    return problem + ' Sky requested a VM restart once other work finishes.'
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
