import * as path from 'node:path'
import { z } from 'zod'
import { appLocal } from '#lib/agents/appRegistry.ts'
import { pendingAppWakes, type AppWake } from '#lib/agents/appWake.ts'
import { waitingForRetry } from '#lib/agents/maintenance/repair.ts'
import { atomicWrite, hash, readOptional, withLock } from '#lib/outbox/files.ts'
import { OutboxError } from '#lib/outbox/types.ts'
import { Id, type WorkstreamRecord } from '#lib/workstreams/types.ts'
import type { DecisionModel } from '#shared/ai/decisions.ts'
import type { AgentIdentity } from '#shared/config/types.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import {
  assignmentEvidence,
  assignmentHold,
  continueLimit,
  cutOff,
  draftActivity,
  effortLimit,
  isAssignment,
  isHealthInvestigation,
  latestFirst,
  pendingFeedback,
  prerequisitesMet,
  repairBaseline,
  repairIncident,
  workAppWakes,
} from './assignment.ts'
import { plannedTodos, resumeHold } from './assignmentProgress.ts'
import type { AssignmentWorkReport } from './runner.ts'
import type { AssignmentStore } from './store.ts'
import type { AssignmentRun } from './types.ts'
import { contextVersions, workloadContext } from './workloadContext.ts'
import { carryAssignment, projectFocus, type Focus } from './workloadDay.ts'
import { priorityReason, rateAssignments, rating, type Candidate, type Rating } from './workloadPriority.ts'

export type AgentWorkload = AgentIdentity & {
  timeDir: string
  preset: string
  model: () => DecisionModel
  enabled: () => Promise<boolean>
}
export type Selection = {
  revision: string
  grant: string
  evidence: string
  reason: string
  revise: boolean
}
type Options = {
  agent: AgentWorkload
  current: () => AgentWorkload | undefined
  upgraded?: ReadonlySet<string>
  appsOnly?: boolean
  store: AssignmentStore
  now: string
  limit?: number
  maxDurationMs?: number
  clock?: () => number
  result: AssignmentWorkReport
  run: (id: string, selection: Selection) => Promise<AssignmentRun>
  attention: (id: string, reason: string) => Promise<void>
}
const checkpoint = z.object({
  context: z.record(z.string(), z.string()),
  order: z.array(Id),
  turns: z.record(Id, z.number().int().nonnegative()).optional(),
  entries: z.record(
    Id,
    z.object({
      reason: z.string(),
      input: z.string().optional(),
      failed: z.string().optional(),
      key: z.string().optional(),
      score: rating.optional(),
      fallback: z.boolean().optional(),
    }),
  ),
})
type State = z.infer<typeof checkpoint>
type Entry = State['entries'][string]
type Ready = {
  work: WorkstreamRecord
  candidate: Candidate
  input: string
  grant: string
  evidence: string
  feedback: boolean
  appWake: boolean
  score?: Rating
  reason: string
}
const digest = (value: unknown) => hash(JSON.stringify(value))

async function inspect(
  options: Options,
  work: WorkstreamRecord,
  records: WorkstreamRecord[],
  today: string,
  wakes: AppWake[],
  previous?: Entry,
): Promise<string | Ready> {
  if (!isAssignment(work)) return 'Missing assignment.'
  const { store, now } = options
  const task = work.activities.find((a) => a.id === draftActivity)
  const grant = await store.getGrant(work.id)
  const appWakes = workAppWakes(wakes, work)
  const hold = assignmentHold(work, task, grant) ?? (appWakes.length ? undefined : resumeHold(work, now))
  if (hold || !task) return hold || 'Missing draft activity.'
  if (task.kind !== 'action' || task.subworkstreamId || !prerequisitesMet(task, records))
    return 'Waiting for a prerequisite.'
  const start = [work.start, task.start]
    .filter((v): v is string => Boolean(v))
    .sort()
    .at(-1)
  if (start && start > today) return 'Starts ' + start
  const shared = await assignmentEvidence(store, work, task)
  if (task.state === 'waiting' && !shared.changed.length && !appWakes.length)
    return 'Waiting for input · ' + task.waitingFor
  const runs = await store.runs(work)
  const incident = repairIncident(work)
  if (incident && store.operationStatus) {
    const previous = latestFirst(runs)[0]
    const baseline = repairBaseline(work, previous)
    if (baseline !== undefined && waitingForRetry(await store.operationStatus(incident), baseline))
      return previous.summary
  }
  const limit = effortLimit(grant, runs, today, store) ?? continueLimit(work, runs)
  if (limit) {
    if (work.sky.error !== limit) await options.attention(work.id, limit)
    return limit
  }
  const candidate: Candidate = {
    title: work.title,
    objective: work.intent.slice(0, 1200),
    due: [task.due, work.due].filter((v): v is string => Boolean(v)).sort()[0],
    feedback: task.notes.slice(-600),
    waitingFor: task.waitingFor.slice(0, 500),
    changedSources: shared.changed.map((doc) => doc.title.slice(0, 120) + ' — ' + doc.content.slice(0, 240)),
    revisionNeeded: task.state === 'ready' && task.actionVerification?.outcome === 'needs_review',
  }
  const evidence = digest(shared.versions)
  // A new day, focus updates and a change to another project are not a retry request.
  const fingerprint = (revision: string) =>
    digest([
      work.id,
      candidate,
      work.intent,
      work.assignment,
      plannedTodos(work),
      task.notes,
      task.artifactIds,
      task.requires,
      revision,
      evidence,
      ...appWakes.map(({ slug, token }) => [slug, token]),
    ])
  const input = fingerprint(grant.revision)
  // Replacing a generated grant is not new evidence for a failed action.
  if (
    previous?.failed === input ||
    (previous?.failed && grant.migratedFrom && previous.failed === fingerprint(grant.migratedFrom))
  )
    return work.sky.error || 'Waiting for a retry or changed evidence.'
  return {
    work,
    candidate,
    input,
    grant: grant.revision,
    evidence,
    feedback: pendingFeedback(work, runs),
    appWake: !!appWakes.length,
    reason: '',
  }
}

