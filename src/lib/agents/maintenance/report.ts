import { z } from 'zod'
import { draftActivity, repairIncident, workRequest } from '#lib/agents/work/assignment.ts'
import type { AssignmentStore } from '#lib/agents/work/store.ts'
import { hash } from '#lib/jobs/files.ts'
import type { Installation } from '#lib/upgrade/state.ts'
import { history, remoteCheckFailed, updateProblem } from '#lib/upgrade/status.ts'
import { Id } from '#lib/workstreams/types.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { currentDuty, dutyId, grant } from './duty.ts'
import {
  failureThreshold,
  heartbeatSignal,
  operationalCode,
  operationalComponent,
  operationalHistory,
  repairStatus,
  stalledRepair,
} from './health.ts'
import { readRecovery, recoveryReason } from './recovery.ts'

// Guest text, terminal output, URLs and file names stay out of automatic reports.
// Work already has a separate, checked channel for reading the private evidence.
const incident = z
  .strictObject({
    id: z.string().regex(/^[a-f0-9]{64}$/),
    at: z.number().int().nonnegative().max(8_640_000_000_000_000),
    state: z.enum(['checking', 'decision', 'blocked', 'verified']),
    component: z.enum([...operationalComponent.options, 'watchdog', 'update', 'updater', 'records']),
    attempts: z.number().int().nonnegative().optional(),
    code: operationalCode.optional(),
    repair: repairStatus.optional(),
    stalled: z.literal(true).optional(),
    signals: z.array(heartbeatSignal).max(failureThreshold).optional(),
    reason: recoveryReason.optional(),
    retiredLocal: z.literal(true).optional(),
    workId: Id.optional(),
    target: z
      .string()
      .regex(/^[a-f0-9]{40}$/)
      .optional(),
  })
  .refine(({ component, attempts, reason, retiredLocal, target, workId, code, state, repair, signals, stalled }) => {
    if (signals && component !== 'heartbeat') return false
    if (stalled && (repair || state !== 'blocked')) return false
    if (
      (repair || stalled) &&
      (workId ||
        !operationalComponent.safeParse(component).success ||
        component === 'assignment' ||
        component === 'projects')
    )
      return false
    if (component === 'watchdog')
      return !!reason && attempts !== undefined && attempts <= 2 && state !== 'decision' && !target && !workId && !code
    if (reason || retiredLocal) return false
    if (component === 'update') return !!target && !workId && !code && attempts === undefined
    if (component === 'records' || component === 'updater')
      return state === 'blocked' && !target && !workId && !code && attempts === undefined
    return (
      !target &&
      attempts !== undefined &&
      attempts >= (component === 'assignment' ? 1 : failureThreshold) &&
      (state !== 'decision' || !!workId)
    )
  })
export const maintenanceReport = z.strictObject({
  protocol: z.literal(1),
  agent: z.string().max(40),
  items: z
    .array(incident)
    .max(32)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length),
})
export type MaintenanceReport = z.infer<typeof maintenanceReport>
export type Incident = z.infer<typeof incident>
const minute = 60_000
const priority = { decision: 0, blocked: 1, checking: 2, verified: 3 }

