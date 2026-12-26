import { join } from 'node:path'
import { z } from 'zod'
import { modelFailure, ModelRejection } from '#lib/agents/inference/rejection.ts'
import { plans } from '#lib/agents/resources.ts'
import { closeJob } from '#lib/agents/terminal/jobs.ts'
import {
  delegateToTerminalAgent,
  terminalMission,
  type TerminalHarness,
  type TerminalMission,
  type TerminalProgress,
} from '#lib/agents/terminal/mod.ts'
import { incomplete, terminalResult } from '#lib/agents/terminal/outcome.ts'
import { atomicWrite, hash, readOptional } from '#lib/outbox/files.ts'
import type { WorkstreamStore } from './store.ts'
import { WorkstreamError, type WorkstreamRecord } from './types.ts'
const attempt = z.number().int().nonnegative()
const receipt = z.strictObject({
  key: z.string(),
  legacyReport: z.boolean().optional(),
  missions: z.array(
    z.strictObject({
      mission: terminalMission,
      attempt,
      revision: z.string().optional(),
      diagnostic: modelFailure.optional(),
      result: terminalResult.optional(),
    }),
  ),
  revision: z.object({ draft: z.string().max(24000), feedback: z.string().max(4000) }).optional(),
})
type Receipt = z.infer<typeof receipt>
const legacy = z.strictObject({ key: z.string(), attempt, report: z.string().trim().min(1).max(24000).optional() })
const retry = 'Select Retry to continue it. The terminal agent checks for partial changes first.'
const stopped = 'Terminal work stopped before reporting. ' + retry
const normalize = (text: string) =>
  text
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')

export type AssignmentTerminal = ReturnType<typeof assignmentTerminal>

/** The project run lock serializes this journal. New attempts renew the mission budget for autonomous work,
 * but only a new brief resets the record of what happened.
 * Write the pending mission before starting it. Generation retries recover its result, never its effects.
 * A mission without a result waits for the owner's Retry unless the last attempt was cut off and can resume. */
