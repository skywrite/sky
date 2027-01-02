import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { hash, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { isCommit } from '#lib/upgrade/git.ts'
import { nowMs, type Installation } from '#lib/upgrade/state.ts'
import { history, type UpdateEvent } from '#lib/upgrade/status.ts'
import type { AgentIdentity } from '#shared/config/types.ts'
import type { HeartbeatResult } from '../autonomy.ts'
import type { TerminalHarness } from '../terminal/mod.ts'
import { checked, terminalResult } from '../terminal/outcome.ts'
import { boundaries, type Mission, type Supervisor, type Decision } from './loop.ts'

interface Duty {
  target: string
  original: string
  started: number
  phase: 'working' | 'waiting' | 'verified' | 'owner'
  missions: Mission[]
  summary: string
  reply?: { access: string; answer: string; at?: number }
  retryAt?: number
  finished?: number
}
interface Evidence {
  build: string
  event: UpdateEvent | null
}
export interface MaintenanceHost {
  install: Installation
  identity: AgentIdentity
  authorized: () => Promise<boolean>
  evidence: () => Promise<Evidence>
  eligible: (target: string, original: string, signal: AbortSignal) => Promise<boolean>
  decide: (options: Supervisor) => Promise<Decision>
  terminal: TerminalHarness
  retry: (target: string, access: string) => Promise<void>
  healthy: (target: string) => Promise<boolean>
}

const folder = (install: Installation) => join(install.state, 'agent-maintenance')
const permission = (install: Installation) => join(folder(install), 'permission.json')
const record = (install: Installation) => join(folder(install), 'latest.json')
const lock = (install: Installation) => join(folder(install), 'lock')
export const readDuty = (install: Installation) => readJson<Duty>(record(install))
/** The updater can finish independently while a question is open. A dismissed notice, an empty
 * status file or a new check alone cannot retire it. Keep the original record for inspection. */
export async function currentDuty(install: Installation) {
  const duty = await readDuty(install)
  if (
    duty?.phase === 'owner' &&
    (await history(install)).some(
      (event) => event.at >= duty.started && (event.phase === 'updated' || event.phase === 'current'),
    )
  )
    return
  return duty
}
export const dutyId = (duty: Duty) => hash('update:' + duty.target + ':' + duty.started)
export function questionRevision(duty: Duty, access: string | null) {
  if (!access || duty.phase !== 'owner' || duty.reply?.access === access) return
  return hash(JSON.stringify([dutyId(duty), duty.original, duty.finished, duty.summary, duty.missions, access]))
}
export const grant = (install: Installation) => readJson<string>(permission(install))
export async function setDuty(install: Installation, enabled: boolean) {
  await writeJson(permission(install), enabled ? randomUUID() : null)
}

/** An explicit reply reopens only this question. It grants no new authority and cannot lift a rollback hold. */
export async function replyToDuty(install: Installation, target: string, answer: string, revision?: string) {
  return withProcessLock(lock(install), async () => {
    const access = await grant(install)
    const saved = await currentDuty(install)
    if (!access || saved?.phase !== 'owner' || saved.target !== target || !isCommit(target))
      throw new Error('Enable maintenance and select the full commit of the update awaiting your decision.')
    if (revision && questionRevision(saved, access) !== revision)
      throw new Error('The maintenance question or its permission changed. Review the latest report before answering.')
    if (!answer.trim() || answer.length > 1200) throw new Error('Give a reply of 1 to 1200 characters.')
    await writeJson(record(install), { ...saved, reply: { access, answer: answer.trim(), at: nowMs() } })
  })
}

const eligibleEvent = (event: UpdateEvent | null) =>
  event?.phase === 'failed' &&
  event.gate === 'autonomous-ready' &&
  !event.failure &&
  !!event.target &&
  isCommit(event.target)
const acted = (message: string): HeartbeatResult => ({ outcome: 'acted', message })
const interrupted =
  'An interrupted maintenance task may have changed a guest tool. Inspect the installation and saved evidence before retrying.'

/** One investigation per failed target. A retry is a handoff, not evidence of completion.
 * Never keep the upgrade lock or a terminal session open while waiting for a new service. */
export async function maintain(host: MaintenanceHost): Promise<HeartbeatResult | undefined> {
  const { install } = host
  const access = await grant(install)
  if (!access || !(await host.authorized())) return
  const allowed = async () => (await grant(install)) === access && (await host.authorized())
  return withProcessLock(lock(install), async () => {
    if (!(await allowed())) return
    const saved = await readDuty(install)
    const save = async (duty: Duty) => {
      await writeJson(record(install), duty)
    }
    const finish = async (duty: Duty, phase: 'verified' | 'owner', summary: string) => {
      await save({ ...duty, phase, summary, finished: nowMs() })
      return acted(summary)
    }
    if (saved?.phase === 'working') return finish(saved, 'owner', interrupted)
    const { event, build } = await host.evidence()
    if (saved?.phase === 'waiting') {
      if (build === saved.target && (await host.healthy(saved.target)))
        return finish(saved, 'verified', `Verified Sky ${build.slice(0, 9)} after restart. ${saved.summary}`)
      if (
        event?.target === saved.target &&
        event.at > (saved.retryAt ?? saved.started) &&
        ['failed', 'blocked', 'restored'].includes(event.phase)
      )
        return finish(
          saved,
          'owner',
          'The update still needs attention after maintenance. Review About Sky and the saved repair evidence.',
        )
      if (nowMs() - (saved.retryAt ?? saved.started) > 60 * 60_000)
        return finish(
          saved,
          'owner',
          'The repaired update could not be verified within an hour. Review the guest’s update status.',
        )
      return
    }
    if (!eligibleEvent(event) || !event?.target || event.target === build) return
    const target = event.target
    const reply =
      saved?.phase === 'owner' && saved.target === target && saved.original === build && saved.reply?.access === access
        ? { question: saved.summary, answer: saved.reply.answer }
        : undefined
    if (saved?.target === target && !reply) return
    // A reply can continue from observed read-only work. Never carry a write or a partial result forward.
    const lastProbe = saved?.missions.at(-1)
    const probe =
      reply &&
      saved?.finished &&
      nowMs() - saved.finished < 15 * 60_000 &&
      saved.missions.every((m) => m.mode === 'inspect')
        ? terminalResult.safeParse(lastProbe?.result).data
        : undefined
    const diagnosis = checked(probe) ? probe : undefined
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12 * 60_000)])
    if (!(await host.eligible(target, build, signal).catch(() => false))) return
    const duty: Duty = {
      target,
      original: build,
      started: nowMs(),
      phase: 'working',
      summary: 'Investigating a failed update.',
      missions: diagnosis && lastProbe ? [lastProbe] : [],
    }
    const check = async () => {
      signal.throwIfAborted()
      if (!(await allowed())) throw new Error('Maintenance permission changed.')
    }
    await check()
    if (saved) await writeJson(join(folder(install), 'history', saved.started + '.json'), saved)
    await save(duty)
    const monitor = setInterval(() => void check().catch(() => controller.abort()), 3000)
    try {
      const decision = await host.decide({
        identity: host.identity,
        diagnosis,
        signal,
        inspect: async () => {
          await check()
          const { message, phase, at } = event
          return { installed: build, target, phase, at, message: message.slice(0, 1200), reply }
        },
        delegate: async (mission) => {
          await check()
          const previous = duty.missions.at(-1)
          if (
            duty.missions.length >= 3 ||
            (previous &&
              (!previous.result ||
                ['failed', 'blocked'].includes(previous.result.outcome) ||
                (previous.mode === 'repair' && !checked(previous.result))))
          )
            throw new Error('Previous mission needs review.')
          if (
            mission.mode === 'repair' &&
            (previous?.mode !== 'inspect' || !checked(previous.result) || !(await host.eligible(target, build, signal)))
          )
            throw new Error('No current diagnosis or authorization.')
          const scope =
            mission.mode === 'inspect'
              ? 'Read-only diagnosis. Make no changes.'
              : 'Recheck the prerequisites first and stop if conditions changed. Repair only the diagnosed user-level prerequisites for this update, using safe reversible changes. Verify the result.'
          mission.request.constraints = [scope, boundaries, mission.request.constraints].join(' ').slice(0, 4000)
          duty.missions.push(mission)
          await save(duty)
          await check()
          const result = await host.terminal(mission.request, signal, undefined, undefined, { soul: 'universal' })
          mission.result = result
          await save(duty)
          return result
        },
      })
      await check()
      const last = duty.missions.at(-1)
      if (decision.action === 'owner') return finish(duty, 'owner', decision.summary)
      if (last?.mode !== 'repair' || !checked(last.result) || !(await host.eligible(target, build, signal)))
        return finish(duty, 'owner', 'Maintenance could not verify a safe repair. Check the guest’s update status.')
      duty.phase = 'waiting'
      duty.summary = decision.summary
      duty.retryAt = nowMs()
      await save(duty)
      await check()
      await host.retry(target, access)
      return acted('Requested an update retry. Waiting for independent verification. ' + decision.summary)
    } catch (error) {
      const reason = signal.aborted
        ? 'Maintenance was interrupted or permission changed.'
        : error instanceof Error && error.name === 'TurnError'
          ? 'The reasoning model could not finish the turn. Check model access and usage limits.'
          : 'The update or its authorization could not be confirmed.'
      return finish(
        duty,
        'owner',
        duty.missions.some((m) => !m.result) ? interrupted : reason + ' Review the saved evidence before resuming.',
      )
    } finally {
      clearInterval(monitor)
    }
  })
}