export async function guestReport(
  agent: string,
  local: string,
  install: Installation,
  store: Pick<AssignmentStore, 'list' | 'today'>,
  now = epochMillisecondsNow(),
): Promise<MaintenanceReport> {
  const items: Incident[] = []
  const add = (item: Incident) => items.push(incident.parse(item))
  const operations = async () => {
    const { active, resolved } = await operationalHistory(local, store.today())
    const recent = resolved.filter((item) => now - item.recoveredAt < 7 * 24 * 60 * minute)
    if (!active.length && !recent.length) return
    // Preserve links to historical evidence. Neither an unavailable Work index nor an old link
    // can hide a new repair or prevent Heartbeat from escalating.
    const historical = (item: (typeof active)[number]) => !item.repair && item.component !== 'heartbeat'
    const investigations = new Map(
      [...active, ...recent].some(historical)
        ? (await store.list().catch(() => [])).map((work) => [repairIncident(work), work] as const)
        : [],
    )
    for (const item of [...active, ...recent]) {
      const { id, component, code, attempts } = item
      const work = historical(item) ? investigations.get(id) : undefined
      const task = work?.activities.find((a) => a.id === draftActivity)
      const recoveredAt = 'recoveredAt' in item && typeof item.recoveredAt === 'number' ? item.recoveredAt : undefined
      const elapsed = now - (work ? item.firstAt : (item.readyAt ?? item.firstAt))
      // Give Heartbeat a chance to take the case. A failed or paused scheduler must
      // never be responsible for telling the owner that it could not start a repair.
      let state: Incident['state'] = 'checking'
      // A successful retry can make a proposed investigation unnecessary. It cannot settle a
      // question about changes already attempted, such as an interrupted write.
      if (
        task?.state === 'waiting' &&
        !(work && workRequest(work)?.withdrawal) &&
        task.actionVerification?.outcome !== 'accepted' &&
        (!work?.assignment?.awaitingGoAhead || recoveredAt === undefined) &&
        work?.state !== 'canceled'
      )
        state = 'decision'
      else if (recoveredAt !== undefined) state = 'verified'
      else if (item.repair) {
        const { phase, help } = item.repair
        if (
          help &&
          (['failed', 'interrupted', 'unverified'].includes(phase) ||
            (phase === 'guided' && now - item.repair.at >= 15 * minute))
        )
          state = 'blocked'
      } else if (
        work?.sky?.error ||
        work?.state === 'paused' ||
        work?.state === 'canceled' ||
        elapsed >= (work ? 60 : 15) * minute
      )
        state = 'blocked'
      add({
        id,
        component,
        attempts,
        code,
        state,
        repair: item.repair,
        signals: item.signals,
        ...(!work && state === 'blocked' && stalledRepair(item, now) && { stalled: true }),
        workId: work?.id,
        at: recoveredAt ?? item.firstAt,
      })
    }
  }
  const service = async () => {
    const { pending, last, verifiedAt } = await readRecovery(local)
    const incident = pending ?? last
    if (!incident) return
    add({
      component: 'watchdog',
      id: hash('service:' + incident.since),
      at: pending ? pending.since : verifiedAt!,
      reason: incident.reason,
      retiredLocal: incident.retiredLocal,
      attempts: incident.tries,
      state: pending ? (pending.blocked ? 'blocked' : 'checking') : 'verified',
    })
  }
  const update = async () => {
    const duty = await currentDuty(install)
    if (!duty) return
    if (!Array.isArray(duty.missions) || !['working', 'owner', 'waiting', 'verified'].includes(duty.phase))
      throw new Error('Unreadable update record.')
    const access = await grant(install)
    const answered = access && duty.reply?.access === access
    const since = (answered ? duty.reply?.at : undefined) ?? duty.finished ?? duty.retryAt ?? duty.started
    const state =
      duty.phase === 'verified'
        ? 'verified'
        : duty.phase === 'owner' && !answered
          ? access
            ? 'decision'
            : 'blocked'
          : now - since >= 60 * minute
            ? 'blocked'
            : 'checking'
    add({
      id: dutyId(duty),
      component: 'update',
      target: duty.target,
      at: since,
      state,
    })
  }
  // The updater may have failed before Heartbeat started an investigation, or while it was off.
  const updater = async () => {
    const problem = await updateProblem(install)
    if (!problem || remoteCheckFailed(problem)) return
    if (
      items.some(
        (item) =>
          item.component === 'update' &&
          item.target === problem.target &&
          (item.state !== 'verified' || item.at >= problem.at),
      )
    )
      return
    // The updater rewrites status on every retry. History keeps the start of a repeated failure.
    const [first] = await history(install)
    const original = first?.phase === problem.phase && first.target === problem.target ? first : problem
    if (now - original.at < 15 * minute) return
    add({
      id: hash('updater:' + (problem.target ?? original.id)),
      component: 'updater',
      state: 'blocked',
      at: original.at,
    })
  }
  // Read the updater after the duty, even if the duty record was unreadable, to avoid duplicate alerts.
  const reads = await Promise.allSettled([operations(), service(), update().finally(updater)])
  if (reads.some((r) => r.status === 'rejected'))
    items.push({ id: hash('guest records'), component: 'records', state: 'blocked', at: now })
  items.sort((a, b) => priority[a.state] - priority[b.state] || b.at - a.at)
  return maintenanceReport.parse({ protocol: 1, agent, items: items.slice(0, 32) })
}