async function prioritize(
  options: Options,
  today: string,
  records: WorkstreamRecord[],
  ready: Ready[],
  state: State,
  previous: State,
) {
  const { agent, store } = options
  // Never wait on background scoring before responding to the owner.
  const directed = ready.some((item) => item.feedback || item.appWake)
  const context = await workloadContext(store, agent.timeDir, today, agent.role, records)
  state.context = contextVersions(context)
  const changes = Object.keys(state.context).filter((k) => state.context[k] !== previous.context[k])
  const { projects: _, ...background } = state.context
  // Absolute scores for untouched work survive another assignment moving to review. Becoming
  // actionable, a deadline advancing or new facts about the role or goals invalidate them.
  const missing: Ready[] = []
  for (const item of ready) {
    const id = item.work.id
    const prior = previous.entries[id]
    const key = digest([agent.preset, background, item.input, item.candidate.due ? today : null])
    const entry: Entry = { input: item.input, key, reason: '' }
    state.entries[id] = entry
    if (prior?.key === key && (prior.score || prior.fallback)) {
      entry.score = prior.score
      entry.fallback = prior.fallback
    } else if (!directed && ready.length > 1) missing.push(item)
  }
  for (let start = 0; start < missing.length; start += 8) {
    const batch = missing.slice(start, start + 8)
    try {
      const scores = await rateAssignments(
        agent.model(),
        context,
        today,
        changes,
        batch.map((item) => item.candidate),
      )
      for (const [i, item] of batch.entries()) state.entries[item.work.id].score = scores[i]
    } catch {
      // A missing key or an invalid answer must not strand an explicit assignment or cause a retry storm.
      for (const item of missing.slice(start)) state.entries[item.work.id].fallback = true
      break
    }
  }
  for (const item of ready) {
    const entry = state.entries[item.work.id]
    item.score = entry.score
    item.reason = entry.reason = item.feedback
      ? 'New feedback from the owner.'
      : item.appWake
        ? 'An app has new work to check.'
        : priorityReason(item.candidate, entry.score, Boolean(entry.fallback))
  }
  const tomorrow = new PlainDate(today).addDays(1).ymd
  const urgent = (item: Ready) => (item.candidate.due && item.candidate.due <= tomorrow ? item.candidate.due : '9999')
  ready.sort(
    (a, b) =>
      Number(b.feedback) - Number(a.feedback) ||
      Number(b.appWake) - Number(a.appWake) ||
      urgent(a).localeCompare(urgent(b)) ||
      (b.score?.value ?? 0) - (a.score?.value ?? 0) ||
      (a.candidate.due ?? '9999').localeCompare(b.candidate.due ?? '9999') ||
      a.work.created.localeCompare(b.work.created) ||
      a.work.id.localeCompare(b.work.id),
  )
}

function problem(options: Options, id: string, error: unknown) {
  options.result.failed++
  options.result.errors.push({ id, message: error instanceof Error ? error.message : String(error) })
}

