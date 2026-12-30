import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { acknowledgeAppWakes, pendingAgentWakes } from '#lib/agents/appWake.ts'
import { describeFailure, rejectionFrom } from '#lib/agents/inference/rejection.ts'
import { checkRecovery, repairOperation, waitingForRetry } from '#lib/agents/maintenance/repair.ts'
import { assignmentLimits, workPolicy } from '#lib/agents/managedGuest.ts'
import { betweenUpdates } from '#lib/agents/software/activity.ts'
import { delegateToTerminalAgent, terminalGuest } from '#lib/agents/terminal/mod.ts'
import { checked } from '#lib/agents/terminal/outcome.ts'
import { agentKey } from '#lib/agents/types.ts'
import type { ActionVerification } from '#lib/agents/work/actionOutcome.ts'
import { assessAssignment, type ActionAssessor } from '#lib/agents/work/ai.ts'
import {
  assignmentEvidence,
  assignmentHold,
  assignmentLessons,
  awaitingEvidence,
  canCommissionMission,
  continueLimit,
  cutOff,
  draftActivity,
  effortLimit,
  isAssignment,
  isHealthInvestigation,
  lastOwnerAction,
  pendingFeedback,
  openPreviews,
  snapshotPreview,
  latestFirst,
  prerequisitesMet,
  repairBaseline,
  repairIncident,
} from '#lib/agents/work/assignment.ts'
import { assignmentActions } from '#lib/agents/work/assignmentActions.ts'
import { assignmentChecks } from '#lib/agents/work/assignmentChecks.ts'
import {
  assignmentTodos,
  readyTodos,
  resumeHold,
  updateAssignmentTodos,
  verificationCandidate,
} from '#lib/agents/work/assignmentProgress.ts'
import { assignmentWorkspace } from '#lib/agents/work/assignmentWorkspace.ts'
import { lostSharedConnection, modelAnswers, strandedByRestart } from '#lib/agents/work/modelCheck.ts'
import type { AssignmentStore } from '#lib/agents/work/store.ts'
import { assignmentTerminal } from '#lib/agents/work/terminalAssignment.ts'
import type { AssignmentGrant, AssignmentRun } from '#lib/agents/work/types.ts'
import { atomicWrite, hash, readOptional, withLock } from '#lib/jobs/files.ts'
import { createAppsStore } from '#lib/views/apps.ts'
import {
  Id,
  WorkstreamError,
  type Artifact,
  type WorkstreamRecord,
  type WorkstreamSource,
} from '#lib/workstreams/types.ts'
import { modelsConnected, sharingModels } from '#shared/ai/sharedInference.ts'
import { agentIdentity, readSkyConfigFile } from '#shared/config/loader.ts'
import { temporary } from '#shared/models/Chat/ChatEngine/streamRetry.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { draftAssignment } from './draft.ts'
import { assignmentReview, workAppWakes } from './review.ts'
import type { Selection } from './workload.ts'

type SourceSnapshot = WorkstreamSource & { content: string; version: string; error?: string; truncated: boolean }
type ArtifactSnapshot = {
  id: string
  title: string
  content: string
  version: string
  error?: string
  truncated: boolean
}
const CheckpointSchema = z.object({
  fingerprint: z.string(),
  checkedAt: z.string(),
  nextCheckAt: z.string(),
  lastRunId: z.string(),
})
export type RunAssignmentOptions = {
  store: AssignmentStore
  id: string
  now: string
  /** Publication can be minutes after the scheduling clock was read. */
  reportTime?: () => string
  trigger?: AssignmentRun['trigger']
  selection?: Selection
  draft?: typeof draftAssignment
  verifyAction?: ActionAssessor
}

export type AssignmentWorkReport = {
  outcome: 'acted' | 'nothing' | 'failed'
  considered: number
  reviewed: number
  failed: number
  skipped: number
  errors: { id: string; message: string }[]
}

function later(now: string, minutes: number): string {
  const value = new PlainDateTime(now)
  return new PlainDateTime({ date: value.plainDate.addDays(Math.floor(minutes / 1440)).ymd, time: value.time })
    .addHours((minutes % 1440) / 60)
    .normalize()
    .toString()
}

function stamp(now: string): string {
  return new PlainDateTime(now).normalize().toString()
}

function due(at: string | undefined, now: string): boolean {
  return !at || stamp(at) <= now
}

async function sourcesFor(store: AssignmentStore, workstream: WorkstreamRecord): Promise<SourceSnapshot[]> {
  let remaining = 64_000
  const snapshots: SourceSnapshot[] = []
  for (const source of workstream.sources.slice(0, 20)) {
    try {
      if (path.normalize(source.path) === path.normalize(workstream.path)) {
        snapshots.push({ ...source, content: '', version: 'workstream-context', truncated: false })
        continue
      }
      const file = await store.resolveFile(source.path)
      if (!/\.(md|txt)$/i.test(file)) throw new Error('Select a Markdown or text source.')
      if ((await stat(file)).size > 1_000_000) throw new Error('This source is too large. Select a smaller excerpt.')
      const text = await readFile(file, 'utf8')
      const available = Math.min(remaining, 16_000)
      const content = text.slice(0, available)
      remaining -= content.length
      snapshots.push({ ...source, content, version: hash(text), truncated: content.length < text.length })
    } catch (error) {
      snapshots.push({
        ...source,
        content: '',
        version: 'unavailable',
        error: error instanceof Error ? error.message : String(error),
        truncated: false,
      })
    }
  }
  return snapshots
}