export function assignmentTerminal(
  store: Pick<WorkstreamStore, 'stateDir' | 'get' | 'getGrant'>,
  work: WorkstreamRecord,
  grantRevision: string,
  run: TerminalHarness = delegateToTerminalAgent,
  resume = false,
  missionLimit = plans.Standard.work.missions,
  autonomous = false,
  onProgress?: TerminalProgress,
) {
  const { requestHash, retries } = work.assignment!
  const revision = work.history.findLast((entry) => entry.kind === 'revise' && entry.actor === 'human')?.id
  const key = autonomous
    ? hash(JSON.stringify([work.id, requestHash]))
    : hash(JSON.stringify([work.id, requestHash, revision]))
  const legacyKey = autonomous ? hash(JSON.stringify([work.id, requestHash, undefined])) : undefined
  const file = join(store.stateDir, work.id + '.terminal.json')
  const data: Receipt = { key, missions: [] }
  let start = 0
  let loaded = false
  let busy = false
  const save = () => atomicWrite(file, JSON.stringify(data), { sync: true })

  async function check() {
    const [latest, grant] = await Promise.all([store.get(work.id), store.getGrant(work.id)])
    if (
      latest?.state !== 'active' ||
      latest.revision !== work.revision ||
      grant.revision !== grantRevision ||
      grant.mode === 'off'
    )
      throw new WorkstreamError('Terminal work stopped because the assignment or its permissions changed.')
  }

  async function recover() {
    if (!loaded) {
      const raw = await readOptional(file)
      if (raw !== undefined) {
        const saved: unknown = JSON.parse(raw)
        const old = legacy.safeParse(saved)
        if (old.success) {
          if (old.data.key === key) {
            data.legacyReport = !!old.data.report
            data.missions.push({
              mission: { objective: work.intent },
              attempt: old.data.attempt,
              result: old.data.report ? incomplete(old.data.report) : undefined,
            })
          }
        } else {
          const parsed = receipt.parse(saved)
          if (parsed.key === key || (legacyKey && parsed.key === legacyKey)) Object.assign(data, parsed, { key })
        }
      }
      if (autonomous) {
        const last = data.missions.at(-1)
        start = last && !last.result ? data.missions.length - 1 : data.missions.length
      }
      loaded = true
    }
    const last = data.missions.at(-1)
    if (!resume && last && !last.result && last.attempt >= retries) throw new WorkstreamError(stopped)
    return data
  }

  const remaining = () => Math.max(0, missionLimit - (data.missions.length - start))
  function pauseReason() {
    if (data.legacyReport)
      return 'The previous terminal version recorded no objective. Review its results with the owner before new work.'
    const latest = data.missions.at(-1)?.result
    if (!latest) return
    // Repeated objectives reuse their result, including denials. A different objective still has its own checks.
    if (autonomous) return remaining() ? undefined : 'This attempt used its terminal budget. Save progress to continue.'
    if (latest.outcome === 'blocked') return 'Respect the restriction reported by the terminal agent.'
    const prior = data.missions.at(-2)?.result
    if (prior && latest.outcome !== 'completed' && JSON.stringify(prior) === JSON.stringify(latest))
      return 'The last two missions returned identical incomplete evidence. Pause for new information.'
    if (data.missions.length >= missionLimit) return 'The terminal mission budget is exhausted.'
  }

  return {
    missionLimit,
    autonomous,
    remaining,
    recover,
    coverage() {
      return data.missions.map(({ mission, result }, i) => ({
        id: 'terminal-' + (i + 1),
        objective: mission.objective.slice(0, 240),
        outcome: result?.outcome ?? 'interrupted',
        observed: result?.report.slice(0, 200),
        outstanding: result?.outstanding.join(' ').slice(0, 300),
      }))
    },
    history() {
      if (!autonomous) return data
      return {
        ...data,
        coverage: this.coverage().slice(0, -8),
        missions: data.missions.slice(-8),
        earlierMissions: Math.max(0, data.missions.length - 8),
      }
    },
    pauseReason,
    async remember(draft: string, feedback: string) {
      await recover()
      await check()
      data.revision = { draft, feedback: feedback.slice(0, 4000) }
      await save()
    },
    evidence(all = false) {
      // Keep the supervisor context and required citations bounded. Older reports remain addressable by stable ID.
      const offset = autonomous && !all ? Math.max(0, data.missions.length - 8) : 0
      return data.missions.slice(offset).flatMap(({ result }, index) => {
        const i = offset + index
        if (!result) return []
        const content = [
          result.report,
          ...result.evidence,
          ...result.checks,
          ...result.changes,
          ...(result.rollback ? [result.rollback] : []),
          ...result.outstanding,
        ].join('\n')
        return [
          {
            id: 'terminal-' + (i + 1),
            objective: data.missions[i].mission.objective,
            outcome: result.outcome,
            content,
            version: hash(JSON.stringify(result)),
          },
        ]
      })
    },
    async delegate(mission: TerminalMission, signal: AbortSignal) {
      if (busy) throw new WorkstreamError('One mission is already running.')
      busy = true
      const revoked = new AbortController()
      const active = AbortSignal.any([signal, revoked.signal])
      let watch: ReturnType<typeof setInterval> | undefined
      try {
        await check()
        const { missions } = await recover()
        active.throwIfAborted()
        const last = missions.at(-1)
        const existing = missions.find(
          (m) =>
            normalize(m.mission.objective) === normalize(mission.objective) && (!autonomous || m.revision === revision),
        )
        if (existing?.result) return existing.result
        const reason = pauseReason()
        if (reason) throw new WorkstreamError(reason)
        if (autonomous && last && !last.result && normalize(last.mission.objective) !== normalize(mission.objective))
          throw new WorkstreamError('Resume the unfinished terminal mission before starting a different one.')
        if (last && !last.result) missions.pop() // cut off, or retried by the owner
        const job = key + '-' + missions.length // the same place in the journal, so this continues its work
        const entry: Receipt['missions'][number] = {
          mission: terminalMission.parse(mission),
          attempt: retries,
          ...(autonomous && revision !== undefined ? { revision } : {}),
        }
        missions.push(entry)
        await save()
        active.throwIfAborted()
        watch = setInterval(() => void check().catch((error) => revoked.abort(error)), 1000)
        const missionLabel = `Mission ${missions.length - start}/${missionLimit}`
        const reportProgress: TerminalProgress | undefined = onProgress
          ? (text, observation) => {
              const clean = text.replace(/\s+/g, ' ').trim()
              if (!clean) return
              try {
                onProgress(`${missionLabel} · ${clean}`.slice(0, 200), observation)
              } catch {
                // Progress callbacks must never interrupt terminal execution.
              }
            }
          : undefined
        const result = terminalResult.parse(
          await run(entry.mission, active, reportProgress, job).catch(async (error) => {
            if (error instanceof ModelRejection && !active.aborted) {
              entry.diagnostic = error.problem
              await save()
            }
            throw error
          }),
        )
        active.throwIfAborted()
        await check()
        entry.result = result
        await save()
        await closeJob(job).catch(() => {}) // openJob clears what is left
        return result
      } catch (error) {
        if (revoked.signal.aborted) throw revoked.signal.reason
        if (error instanceof WorkstreamError || error instanceof ModelRejection) throw error
        const reason = signal.aborted
          ? 'Time expired.'
          : error instanceof Error
            ? error.message
            : 'The terminal agent could not finish.'
        const unanswered = (error as { isRetryable?: boolean } | undefined)?.isRetryable === true
        throw new WorkstreamError('Terminal work stopped. ' + reason + ' ' + retry, undefined, unanswered)
      } finally {
        clearInterval(watch)
        busy = false
      }
    },
  }
}