async function drain(options: Options) {
  const { agent, store, now, result } = options
  const file = path.join(store.stateDir, 'agent-workload.json')
  let saved = await readOptional(file)
  let previous: State = saved ? checkpoint.parse(JSON.parse(saved)) : { context: {}, order: [], entries: {} }
  const attempted = new Set<string>()
  const turns = new Map<string, number>(Object.entries(previous.turns ?? {}))
  const seen = new Set<string>()
  const finished = new Set<string>()
  const nowMs = options.clock ?? (() => performance.now())
  const startedAt = nowMs()
  const active = async () => {
    const current = options.current()
    return (
      current &&
      current.name === agent.name &&
      current.role === agent.role &&
      current.preset === agent.preset &&
      (await current.enabled())
    )
  }
  while (await active()) {
    const wakes = await pendingAppWakes(appLocal(store))
    if (options.appsOnly && !wakes.some((wake) => wake.workId)) break
    const today = store.today()
    const records = (await store.report()).items
    const assignments = records
      .filter(
        (w) =>
          isAssignment(w) &&
          (!options.upgraded || options.upgraded.has(w.id)) &&
          w.state === 'active' &&
          w.activities.some(
            (a) => a.id === draftActivity && a.executor === 'sky' && !['done', 'canceled'].includes(a.state),
          ),
      )
      .sort((a, b) => a.id.localeCompare(b.id))
    if (!assignments.length && !saved) break
    const ready: Ready[] = []
    const waiting: Focus[] = []
    const state: State = { context: previous.context, entries: {}, order: [] }
    for (let work of assignments) {
      const id = work.id
      seen.add(id)
      try {
        if (!isHealthInvestigation(work)) work = await carryAssignment(store, agent.timeDir, today, now, work)
        const item = await inspect(options, work, records, today, wakes, previous.entries[id])
        if (typeof item === 'string') {
          state.entries[id] = { reason: item, failed: previous.entries[id]?.failed }
          waiting.push({ work, reason: item })
        } else ready.push(item)
      } catch (error) {
        if (!finished.has(id)) problem(options, id, error)
        finished.add(id)
      }
    }
    if (options.appsOnly && !ready.some((item) => item.appWake)) break
    if (ready.length) await prioritize(options, today, records, ready, state, previous)
    const plan = [
      ...ready,
      ...waiting.sort(
        (a, b) =>
          (a.work.due ?? '9999').localeCompare(b.work.due ?? '9999') || b.work.updated.localeCompare(a.work.updated),
      ),
    ]
    state.order = plan.map((p) => p.work.id)
    if (!(await active()) || store.today() !== today) break
    // A broken day page cannot be a prerequisite for running its own repair.
    if (!ready.some(({ work }) => isHealthInvestigation(work))) {
      const focus = plan.filter(({ work }) => !isHealthInvestigation(work))
      if (focus.length || !plan.length) await projectFocus(store, agent.timeDir, today, focus)
    }
    const readyIds = new Set(ready.map((item) => item.work.id))
    const activeIds = new Set(assignments.map((work) => work.id))
    const persistTurns = () => {
      const minTurns = ready.length ? Math.min(...ready.map((item) => turns.get(item.work.id) ?? 0)) : 0
      if (minTurns > 0) {
        for (const id of readyIds) turns.set(id, (turns.get(id) ?? 0) - minTurns)
      }
      const persisted: Record<string, number> = {}
      for (const [id, count] of turns) {
        if (activeIds.has(id) && count > 0) persisted[id] = count
      }
      if (Object.keys(persisted).length) state.turns = persisted
      else delete state.turns
    }
    persistTurns()
    const save = async () => {
      const next = JSON.stringify(state)
      if (saved !== next) await atomicWrite(file, next)
      saved = next
      previous = state
    }
    await save()
    // Ready checkpoints can continue immediately. Give each other ready assignment a turn first,
    // persisting turn counts across bounded passes so round-robin fairness holds across scans.
    const next = ready
      .filter((item) => (!options.appsOnly || item.appWake) && !attempted.has(item.input))
      .sort(
        (a, b) =>
          Number(b.feedback) - Number(a.feedback) ||
          Number(b.appWake) - Number(a.appWake) ||
          (turns.get(a.work.id) ?? 0) - (turns.get(b.work.id) ?? 0),
      )[0]
    const timedOut =
      options.maxDurationMs !== undefined && attempted.size > 0 && nowMs() - startedAt >= options.maxDurationMs
    if (!next || timedOut || (options.limit !== undefined && attempted.size >= options.limit)) break
    const { work, input, grant, evidence, candidate, reason } = next
    attempted.add(input)
    try {
      const run = await options.run(work.id, {
        revision: work.revision,
        grant,
        evidence,
        reason,
        revise: candidate.revisionNeeded,
      })
      if (run.status === 'nothing') continue
      turns.set(work.id, (turns.get(work.id) ?? 0) + 1)
      persistTurns()
      finished.add(work.id)
      // The next scan continues an attempt that was cut off, after the other assignments had their turn.
      if (run.status === 'completed' || cutOff(run)) {
        result.reviewed++
        await save()
      } else {
        problem(options, work.id, run.error ?? run.summary)
        state.entries[work.id].failed = input
        await save()
      }
    } catch (error) {
      turns.set(work.id, (turns.get(work.id) ?? 0) + 1)
      persistTurns()
      finished.add(work.id)
      problem(options, work.id, error)
      state.entries[work.id].failed = input
      await save()
    }
  }
  result.considered += seen.size
  result.skipped += seen.size - finished.size
}

/** Scheduled and chat-triggered passes serialize across processes. The active drain re-reads after every result. */
export async function runAgentWorkload(options: Options) {
  await options.store.initialize()
  try {
    await withLock(path.join(options.store.stateDir, 'agent-workload.lock'), () => drain(options), false)
  } catch (error) {
    if (error instanceof OutboxError && error.status === 409) return
    throw error
  }
}