async function artifactsFor(store: AssignmentStore, workstream: WorkstreamRecord): Promise<ArtifactSnapshot[]> {
  let remaining = 40_000
  const snapshots: ArtifactSnapshot[] = []
  for (const artifact of workstream.artifacts.slice(-6).reverse()) {
    try {
      const saved = await store.readArtifact(workstream.id, artifact.id)
      const content = saved.content.slice(0, Math.min(remaining, 24_000))
      remaining -= content.length
      snapshots.push({
        id: artifact.id,
        title: artifact.title,
        content,
        version: hash(saved.content),
        truncated: content.length < saved.content.length,
      })
    } catch (error) {
      snapshots.push({
        id: artifact.id,
        title: artifact.title,
        content: '',
        version: 'unavailable',
        error: error instanceof Error ? error.message : String(error),
        truncated: false,
      })
    }
  }
  return snapshots
}

function prerequisiteContext(workstream: WorkstreamRecord, peers: WorkstreamRecord[]) {
  return workstream.activities
    .flatMap((activity) =>
      activity.requires.map((requirement) => {
        const parent = peers.find((peer) => peer.id === requirement.workstreamId)
        const required = parent?.activities.find((candidate) => candidate.id === requirement.activityId)
        const child = required?.subworkstreamId ? peers.find((peer) => peer.id === required.subworkstreamId) : undefined
        return {
          workstreamId: requirement.workstreamId,
          activityId: requirement.activityId,
          state: required?.state,
          result: required?.result,
          subworkstreamState: child?.state,
        }
      }),
    )
    .sort((a, b) => a.workstreamId.localeCompare(b.workstreamId) || a.activityId.localeCompare(b.activityId))
}

function fingerprint(
  workstream: WorkstreamRecord,
  sources: SourceSnapshot[],
  grant: AssignmentGrant,
  peers: WorkstreamRecord[],
  now: string,
  artifacts: ArtifactSnapshot[],
  sharedVersions?: Record<string, string>,
): string {
  const { revision: _revision, path: _path, updated: _updated, history: _history, sky, ...work } = workstream
  const related = prerequisiteContext(workstream, peers)
  const datesReached = [
    workstream.start,
    workstream.due,
    ...workstream.activities.flatMap((activity) => [activity.start, activity.due]),
  ].filter((date): date is string => Boolean(date && date <= now.slice(0, 10)))
  return hash(
    JSON.stringify({
      work,
      sharedVersions,
      sources: sources.map(({ id, version }) => ({ id, version })),
      artifacts: artifacts.map(({ id, version }) => ({ id, version })),
      communications: [], // Preserve fingerprints of saved verification retries.
      grant,
      instruction: sky?.instruction,
      related,
      datesReached,
    }),
  )
}

function nothing(id: string, now: string, trigger: AssignmentRun['trigger'], summary: string): AssignmentRun {
  return {
    id: randomUUID(),
    workstreamId: id,
    status: 'nothing',
    trigger,
    started: now,
    finished: now,
    summary,
    artifactIds: [],
  }
}

function eligible(
  workstream: WorkstreamRecord,
  records: WorkstreamRecord[],
  options: { grant?: AssignmentGrant; allowRecheck?: boolean; recheckDraft?: boolean } = {},
): string[] {
  return workstream.activities
    .filter(
      (activity) =>
        activity.executor === 'sky' &&
        activity.kind !== 'decision' &&
        !activity.subworkstreamId &&
        (activity.state === 'ready' ||
          (options.recheckDraft && activity.id === draftActivity && awaitingEvidence(activity)) ||
          (options.allowRecheck === true &&
            activity.state === 'waiting' &&
            options.grant?.actionPolicies[activity.id]?.activityTitle === activity.title &&
            activity.actionVerification?.outcome === 'needs_review' &&
            !activity.actionVerification.requiresExternalResult)),
    )
    .filter((activity) => prerequisitesMet(activity, records))
    .map((activity) => activity.id)
}

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, ' ')
}

async function reconcile(
  store: AssignmentStore,
  workstream: WorkstreamRecord,
  runs: AssignmentRun[],
  now: string,
): Promise<boolean> {
  let interrupted = false
  for (const run of runs.filter((candidate) => candidate.status === 'running')) {
    const applied = workstream.history.some((entry) => entry.operationId === run.id)
    await store.putRun({
      ...run,
      status: applied ? 'completed' : 'interrupted',
      finished: now,
      summary: applied
        ? 'Recovered the recorded result after interruption.'
        : 'A crash or restart cut this attempt off.',
    })
    interrupted ||= !applied
  }
  return interrupted
}

/** Show the owner a notice, or take the last one away. */
export async function attention(store: AssignmentStore, id: string, now: string, message?: string): Promise<void> {
  try {
    const work = await store.get(id)
    if (!work || !isAssignment(work) || (work.sky.error === message && work.sky.lastSummary === message)) return
    await store.put(
      { ...work, updated: now, sky: { ...work.sky, error: message, lastSummary: message } },
      work.revision,
    )
  } catch {
    // A concurrent owner edit wins. The durable run still exposes this attempt's failure.
  }
}

