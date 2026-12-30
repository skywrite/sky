import { basename, join } from 'node:path'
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
import { checked, incomplete, terminalResult } from '#lib/agents/terminal/outcome.ts'
import { atomicWrite, hash, readOptional } from '#lib/jobs/files.ts'
import { WorkstreamError, type WorkstreamRecord } from '#lib/workstreams/types.ts'
import type { AssignmentWorkspace } from './assignmentWorkspace.ts'
import { appBuild, readPreview, type AppBuild } from './serverBuild.ts'
import type { AssignmentStore } from './store.ts'
const attempt = z.number().int().nonnegative()
const receipt = z.strictObject({
  key: z.string(),
  missions: z.array(
    z.strictObject({
      mission: terminalMission,
      app: appBuild.optional(),
      workspace: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      originalJob: z
        .string()
        .regex(/^[a-f0-9]{64}-[0-9]+$/)
        .optional(),
      duplicateBuild: z.literal(true).optional(),
      verificationOf: z.enum(['diagnosis', 'repair']).optional(),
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
const persisted = z.union([receipt.extend({ legacyReport: z.boolean().optional() }), legacy])

// Preserve the original job key when converting an interrupted or revision-scoped
// journal. A pre-structured report is evidence to check, never permission to replay it.
function storedReceipt(saved: unknown, work: WorkstreamRecord, key: string): Receipt | undefined {
  const parsed = persisted.parse(saved)
  let revision: string | undefined
  if (parsed.key !== key) {
    const matches = (id?: string) => parsed.key === hash(JSON.stringify([work.id, work.assignment!.requestHash, id]))
    revision = work.history.findLast((h) => h.kind === 'revise' && h.actor === 'human' && matches(h.id))?.id
    if (!revision && !matches()) return
  }
  if (!('missions' in parsed))
    return {
      key: parsed.key,
      missions: [
        {
          mission: { objective: work.intent },
          attempt: parsed.attempt,
          revision,
          result: parsed.report ? incomplete(parsed.report) : undefined,
        },
      ],
    }
  const { missions, revision: feedback } = parsed
  if (revision && !missions.some((m) => m.revision)) for (const mission of missions) mission.revision = revision
  return { key: parsed.key, missions, ...(feedback && { revision: feedback }) }
}

export const unfinishedMission = 'Resume the unfinished terminal mission before starting a different one.'
const retry = 'Select Retry to continue it. The terminal agent checks for partial changes first.'
const stopped = 'Terminal work stopped before reporting. ' + retry
// Pre-fallback releases wrapped these specific transport errors in a manual retry instruction.
// This only identifies candidates for an ordinary retry. The harness still needs a live,
// typed availability failure before it can switch to Pi.
export function legacyCodexInterruption(error: string | undefined) {
  const prefix = 'Terminal work stopped. '
  if (!error?.startsWith(prefix) || !error.endsWith(' ' + retry)) return false
  const reason = error.slice(prefix.length, -retry.length - 1)
  return (
    reason === 'Codex usage limit reached. Check your plan and retry when capacity returns.' ||
    reason === 'Reconnect Codex in the agent’s AI & Shared Models settings on the Mac, then retry this mission.' ||
    reason ===
      'Codex is disconnected. Enable Codex in the agent’s AI & Shared Models settings on the Mac and start its Sky service.' ||
    /^Codex refused the request \(HTTP (?:408|5\d\d)\)\. Check your plan and the Agent coding with Codex preset\.$/.test(
      reason,
    )
  )
}

const normalize = (text: string) =>
  text
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')

export type AssignmentTerminal = ReturnType<typeof assignmentTerminal>
export type AppAttempt = { app: AppBuild; workspace: AssignmentWorkspace }

/** The assignment lock serializes this journal. New attempts renew the mission budget,
 * but only a new brief resets the record of what happened.
 * Write the pending mission before starting it. Generation retries recover its result, never its effects.
 * An unfinished mission resumes after a cutoff, an owner retry or a checked recovery. */
export function assignmentTerminal(
  store: Pick<AssignmentStore, 'stateDir' | 'get' | 'getGrant'>,
  work: WorkstreamRecord,
  grantRevision: string,
  run: TerminalHarness = delegateToTerminalAgent,
  resume = false,
  missionLimit = plans.Standard.work.missions,
  onProgress?: TerminalProgress,
) {
  const { requestHash, retries } = work.assignment!
  const revision = work.history.findLast((entry) => entry.kind === 'revise' && entry.actor === 'human')?.id
  const key = hash(JSON.stringify([work.id, requestHash]))
  const file = join(store.stateDir, work.id + '.terminal.json')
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
  return missionJournal({
    key,
    file,
    run,
    check,
    missionLimit,
    onProgress,
    resume,
    revision,
    retries,
    load: (saved) => storedReceipt(saved, work, key),
  })
}

function coverage(missions: Receipt['missions']) {
  return missions.map(({ mission, result }, i) => ({
    id: 'terminal-' + (i + 1),
    objective: mission.objective.slice(0, 240),
    outcome: result?.outcome ?? 'interrupted',
    observed: result?.report.slice(0, 200),
    outstanding: result?.outstanding.join(' ').slice(0, 300),
  }))
}

const agentFile = (local: string) => join(local, 'agent.terminal.json')
const agentReceipt = receipt.extend({ key: z.literal(hash('agent')) })

export async function recentAgentMissions(local: string) {
  const raw = await readOptional(agentFile(local))
  if (raw === undefined) return []
  return coverage(agentReceipt.parse(JSON.parse(raw)).missions).slice(-6)
}

// Import once under the turn lock. The old job ID is also the harness directory, so
// resuming must not use the new position in the agent journal. Keep earlier direct jobs first.
export async function adoptMissions(local: string, duty: string, dir: string, work: WorkstreamRecord, space: string) {
  const raw = await readOptional(join(dir, work.id + '.terminal.json'))
  if (raw === undefined) return
  const saved = storedReceipt(JSON.parse(raw), work, space)
  if (!saved) return
  const file = agentFile(local)
  const prior = await readOptional(file)
  const data = agentReceipt.parse(prior === undefined ? { key: hash('agent'), missions: [] } : JSON.parse(prior))
  const imported = new Set(data.missions.map((m) => m.originalJob))
  const revision = work.history.findLast((e) => e.kind === 'revise' && e.actor === 'human')?.id
  for (const [index, mission] of saved.missions.entries()) {
    const originalJob = saved.key + '-' + index
    if (imported.has(originalJob)) continue
    // Reports from superseded instructions stay available as history only.
    const current = mission.revision === revision
    data.missions.push({
      ...mission,
      originalJob,
      workspace: space,
      revision: current ? duty : undefined,
      result: current ? mission.result : (mission.result ?? incomplete('The owner changed the instructions.')),
    })
  }
  await atomicWrite(file, JSON.stringify(agentReceipt.parse(data)), { sync: true })
}

/** A guest's own terminal work survives new turns and reboots without a Work record. */
export function agentTerminal(
  local: string,
  duty: string,
  check: () => Promise<void>,
  missionLimit: number,
  run: TerminalHarness = delegateToTerminalAgent,
  available?: (space: string) => boolean,
) {
  const key = hash('agent')
  return missionJournal({
    key,
    file: agentFile(local),
    available,
    revision: duty,
    retryHint: 'Check partial effects before resuming the interrupted job.',
    run,
    check,
    missionLimit,
    resume: true,
    retries: 0,
    load: (saved) => {
      const journal = agentReceipt.parse(saved)
      for (const entry of journal.missions)
        if (!entry.result && entry.revision !== duty)
          entry.result = incomplete('The brief changed during this mission. Inspect partial effects before proceeding.')
      return journal
    },
  })
}

function missionJournal({
  key,
  file,
  run,
  check,
  missionLimit,
  onProgress,
  resume,
  revision,
  retries,
  load,
  retryHint = retry,
  available,
}: {
  key: string
  file: string
  run: TerminalHarness
  check: () => Promise<void>
  missionLimit: number
  onProgress?: TerminalProgress
  resume: boolean
  revision?: string
  retries: number
  load: (saved: unknown) => Receipt | undefined
  retryHint?: string
  available?: (space: string) => boolean
}) {
  const allowed = (entry: Receipt['missions'][number]) => !entry.workspace || !available || available(entry.workspace)
  const data: Receipt = { key, missions: [] }
  let used = 0
  let loaded = false
  let busy = false
  const save = () => atomicWrite(file, JSON.stringify(data), { sync: true })

  async function recover() {
    if (!loaded) {
      const raw = await readOptional(file)
      if (raw !== undefined) {
        const journal = load(JSON.parse(raw))
        if (journal) Object.assign(data, journal)
      }
      const last = data.missions.at(-1)
      if (last?.app && !last.result && last.revision !== revision)
        last.result = incomplete(
          'The brief changed during this app build. Check the current request before continuing.',
        )
      used = 0
      loaded = true
    }
    const last = data.missions.at(-1)
    if (!resume && last && !last.result && last.attempt >= retries) throw new WorkstreamError(stopped)
    return data
  }

  const remaining = () => Math.max(0, missionLimit - used)
  function pauseReason() {
    // Repeated objectives reuse their result, including denials. A different objective still has its own checks.
    return remaining() ? undefined : 'This attempt used its terminal budget. Save progress to continue.'
  }

  return {
    missionLimit,
    remaining,
    recover,
    coverage() {
      return coverage(data.missions).filter((_, index) => allowed(data.missions[index]))
    },
    history() {
      return {
        ...data,
        coverage: this.coverage().slice(0, -8),
        missions: data.missions.slice(-8),
        earlierMissions: Math.max(0, data.missions.length - 8),
      }
    },
    pauseReason,
    pending(id?: string) {
      return data.missions.findLast(
        (entry, index) => !entry.result && allowed(entry) && (!id || id === 'terminal-' + (index + 1)),
      )?.mission
    },
    async useMission(mission: TerminalMission, use: (space: string) => Promise<void>) {
      const space = data.missions.find((entry) => entry.mission === mission)?.workspace
      if (space) await use(space)
    },
    // A publication can outlive the eight missions shown in the model's context.
    currentMissions() {
      return data.missions.filter((entry) => entry.revision === revision && allowed(entry))
    },
    async supersedeBuild(mission: TerminalMission, reason: string, recoveredVersion?: string) {
      const index = data.missions.findIndex((entry) => entry.mission === mission)
      const last = data.missions[index]
      if (!last || last.result || busy) return
      await check()
      if (recoveredVersion) {
        // The original job supplies the review evidence. Record the reconciliation so Work
        // doesn't demand another mission to resolve an already satisfied request.
        last.duplicateBuild = true
        last.result = {
          outcome: 'completed',
          report: reason,
          checks: ['Matched the request, current inputs and preview files to the original checked build.'],
          evidence: ['Recovered preview ' + recoveredVersion],
          changes: [],
          outstanding: [],
        }
      } else last.result = incomplete(reason)
      await save()
      await closeJob(last.originalJob ?? data.key + '-' + index).catch(() => {})
    },
    blockedByPending(mission: TerminalMission) {
      const last = data.missions.at(-1)
      return !!last && !last.result && normalize(last.mission.objective) !== normalize(mission.objective)
    },
    async remember(draft: string, feedback: string) {
      await recover()
      await check()
      data.revision = { draft, feedback: feedback.slice(0, 4000) }
      await save()
    },
    evidence(all = false) {
      // Keep the supervisor context and required citations bounded. Older reports remain addressable by stable ID.
      const offset = !all ? Math.max(0, data.missions.length - 8) : 0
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
    async delegate(mission: TerminalMission, signal: AbortSignal, purpose?: 'diagnosis' | 'repair' | AppAttempt) {
      if (busy) throw new WorkstreamError('One mission is already running.')
      busy = true
      const revoked = new AbortController()
      const active = AbortSignal.any([signal, revoked.signal])
      let watch: ReturnType<typeof setInterval> | undefined
      try {
        await check()
        const { missions } = await recover()
        active.throwIfAborted()
        const build = typeof purpose === 'object' ? purpose : undefined
        const resumeIndex = missions.findIndex((entry) => !entry.result && entry.mission === mission)
        if (resumeIndex >= 0 && !allowed(missions[resumeIndex])) throw new WorkstreamError('This job is paused.')
        // Imported sessions can coexist. A distinct objective gets a new slot and cannot overwrite a pending job.
        const pending = missions.findLast(
          (entry) =>
            !entry.result &&
            allowed(entry) &&
            (!available || normalize(entry.mission.objective) === normalize(mission.objective)),
        )
        const last = resumeIndex >= 0 ? missions[resumeIndex] : pending
        const space = build
          ? basename(build.workspace.directory)
          : last?.mission === mission
            ? last.workspace
            : undefined
        const existing = missions.find(
          (m) =>
            normalize(m.mission.objective) === normalize(mission.objective) &&
            m.revision === revision &&
            (!m.workspace || m.workspace === space),
        )
        if (existing?.result && resumeIndex < 0) return existing.result
        const reason = pauseReason()
        if (reason) throw new WorkstreamError(reason)
        if (last?.originalJob && last.mission !== mission)
          throw new WorkstreamError(
            'Use resume_terminal_mission with the original job ID to check its partial effects.',
          )
        if (last && normalize(last.mission.objective) !== normalize(mission.objective))
          throw new WorkstreamError(unfinishedMission)
        if (last?.app && (!build || build.app.key !== last.app.key || last.revision !== revision))
          throw new WorkstreamError('Check the original app request and use resume_terminal_mission.')
        const index = last ? missions.indexOf(last) : missions.length
        const job = last?.originalJob ?? data.key + '-' + index
        const entry: Receipt['missions'][number] = {
          mission: terminalMission.parse(mission),
          workspace: space,
          originalJob: last?.originalJob,
          verificationOf: typeof purpose === 'string' ? purpose : undefined,
          app: build?.app,
          attempt: retries,
          revision,
        }
        missions[index] = entry
        used++
        await save()
        active.throwIfAborted()
        watch = setInterval(() => void check().catch((error) => revoked.abort(error)), 1000)
        const missionLabel = `Mission ${used}/${missionLimit}`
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
        // Pin the exact preview in the same durable receipt as the harness result. A later
        // preview, even with a matching new stamp, cannot replace the code that passed here.
        if (build && checked(result)) {
          const preview = await readPreview(build.workspace, build.app).catch(() => undefined)
          if (preview) entry.app = { ...build.app, version: preview.version }
        }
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
        throw new WorkstreamError('Terminal work stopped. ' + reason + ' ' + retryHint, undefined, unanswered)
      } finally {
        clearInterval(watch)
        busy = false
      }
    },
  }
}