const noModel =
  'No model has answered this agent for over an hour. Sky keeps trying and continues this assignment by itself as soon as one answers. If your internet connection works, check the agent’s Reasoning model and its account.'

/**
 * Attempts are limited, so after one lost its model Sky first asks whether a model answers again. It asks after 5, 10,
 * 20 and 40 minutes and then every hour, because each question counts toward the shared request limit. Whether the
 * owner's Sky is connected at all costs nothing to find out.
 */
async function modelIsBack(store: AssignmentStore, previous: AssignmentRun, now: string): Promise<boolean> {
  if (!previous.sharedModels || (await modelsConnected())) {
    if (!due(previous.nextModelCheck as string | undefined, now)) return false
    if (await modelAnswers()) return true
    const checks = Number(previous.modelChecks ?? 0)
    await store.putRun({
      ...previous,
      modelChecks: checks + 1,
      nextModelCheck: later(now, Math.min(60, 5 * 2 ** checks)),
    })
  }
  if (due(later(previous.finished ?? previous.started, 60), now))
    await attention(store, previous.workstreamId, now, noModel)
  return false
}

export async function runAssignment(options: RunAssignmentOptions): Promise<AssignmentRun> {
  const run = await (terminalGuest() ? betweenUpdates(() => attemptAssignment(options)) : attemptAssignment(options))
  const { store, id } = options
  if (
    store.requestReviews &&
    run.status === 'completed' &&
    (run.workProgress || run.terminalVerified || run.samples?.length)
  ) {
    // Hand off only after committing the evidence and releasing the assignment lock.
    try {
      const work = await store.get(id)
      if (work) await store.requestReviews.start([work])
    } catch {
      // Heartbeat reports persistent failures alongside the assignment.
    }
  }
  return run
}

async function attemptAssignment(options: RunAssignmentOptions): Promise<AssignmentRun> {
  const { store, id } = options
  Id.parse(id)
  await store.initialize()
  const trigger = options.trigger ?? 'manual'
  const now = stamp(options.now)
  const reportTime = options.reportTime ?? (() => now)
  return withLock(
    path.join(store.stateDir, `${id}.run.lock`),
    async () => {
      const initial = await store.get(id)
      if (!initial || !isAssignment(initial)) throw new WorkstreamError('Agent assignment not found.', 404)
      let workstream = initial
      const grant = await store.getGrant(id)
      const verifyAction = options.verifyAction ?? assessAssignment
      const draft = workstream.activities.find((a) => a.id === draftActivity)
      const selection = options.selection
      if (selection && (selection.revision !== workstream.revision || selection.grant !== grant.revision))
        return nothing(id, now, trigger, 'The assignment changed during prioritization.')
      if (assignmentHold(workstream, draft, grant))
        return nothing(id, now, trigger, 'This assignment has no pending draft.')

      let runs = await store.runs(id)
      const recovered = await reconcile(store, workstream, runs, now)
      if (recovered) runs = await store.runs(id)
      const [previous, prior] = latestFirst(runs)
      const preferred = workstream.assignment?.initiativeSource
      const incident = repairIncident(workstream)
      const status = incident && store.operationStatus ? () => store.operationStatus!(incident) : undefined
      const baseline = repairBaseline(workstream, previous)
      if (status && baseline !== undefined && waitingForRetry(await status(), baseline))
        return nothing(id, now, trigger, 'Waiting for the original operation to succeed on retry.')
      const evidence = draft ? await assignmentEvidence(store, workstream, draft) : undefined
      const sharedDocuments = evidence?.documents ?? []
      const sharedVersions = evidence?.versions
      if (selection && selection.evidence !== hash(JSON.stringify(sharedVersions)))
        return nothing(id, now, trigger, 'Shared evidence changed during prioritization.')
      const appWakes = workAppWakes(await pendingAgentWakes(store), workstream)
      const recheckDraft = draft?.state === 'waiting'
      if (recheckDraft && !evidence?.changed.length && !appWakes.length)
        return nothing(id, now, trigger, 'No new shared evidence for the outstanding question.')
      if (trigger !== 'manual' && !appWakes.length && resumeHold(workstream, now))
        return nothing(id, now, trigger, 'Waiting for the next planned check.')
      const limit =
        effortLimit(grant, runs, store.today(), store) ??
        (trigger !== 'manual' ? continueLimit(workstream, runs) : undefined)
      if (limit) {
        await attention(store, id, now, limit)
        return nothing(id, now, trigger, limit)
      }
      // Retry starts at once.
      if (
        trigger !== 'manual' &&
        previous?.modelAway &&
        cutOff(previous) &&
        previous.ownerAction === lastOwnerAction(workstream)
      ) {
        if (
          previous.verificationCandidate
            ? !due(previous.nextModelCheck as string | undefined, now)
            : !(await modelIsBack(store, previous, now))
        )
          return nothing(id, now, trigger, 'Waiting for a model to answer again.')
        if (workstream.sky.error === noModel) {
          await attention(store, id, now)
          const refreshed = await store.get(id)
          if (!refreshed || !isAssignment(refreshed)) throw new WorkstreamError('Agent assignment not found.', 404)
          workstream = refreshed
        }
      }

      const sources = await sourcesFor(store, workstream)
      const previousArtifacts = await artifactsFor(store, workstream)
      const records = await store.list()
      const fingerprintFor = (record: WorkstreamRecord) =>
        fingerprint(record, sources, grant, records, now, previousArtifacts, sharedVersions)
      const inputFingerprint = fingerprintFor(workstream)
      // Scheduling the same activity on a new day adds participation, but does not change the draft.
      // Only the verification retry may ignore those entries. The commit still checks the full current input.
      const verificationFingerprint = () =>
        fingerprintFor({
          ...workstream,
          activities: workstream.activities.map((a) => (a.id === draftActivity ? { ...a, participation: [] } : a)),
        })
      const stateFile = path.join(store.stateDir, `${id}.review.json`)
      const saved = await readOptional(stateFile)
      const checkpoint = saved ? CheckpointSchema.parse(JSON.parse(saved)) : null
      if (
        trigger !== 'manual' &&
        checkpoint &&
        !appWakes.length &&
        !selection?.revise &&
        !cutOff(previous) &&
        checkpoint.fingerprint === inputFingerprint &&
        !due(checkpoint.nextCheckAt, now)
      )
        return nothing(id, now, trigger, 'No new evidence. Waiting for the next planned check.')

      // Only an owner request, a verified duty, or a later human revision can commission a mission.
      const guest = terminalGuest()
      const guestIdentity = guest ? agentIdentity(readSkyConfigFile(store.agentConfigFile)?.parsed.agent) : undefined
      const apps = guest && guestIdentity ? createAppsStore(path.join(store.stateDir, 'apps')) : undefined
      const agentOwner = guestIdentity
        ? { key: guestIdentity.folder ?? agentKey(guestIdentity.name), name: guestIdentity.name }
        : undefined
      const preferences = workPolicy(store.agentConfigFile)
      const limits = guest ? assignmentLimits(store.agentConfigFile) : undefined
      const delegated = guest && !!grant.actionPolicies[draftActivity] && canCommissionMission(workstream)
      const actions =
        delegated && grant.mode === 'drive' && preferred !== 'health' ? assignmentActions(store, workstream) : undefined
      const confirmedEffects = () =>
        actions
          ?.receipts()
          .filter(
            (receipt) => receipt.requiresExecution && (receipt.state === 'confirmed' || receipt.state === 'completed'),
          ).length ?? 0
      await actions?.recover()
      const priorEffects = confirmedEffects()
      await actions?.reconcile(AbortSignal.timeout(15000))
      const waitingOn = workstream.assignment?.progress?.waitForAction
      if (
        waitingOn &&
        !readyTodos(workstream, undefined, actions?.pending).length &&
        actions &&
        trigger !== 'manual' &&
        !evidence?.changed.length &&
        (await actions.stillWaiting(waitingOn, AbortSignal.timeout(15000)))
      )
        return nothing(id, now, trigger, 'Waiting for the broker to confirm the pending action.')

      let run: AssignmentRun = {
        id: randomUUID(),
        workstreamId: id,
        status: 'running',
        trigger,
        started: now,
        day: store.today(),
        sequence: Math.max(0, ...runs.map((previous) => Number(previous.sequence ?? 0))) + 1,
        summary: 'Reviewing the assignment and preparing the next step.',
        artifactIds: [],
        inputRevision: workstream.revision,
        grantRevision: grant.revision,
        fingerprint: inputFingerprint,
        ownerAction: lastOwnerAction(workstream),
        // Still true while the owner's Sky is away, so that an attempt made without its models is one more cut-off.
        sharedModels: sharingModels() || (cutOff(previous) && previous?.sharedModels),
      }
      await store.putRun(run)
      let progressWrite = Promise.resolve()
      let lastProgressAt = -Infinity
      let terminalActive = false
      const observedTools = new Set<string>()
      const terminal =
        delegated || (guest && grant.actionPolicies[draftActivity] && isHealthInvestigation(workstream))
          ? assignmentTerminal(
              store,
              workstream,
              grant.revision,
              async (mission, active, progress, job) => {
                terminalActive = true
                observedTools.clear()
                lastProgressAt = -Infinity
                await store.putRun({ ...run, phase: 'terminal', summary: 'The terminal agent is working in the VM.' })
                const request =
                  preferred === 'health' && !incident
                    ? {
                        ...mission,
                        constraints: (
                          'Read-only health investigation. Do not change files, permissions or processes. ' +
                          (mission.constraints ?? '')
                        ).slice(0, 4000),
                      }
                    : mission
                let report
                try {
                  report = await delegateToTerminalAgent(request, active, progress, job)
                  if (checked(report)) {
                    run.terminalVerified = true
                    if (job) (run.verifiedMissions ??= []).push({ job: hash(job), tools: [...observedTools] })
                  }
                  if (report.outcome === 'failed') run.terminalFailed = true
                } catch (error) {
                  if (job) run.interruptedJob = hash(job)
                  if (!active.aborted) {
                    run.terminalFailed = true
                    run.modelFailure = rejectionFrom(error)
                  }
                  throw error
                } finally {
                  terminalActive = false
                  await progressWrite
                }
                await store.putRun({
                  ...run,
                  phase: 'terminal_review',
                  summary: 'Checking the terminal agent’s report.',
                })
                return report
              },
              cutOff(previous) || previous?.status === 'completed',
              limits?.missions,
              (status, observation) => {
                if (!terminalActive) return
                if (observation && /^[a-z_]{1,64}$/.test(observation.tool)) {
                  run.toolFailures ??= {}
                  if (observation.failures) {
                    run.toolFailures[observation.tool] = observation.failures
                    observedTools.delete(observation.tool)
                  } else {
                    delete run.toolFailures[observation.tool]
                    observedTools.add(observation.tool)
                  }
                }
                const nowMs = performance.now()
                if (nowMs - lastProgressAt < 3000) return
                lastProgressAt = nowMs
                const snapshot = { ...run, phase: 'terminal', summary: status }
                progressWrite = progressWrite
                  .then(() => (terminalActive ? store.putRun(snapshot) : undefined))
                  .catch(() => {})
              },
            )
          : undefined
      const signal = AbortSignal.timeout(limits ? limits.minutes * 60_000 : 75_000)
      const sharedResults = openPreviews(workstream, runs)
      // Only the agent's own nonblocking questions can be withdrawn. No answers or approvals are implied.
      const invitations = sharedResults.filter(({ preview }) => preview.question && preview.category !== 'problem')
      const withdrawals = new Map<string, string>()
      const checks =
        draft && grant.actionPolicies[draftActivity]
          ? assignmentChecks({
              work: workstream,
              activity: draft,
              grant,
              runId: run.id,
              now,
              signal,
              terminal,
              workspace:
                delegated && preferred !== 'health' && store.agentConfigFile
                  ? assignmentWorkspace(
                      path.dirname(store.agentConfigFile),
                      workstream.id,
                      workstream.assignment!.requestHash,
                    )
                  : undefined,
              steps: limits?.steps,
              apps,
              agentOwner,
              workPolicy: preferences,
              actions,
              preview: sharedResults[0]?.preview,
              openRequests: invitations.map(({ revision, preview }) => ({
                id: revision,
                question: preview.question!,
                app: preview.app,
              })),
              withdraw: (id, reason) => withdrawals.set(id, reason),
              interrupted: (candidate) => {
                const attempts = Number(previous?.verificationAttempts ?? 0) + 1
                run = {
                  ...run,
                  verificationCandidate: candidate,
                  verificationFingerprint: verificationFingerprint(),
                  verificationAttempts: attempts,
                  nextModelCheck: later(now, Math.min(60, 5 * 2 ** (attempts - 1))),
                }
              },
              checkCurrent: async () => {
                if (
                  (await store.get(id))?.revision !== workstream.revision ||
                  (await store.getGrant(id)).revision !== grant.revision
                )
                  throw new WorkstreamError('The assignment changed before the next step.', 409)
              },
              share: async (preview) => {
                // The run owns interim results. Publishing one must not change the assignment revision
                // that guards this turn, its terminal session and the independently verified draft.
                run = { ...run, preview, samples: [...(run.samples ?? []), snapshotPreview(preview, reportTime())] }
                await store.putRun(run)
              },
              probe: status ? () => checkRecovery(status) : undefined,
              assess: verifyAction,
              shared: sharedDocuments,
              linked: guest
                ? sources
                    .filter((s) => !s.sensitive && !s.error && s.version !== 'workstream-context')
                    .map((s) => ({
                      id: 'project-' + s.id,
                      title: s.label || s.path,
                      content: s.content,
                      version: s.version,
                      truncated: s.truncated,
                    }))
                : [],
              search: (query) => store.sharedSources(query),
              readShared: store.readShared,
              artifacts: previousArtifacts,
            })
          : undefined
      try {
        const eligibleActivityIds = eligible(workstream, records, {
          grant,
          recheckDraft,
          allowRecheck: trigger === 'manual' || Boolean(checkpoint && checkpoint.fingerprint !== inputFingerprint),
        })
        let artifact: Artifact | undefined
        let content = ''
        let summary = ''
        let actionVerification: ActionVerification | undefined
        let finishVerified = false
        let actionNeedsRevision = false
        let checkingPartial = false
        let continuing = false
        const nextCheckMinutes = Math.min(grant.reviewEveryHours * 60, 15)
        if (!eligibleActivityIds.includes(draftActivity))
          throw new WorkstreamError('The assigned draft is blocked by a prerequisite.')
        let generate = options.draft ?? draftAssignment
        if (
          checks &&
          !incident &&
          !appWakes.length &&
          cutOff(previous) &&
          previous?.verificationCandidate &&
          previous.verificationFingerprint === verificationFingerprint() &&
          previous.ownerAction === lastOwnerAction(workstream) &&
          previous.grantRevision === grant.revision
        ) {
          const saved = verificationCandidate.safeParse(previous.verificationCandidate)
          if (saved.success) {
            const candidate = saved.data
            const result = await checks.verify(candidate.draft, candidate.todos, candidate.summary)
            if (result.outcome === 'accepted') generate = async () => ({ ...candidate, question: '' })
            else await terminal?.remember(candidate.draft, result.reasons.join(' '))
          }
        }
        if (incident) {
          if (!status || !terminal || !draft)
            throw new WorkstreamError('A repair requires a managed VM and an active assignment grant.')
          const outcome = await repairOperation(status, terminal, signal, draft.notes, baseline)
          if (!('report' in outcome)) {
            run = {
              ...run,
              status: 'completed',
              ...('wait' in outcome
                ? { phase: 'awaiting_recovery', repairAttempts: outcome.wait }
                : { phase: 'checking_repair' }),
              summary: outcome.summary,
              finished: now,
            }
            await store.putRun(run)
            return run
          }
          // The terminal journal and service observation supply the report. Never give a drafting
          // model an additional opportunity to change the VM or to assert that the retry worked.
          generate = async () => outcome.report
        }
        const lessons = await assignmentLessons(store)
        const assignment = await assignmentReview(
          workstream,
          previousArtifacts[0],
          generate,
          signal,
          sharedDocuments,
          guest ? checks : undefined,
          lessons,
          pendingFeedback(workstream, runs),
          appWakes,
        )
        const next = structuredClone(workstream)
        // Commit with the turn under its existing revision and grant checks. Preserve reports and item choices.
        for (const { revision, preview, products } of invitations) {
          const reason = withdrawals.get(revision)
          if (!reason) continue
          next.history.push({
            id: randomUUID(),
            at: reportTime(),
            actor: 'sky',
            kind: 'request',
            activityId: draftActivity,
            summary: reason,
            inReplyTo: preview.question,
            requestChange: {
              id: revision,
              category: preview.category ?? (products?.length ? 'decision' : 'question'),
              action: 'withdraw',
            },
          })
        }
        next.understanding = assignment.summary || next.understanding
        next.unknowns = assignment.unknowns
        if (next.assignment) {
          next.assignment.requestCategory = assignment.category
          next.assignment.requestApp = assignment.app
          if (assignment.view) next.assignment.view = assignment.view
          else if (!assignment.progress) delete next.assignment.view
          next.assignment.observedSources = sharedVersions
          const previousWait = workstream.assignment?.resourceWait
          if (!assignment.resource) delete next.assignment.resourceWait
          else if (previousWait?.kind !== assignment.resource)
            next.assignment.resourceWait = { kind: assignment.resource }
          if (assignment.todos) updateAssignmentTodos(next, assignment.todos)
          if (assignment.progress) {
            continuing = true
            if (assignment.preview)
              run = {
                ...run,
                preview: assignment.preview,
                samples: [...(run.samples ?? []), snapshotPreview(assignment.preview, reportTime())],
              }
            const activity = next.activities.find((a) => a.id === draftActivity)!
            activity.state = 'ready'
            activity.waitingFor = ''
            delete activity.actionVerification
            next.assignment.progress = {
              summary: assignment.summary,
              notes: assignment.progress.notes,
              ...(assignment.progress.waitForAction &&
                actions?.pending(assignment.progress.waitForAction) && {
                  waitForAction: assignment.progress.waitForAction,
                }),
              resumeAt: later(now, assignment.progress.resumeInMinutes ?? 0),
            }
            // A later alarm by itself is not evidence of progress.
            if (!next.assignment.progress.waitForAction)
              run.progressDigest = hash(
                JSON.stringify([
                  assignment.summary,
                  assignment.progress.notes,
                  assignmentTodos(next).map((todo) => [todo.title, todo.state, todo.assignmentWait]),
                  // Reposting the same result later is not new progress.
                  run.samples?.map(({ preview, products }) => ({ preview, products })),
                  sharedVersions,
                ]),
              )
          } else if (!assignment.waitingFor) delete next.assignment.progress
        }
        summary = assignment.summary
        if (assignment.waitingFor) next.sky.waitingFor = assignment.waitingFor
        else delete next.sky.waitingFor
        if (assignment.artifact) {
          if (assignment.artifact.activityId && !eligibleActivityIds.includes(assignment.artifact.activityId))
            throw new WorkstreamError('Sky selected an activity it is not authorized or ready to prepare.')
          const output = assignment.artifact
          const prior = previousArtifacts.find(
            (existing) =>
              !existing.truncated &&
              normalize(existing.title) === normalize(output.title) &&
              existing.content.trim() === output.body.trim(),
          )
          // Newly supplied evidence can substantiate the existing wording without a second copy.
          checkingPartial = Boolean(
            recheckDraft && prior && prior.id === draft?.artifactIds.at(-1) && !assignment.waitingFor,
          )
          if (prior)
            summary = `Reviewed the assignment. The existing draft “${prior.title}” already contains this preparation.`
          else
            artifact = {
              id: run.id,
              title: assignment.artifact.title,
              path: path.join(path.dirname(workstream.path), 'artifacts', `${run.id}.md`),
              created: now,
              activityId: assignment.artifact.activityId || undefined,
              kind: 'draft',
            }
          content = assignment.artifact.body
          const activity = workstream.activities.find((candidate) => candidate.id === output.activityId)
          const policy = activity ? grant.actionPolicies[activity.id] : undefined
          if (artifact && !policy) summary += `\nPrepared “${artifact.title}” for your review.`
          if ((artifact || checkingPartial) && activity && policy && !assignment.waitingFor) {
            if (!checks) throw new WorkstreamError('The assignment has no active review policy.')
            actionVerification = await checks.verify(content, assignment?.todos, assignment?.summary)
            finishVerified =
              grant.mode === 'drive' &&
              (canCommissionMission(workstream) || !!incident) &&
              preferences?.autoComplete === true &&
              workPolicy(store.agentConfigFile).autoComplete &&
              !workstream.assignment?.awaitingGoAhead &&
              actionVerification.outcome === 'accepted' &&
              actionVerification.requiresOwnerReview === false
            actionNeedsRevision =
              !incident &&
              !selection?.revise &&
              actionVerification.outcome === 'needs_review' &&
              !actionVerification.satisfied &&
              !actionVerification.requiresExternalResult &&
              actionVerification.missingInputs.length === 0 &&
              actionVerification.reasons.length === 1 &&
              actionVerification.reasons[0] ===
                'The prepared deliverable does not yet meet the agreed success criteria.'
            summary +=
              actionVerification.outcome === 'accepted'
                ? finishVerified
                  ? '\nCompleted and independently verified.'
                  : incident
                    ? '\nRecovery verified. The private repair report is ready.'
                    : '\nDraft checked and ready for owner review.'
                : actionNeedsRevision
                  ? `\nSky will revise the deliverable against the agreed success criteria: ${activity.title}.`
                  : `\nThe deliverable needs review: ${actionVerification.reasons.join(' ')}`
          }
        }
        if (!continuing && ((!artifact && !checkingPartial) || assignment.waitingFor)) {
          const activity = next.activities.find((a) => a.id === draftActivity)!
          activity.state = 'waiting'
          activity.waitingFor =
            assignment.waitingFor || 'The proposed text matches a previous draft. Please clarify what should change.'
          delete activity.actionVerification
        }
        signal.throwIfAborted()
        const fresh = await store.get(id)
        const freshGrant = await store.getGrant(id)
        if (
          !fresh ||
          fresh.revision !== workstream.revision ||
          freshGrant.revision !== grant.revision ||
          fresh.state !== 'active'
        )
          throw new WorkstreamError('The assignment or its permissions changed. The earlier result was discarded.', 409)
        if (
          draft &&
          JSON.stringify((await assignmentEvidence(store, workstream, draft)).documents) !==
            JSON.stringify(sharedDocuments)
        )
          throw new WorkstreamError('The shared documents changed. Retry the assignment with the latest evidence.', 409)
        await checks?.assertFresh()
        if (status && actionVerification && !(await checkRecovery(status)).verified)
          throw new WorkstreamError(
            'The operation could no longer be verified. Review the repair and latest guest health before retrying.',
          )
        const freshSources = await sourcesFor(store, fresh)
        const freshRecords = await store.list()
        const freshArtifacts = await artifactsFor(store, fresh)
        if (
          fingerprint(fresh, freshSources, freshGrant, freshRecords, now, freshArtifacts, sharedVersions) !==
          inputFingerprint
        )
          throw new WorkstreamError(
            'Selected context or related work changed while Sky was working. The obsolete proposal was not applied.',
            409,
          )
        if (artifact) {
          run = {
            ...run,
            artifactIds: [artifact.id],
            summary: 'Preparing one local artifact; no external action is authorized.',
          }
          await store.putRun(run)
          signal.throwIfAborted()
          next.artifacts.push(artifact)
        }
        const prepared = checkingPartial ? next.artifacts.find((a) => a.id === draft?.artifactIds.at(-1)) : artifact
        if (prepared?.activityId) {
          // A failed quality check can be revised with the same inputs. Evidence failures need new context.
          const reviseNow = actionNeedsRevision
          const completion =
            finishVerified && actionVerification?.outcome === 'accepted' ? actionVerification : undefined
          if (finishVerified && next.assignment && content !== undefined) {
            next.assignment.completedDigest = hash(content)
            next.state = 'completed'
          }
          const waitingFor = next.sky.waitingFor
            ? String(next.sky.waitingFor)
            : actionVerification?.reasons.join(' ') || 'Owner review of the prepared draft.'
          next.activities = next.activities.map((activity) =>
            activity.id === prepared.activityId
              ? {
                  ...activity,
                  artifactIds: checkingPartial ? activity.artifactIds : [...activity.artifactIds, prepared.id],
                  result: completion
                    ? `Completed agreed deliverable: ${prepared.title}. ${completion.rationale}`
                    : reviseNow
                      ? `Prepared local draft: ${prepared.title}. Sky will revise it against the agreed success criteria.`
                      : `Prepared local draft: ${prepared.title}. Review is still needed.`,
                  state: reviseNow ? 'ready' : completion ? 'done' : 'waiting',
                  waitingFor: completion || reviseNow ? '' : waitingFor,
                  ...(actionVerification ? { actionVerification } : {}),
                }
              : activity,
          )
        }
        if (selection && next.sky.waitingFor && !summary.includes(String(next.sky.waitingFor)))
          summary += '\nWaiting for input. ' + String(next.sky.waitingFor)
        next.sky = {
          ...next.sky,
          lastReviewedAt: now,
          nextReviewAt:
            continuing && next.assignment?.progress ? next.assignment.progress.resumeAt : later(now, nextCheckMinutes),
          lastSummary: summary,
        }
        delete next.sky.error
        next.updated = now
        if (selection)
          next.history.push({
            id: randomUUID(),
            at: now,
            actor: 'sky',
            kind: 'prioritized',
            activityId: draftActivity,
            summary: 'Selected for work. ' + selection.reason,
          })
        next.history.push({
          id: randomUUID(),
          at: reportTime(),
          actor: 'sky',
          kind: continuing ? 'progress' : artifact ? 'prepared' : 'reviewed',
          summary,
          operationId: run.id,
        })
        // This short CAS is the commit boundary. Model work never holds the document's writer lock.
        if (!incident) {
          // An assignment can save new prose without advancing. Only count completed work
          // in a successful run. To-dos with external effects require a broker receipt.
          const open = assignmentTodos(workstream).filter((todo) => todo.state === 'ready')
          if (actionVerification?.outcome === 'accepted') run.workProgress = 'deliverable'
          else if (confirmedEffects() > priorEffects) run.workProgress = 'action'
          else if (
            assignmentTodos(next).some(
              (todo) => todo.state === 'done' && !todo.assignmentEffect && open.some((before) => before.id === todo.id),
            )
          )
            run.workProgress = 'todo'
        }
        run = {
          ...run,
          phase: 'committing',
        }
        await store.putRun(run)
        const committed = await store.commitRunEffect(next, workstream.revision, grant.revision, artifact, content)
        run = { ...run, status: 'completed', finished: now, summary, artifactIds: artifact ? [artifact.id] : [] }
        await store.putRun(run)
        const savedArtifact = artifact ? await store.readArtifact(id, artifact.id) : null
        const committedArtifacts = savedArtifact
          ? [
              {
                id: savedArtifact.artifact.id,
                title: savedArtifact.artifact.title,
                version: hash(savedArtifact.content),
                content: savedArtifact.content,
                truncated: false,
              },
              ...freshArtifacts,
            ].slice(0, 6)
          : freshArtifacts
        await atomicWrite(
          stateFile,
          JSON.stringify({
            fingerprint: fingerprint(
              committed,
              freshSources,
              freshGrant,
              freshRecords,
              now,
              committedArtifacts,
              sharedVersions,
            ),
            checkedAt: now,
            nextCheckAt: next.sky.nextReviewAt,
            lastRunId: run.id,
          }),
        )
        await acknowledgeAppWakes(assignment.deliveredWakes)
        return run
      } catch (error) {
        const refusal = !signal.aborted ? rejectionFrom(error) : undefined
        const message = refusal ? describeFailure(refusal) : error instanceof Error ? error.message : String(error)
        const current = await store.get(id)
        const applied = current?.history.some((entry) => entry.operationId === run.id)
        // Owner guidance supersedes the old attempt. Keep its last committed progress and terminal
        // journal. The workload re-reads the updated inputs before the next step, including after restart.
        const owner = current?.history.findLast((entry) => entry.actor === 'human')
        if (
          !applied &&
          current?.state === 'active' &&
          owner &&
          ['steer', 'choose', 'dismiss'].includes(owner.kind) &&
          owner.id !== run.ownerAction
        ) {
          run = {
            ...run,
            status: 'interrupted',
            finished: now,
            summary: 'The owner updated the assignment. Continuing with their feedback.',
            artifactIds: [],
          }
          await store.putRun(run)
          return run
        }
        // The socket can disappear after a successful checkpoint and return before this catch runs.
        // Keep the dependency on the interrupted run so later scans wait without consuming attempts.
        // A retry of an old guest's failure still depends on the checkpoint before that failure.
        const sharedCheckpoint =
          previous &&
          strandedByRestart(previous, prior) &&
          previous.ownerAction === run.ownerAction &&
          (previous.grantRevision === grant.revision || previous.grantRevision === grant.migratedFrom) &&
          workstream.history.some((entry) => entry.actor === 'sky' && entry.retryOf === previous.id)
            ? prior
            : previous
        const missedRelay = !applied && !refusal && lostSharedConnection(sharedCheckpoint, message)
        const modelAway =
          !applied &&
          !signal.aborted &&
          (refusal
            ? refusal.retryable
            : missedRelay || temporary(error) || (run.sharedModels === true && !(await modelsConnected())))
        const stale = !applied && error instanceof WorkstreamError && error.status === 409
        const cut = modelAway
          ? 'The model was temporarily unavailable during this attempt.'
          : stale
            ? 'Context changed during this attempt. Continuing with the latest evidence.'
            : !applied && signal.aborted
              ? 'Time ran out before this attempt finished.'
              : undefined
        run = {
          ...run,
          ...(missedRelay && { sharedModels: true }),
          ...(!applied && refusal && { modelFailure: refusal }),
          ...(modelAway && { modelAway }),
          ...(stale && { artifactIds: [] }),
          status: applied ? 'completed' : cut || run.artifactIds.length ? 'interrupted' : 'failed',
          finished: now,
          summary: applied
            ? 'The assignment result was recorded. Its history still needs reconciliation.'
            : refusal
              ? message
              : (cut ?? 'Sky could not complete this attempt.'),
          error: cut ? undefined : message,
        }
        await store.putRun(run)
        // A failure backs off; an owner/source edit still wakes the next pass immediately.
        if (!cut && (run.status === 'failed' || run.status === 'interrupted'))
          await attention(store, id, now, refusal ? message : `${run.summary} ${message}`)
        await atomicWrite(
          stateFile,
          JSON.stringify({
            fingerprint: inputFingerprint,
            checkedAt: now,
            nextCheckAt: later(now, Math.max(60, grant.reviewEveryHours * 60)),
            lastRunId: run.id,
          }),
        )
        return run
      }
    },
    false,
  ).catch(async (error: unknown) => {
    if ((error as { status?: number }).status === 409 && !(error instanceof WorkstreamError))
      return nothing(id, now, trigger, 'Sky is already working on this assignment.')
    await attention(
      store,
      id,
      now,
      `Sky could not check this assignment. ${error instanceof Error ? error.message : String(error)}`,
    )
    throw error
  })
}
