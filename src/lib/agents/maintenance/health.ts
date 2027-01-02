import { join } from 'node:path'
import { z } from 'zod'
import type { PassSummary } from '#lib/automations/runDue.ts'
import { hash, ownerAlive, ownerToken, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import type { JobRecord } from '#lib/jobs/mod.ts'
import { retiredProjectCommand } from '#shared/models/Automation/loadAutomationDir.ts'
import { readDay } from '#shared/nbfs/mod.ts'
import { epochMillisecondsNow, PlainDate } from '#universal/dates/nbdt/mod.ts'
import { describeFailure, modelFailure } from '../inference/rejection.ts'

// The service observes scheduled operations. Heartbeat samples durable assignment attempts, even if the
// notebook or automation ledger is unwritable. Never put raw errors or charter text in a brief.
export const failureThreshold = 3
const file = (local: string) => join(local, 'agent-health.json')
const labels = {
  'day-start': 'Starting the day',
  'automation-worker': 'Running scheduled automations',
  'automation-config': 'Reading automation settings or history',
  heartbeat: 'Running Heartbeat',
  projects: 'Running Projects',
  automation: 'Running a scheduled automation',
  assignment: 'Doing assigned work',
}
export const operationalComponent = z.enum([
  'day-start',
  'automation-worker',
  'automation-config',
  'heartbeat',
  'projects',
  'automation',
  'assignment',
])
const problem = z.object({
  kind: z.enum(['failed', 'terminal', 'stalled', 'inline', 'request']),
  model: modelFailure.optional(),
})
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const workerOwner = z.string().regex(/^\d+:.+$/)
export const heartbeatSignal = z.enum([
  'connection',
  'deadline',
  'worker',
  'operation',
  ...modelFailure.shape.rule.options,
])
export const assistance = z.enum(['reconnect', 'official', 'checkpoints', 'request', 'runtime'])
export type Assistance = z.infer<typeof assistance>
export const repairStatus = z.strictObject({
  phase: z.enum(['investigating', 'verifying', 'failed', 'interrupted', 'unverified', 'guided']),
  at: z.number().int().nonnegative(),
  help: assistance.optional(),
})
export type RepairStatus = z.infer<typeof repairStatus>
export const needsHost = (repair?: RepairStatus) =>
  repair && !repair.help && ['failed', 'interrupted', 'unverified'].includes(repair.phase)

export function stalledRepair(issue: OperationalIssue, now: number) {
  return issue.component !== 'assignment' && !issue.repair && now - (issue.readyAt ?? issue.at) >= 15 * 60_000
}
const progress = z.enum(['terminal', 'todo', 'action', 'deliverable'])
const proofText = {
  terminal: 'a verified terminal result',
  todo: 'completion of an open assignment to-do',
  action: 'a newly confirmed action',
  deliverable: 'an independently verified deliverable',
}
export type AssignmentProblem = z.infer<typeof problem>
export type AssignmentObservation = {
  subject: string
  run: string
  issue?: AssignmentProblem & { signature: string; attempts: number }
  retryOf?: string
  proof?: z.infer<typeof progress>
  pending?: boolean
  unproven?: boolean
}
export const operationalCode = z.enum([
  'EBADF',
  'EINVAL',
  'EACCES',
  'EIO',
  'EPERM',
  'EROFS',
  'ENOSPC',
  'ENOENT',
  'EDQUOT',
  'EMFILE',
])
const failure = z.object({
  component: operationalComponent,
  day: z
    .string()
    .regex(/^\d{4}-\d\d-\d\d$/)
    .optional(),
  source: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  command: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  code: operationalCode.optional(),
  signals: z.array(heartbeatSignal).max(failureThreshold).optional(),
  repair: repairStatus.optional(),
  readyAt: z.number().int().nonnegative().optional(),
  repairOwner: workerOwner.optional(),
  problem: problem.optional(),
  // Hashed assignment and run IDs. Several assignments can encounter one fault.
  affected: z.record(digest, digest).optional(),
  proofs: z.array(progress).optional(),
  unproven: z.literal(true).optional(),
  incomplete: z.literal(true).optional(),
  firstAt: z.number().int().nonnegative(),
  at: z.number().int().nonnegative(),
  attempts: z.number().int().positive(),
})
type Failure = z.infer<typeof failure>
// Absence of an alert can mean a pause, rollover or lost state. Only a real successful attempt
// can issue a receipt. Retain a bounded history for the agent to inspect on a later pass.
const recovery = failure.extend({ recoveredAt: z.number().int().nonnegative() })
const state = z.object({
  inFlight: z.object({ source: digest, owner: workerOwner }).optional(),
  failures: z.array(failure),
  recoveries: z.array(recovery).default([]),
  lastPass: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
})
type State = z.infer<typeof state>
const read = async (local: string) => state.parse((await readJson(file(local))) ?? { failures: [] })

function errorCode(error: unknown) {
  const parsed = operationalCode.safeParse((error as NodeJS.ErrnoException | undefined)?.code)
  if (parsed.success) return parsed.data
  // Some child commands return only a message. Extract a known errno, never the path or diagnostic.
  if (error instanceof Error) return operationalCode.safeParse(error.message.match(/\bE[A-Z]+\b/)?.[0]).data
}

function incidentId({ component, source, day, firstAt, command }: Failure) {
  return hash(JSON.stringify([component, source, day, firstAt, ...(command ? [command] : [])]))
}

function describe(item: Failure) {
  const {
    source: _,
    command: _command,
    affected: _affected,
    proofs: _proofs,
    unproven,
    incomplete: _incomplete,
    problem,
    repairOwner,
    repair,
    ...record
  } = item
  const { component, day, firstAt, code, attempts } = record
  const label = labels[component] + (day ? ' for ' + day : '')
  const action = day ? 'Check the day page and its saved start time.' : 'Check run history in Automations.'
  const assignment =
    problem &&
    {
      failed: 'An assignment stopped before saving its result.',
      terminal: 'A terminal mission failed or the same tool failed repeatedly.',
      stalled: 'An assignment has repeatedly stopped or saved the same progress.',
      inline: 'The shared model relay rejected inline browser history after a successful public page read.',
      request: 'An assignment could not submit its model request.',
    }[problem.kind]
  return {
    ...record,
    ...(repair && {
      repair:
        repair.phase === 'investigating' && (!repairOwner || !ownerAlive(repairOwner))
          ? { ...repair, phase: 'interrupted' as const }
          : repair,
    }),
    id: incidentId(item),
    message: unproven
      ? 'The affected assignment saved three more checkpoints without evidence that the failed work advanced.'
      : assignment
        ? assignment +
          (problem?.model ? ' ' + describeFailure(problem.model) : '') +
          ' Check the failed assignment in Work.'
        : label + ' failed ' + attempts + ' times in a row' + (code ? ' (' + code + ')' : '') + '. ' + action,
    href: day ? '/' + day : component === 'assignment' ? '/agents/_self/work' : '/automations',
  }
}
export type OperationalIssue = ReturnType<typeof describe>

function actionable(item: Failure) {
  // A hard failure will never get a second attempt without intervention. Stalls are
  // already filtered for repeated observations before they reach this monitor.
  return item.component !== 'projects' && (item.component === 'assignment' || item.attempts >= failureThreshold)
}

function activeIssues(saved: State, today: string) {
  return saved.failures.filter((f) => actionable(f) && (!f.day || f.day === today)).map(describe)
}

export async function operationalIssues(local: string, today = PlainDate.today().ymd) {
  return activeIssues(await read(local), today)
}

// Health owns the attempt receipt. The original operation alone can clear the incident.
// Check under the same lock as observe so a delayed answer cannot revive an old failure.
export async function recordRepair(local: string, issue: OperationalIssue, repair: RepairStatus, owner?: string) {
  return withProcessLock(file(local) + '.lock', async () => {
    const saved = await read(local)
    const item = saved.failures.find((f) => incidentId(f) === issue.id && actionable(f))
    if (!item || item.component === 'assignment') return false
    const current = describe(item)
    if (JSON.stringify(current.repair) !== JSON.stringify(issue.repair)) return false
    item.repair = repairStatus.parse(repair)
    item.repairOwner = owner
    await writeJson(file(local), saved, undefined, { sync: true })
    return true
  })
}

/** One snapshot keeps an incident from appearing both active and resolved across a concurrent retry. */
export async function operationalHistory(local: string, today = PlainDate.today().ymd) {
  const saved = await read(local)
  return {
    active: activeIssues(saved, today),
    resolved: saved.recoveries
      .filter((item) => item.component !== 'assignment' || item.proofs?.length)
      .map((item) => ({ ...describe(item), recoveredAt: item.recoveredAt })),
  }
}

export type OperationStatus =
  | { state: 'failing'; issue: OperationalIssue; hint?: string }
  | { state: 'recovered'; evidence: string }
  | { state: 'unknown'; reason: string }

export async function operationStatus(
  local: string,
  timeDir: string,
  today: string,
  id: string,
): Promise<OperationStatus> {
  try {
    const saved = await read(local)
    const active = saved.failures.find((item) => incidentId(item) === id && actionable(item))
    if (active && (!active.day || active.day === today))
      return {
        state: 'failing',
        issue: describe(active),
        hint: active.affected
          ? 'Match the SHA-256 of the affected assignment ID (no newline) ' +
            Object.keys(active.affected)[0] +
            '. Inspect only the related failure. Never edit assignment records, project records, grants, broker receipts or run history. ' +
            'For a parent defect, reproduce it with synthetic inputs and propose a tested change. Never weaken policy.'
          : active.source && 'Match the affected automation by the SHA-256 of its name (no newline) ' + active.source,
      }
    const receipt = saved.recoveries.find((item) => incidentId(item) === id)
    if (!receipt) return { state: 'unknown', reason: 'No successful retry was recorded for this incident.' }
    if (receipt.day) {
      const stamp = (await readDay(receipt.day, timeDir)).started
      if (!stamp) return { state: 'unknown', reason: 'The day page no longer has a saved start time.' }
      return {
        state: 'recovered',
        evidence: 'Day startup succeeded on ' + receipt.day + ' and Sky reread the saved start time.',
      }
    }
    if (receipt.component === 'assignment') {
      if (!receipt.proofs?.length)
        return { state: 'unknown', reason: 'The retry has no recorded evidence of progress on the affected work.' }
      return {
        state: 'recovered',
        evidence:
          'Every affected assignment made progress on retry. Sky recorded ' +
          receipt.proofs.map((p) => proofText[p]).join(' and ') +
          '.',
      }
    }
    return { state: 'recovered', evidence: labels[receipt.component] + ' succeeded on a subsequent scheduled pass.' }
  } catch {
    return {
      state: 'unknown',
      reason: 'Sky could not verify the operation. Check guest storage and the original result.',
    }
  }
}

function observe(
  saved: State,
  item: Pick<Failure, 'component' | 'source' | 'day' | 'code' | 'command' | 'signals'>,
  failed: boolean,
  at: number,
) {
  const same = (f: Failure) =>
    item.source ? f.source === item.source : f.component === item.component && f.day === item.day
  const index = saved.failures.findIndex(
    (f) => same(f) || (item.component === 'day-start' && f.component === 'day-start'),
  )
  const previous = saved.failures[index]
  const matches =
    previous && previous.component === item.component && previous.day === item.day && previous.command === item.command
  if (!failed) {
    if (matches && previous.attempts >= failureThreshold) {
      saved.recoveries = [...saved.recoveries.filter((f) => !same(f)), { ...previous, recoveredAt: at }].slice(-64)
    }
    if (previous) saved.failures.splice(index, 1)
    return
  }
  saved.recoveries = saved.recoveries.filter((f) => !same(f))
  if (matches) {
    previous.at = at
    previous.attempts++
    if (previous.attempts >= failureThreshold) previous.readyAt ??= at
    previous.code = item.code
    if (item.signals) previous.signals = [...(previous.signals ?? []), ...item.signals].slice(-failureThreshold)
    if (previous.repair?.phase === 'verifying') previous.repair = { ...previous.repair, phase: 'unverified', at }
  } else {
    const next = { ...item, at, firstAt: at, attempts: 1 }
    if (previous) saved.failures[index] = next
    else saved.failures.push(next)
  }
}

export function operationalMonitor(local: string, now = epochMillisecondsNow) {
  async function change(update: (saved: State) => void) {
    // Recording a failure must never prevent the next retry, or turn a successful start into a failure.
    try {
      await withProcessLock(file(local) + '.lock', async () => {
        const saved = await read(local)
        const before = JSON.stringify(saved)
        // A killed worker cannot record its own failure. Count the lost turn once on the next
        // observation, using the boot as well as the PID. A running or deferred turn is not a failure.
        if (saved.inFlight && !ownerAlive(saved.inFlight.owner)) {
          observe(
            saved,
            {
              component: 'heartbeat',
              source: saved.inFlight.source,
              command: hash('agent:heartbeat'),
              signals: ['worker'],
            },
            true,
            now(),
          )
          delete saved.inFlight
        }
        update(saved)
        if (JSON.stringify(saved) !== before) await writeJson(file(local), saved)
      })
    } catch {
      console.warn('Could not record guest health. Check local Sky storage.')
    }
  }
  return {
    async watching() {
      return new Map(
        (await read(local)).failures.flatMap((item) =>
          Object.entries(item.affected ?? {}).map(
            ([subject, run]) => [subject, { run, kind: item.problem?.kind, incident: incidentId(item) }] as const,
          ),
        ),
      )
    },
    /** Compare actual run IDs, never count polls. Retirement or a deleted assignment is
     * not proof that a repair worked. Require a successful follow-up on each affected job. */
    async assignments(samples: AssignmentObservation[]) {
      await change((s) => {
        const at = now()
        const bySubject = new Map(samples.map((sample) => [sample.subject, sample]))
        s.failures = s.failures.filter((item) => {
          if (!item.affected) return true
          for (const [subject, run] of Object.entries(item.affected)) {
            const sample = bySubject.get(subject)
            if (sample?.issue?.signature === item.command || sample?.pending) continue
            if (sample?.retryOf && sample.retryOf !== run) continue
            // Count the inconclusive retry once. Keep watching the original failure
            // so a later real result can still settle this incident.
            if (sample?.unproven && sample.retryOf === run) {
              if (!item.unproven) {
                item.unproven = true
                item.attempts++
                item.at = at
              }
              continue
            }
            const terminal = item.problem?.kind === 'inline' || item.problem?.kind === 'terminal'
            if (
              !sample?.proof ||
              sample.retryOf !== run ||
              sample.run === run ||
              sample.issue ||
              (terminal && sample.proof !== 'terminal')
            )
              item.incomplete = true
            else item.proofs = [...new Set([...(item.proofs ?? []), sample.proof])]
            delete item.affected[subject]
          }
          if (Object.keys(item.affected).length) return true
          if (!item.incomplete) {
            delete item.unproven
            s.recoveries = [...s.recoveries, { ...item, recoveredAt: at }].slice(-64)
          }
          return false
        })
        for (const { issue, subject, run } of samples) {
          if (!issue) continue
          let entry = s.failures.find((item) => item.affected && item.command === issue.signature)
          if (!entry) {
            entry = {
              component: 'assignment',
              command: issue.signature,
              problem: { kind: issue.kind, model: issue.model },
              firstAt: at,
              at,
              attempts: 0,
              affected: {},
            }
            s.failures.push(entry)
          }
          if (entry.affected![subject] === run) continue
          entry.attempts += entry.affected![subject] ? 1 : issue.attempts
          entry.affected![subject] = run
          entry.at = at
        }
      })
      const incidents = new Map<string, string>()
      for (const item of (await read(local)).failures) {
        for (const subject of Object.keys(item.affected ?? {})) incidents.set(subject, incidentId(item))
      }
      return incidents
    },
    async startDay(day: string, start: () => Promise<void>, started: () => Promise<boolean>) {
      try {
        await start()
        if (!(await started())) throw new Error('The day has no saved start time.')
      } catch (error) {
        await change((s) => observe(s, { component: 'day-start', day, code: errorCode(error) }, true, now()))
        throw error
      }
      await change((s) => observe(s, { component: 'day-start', day }, false, now()))
    },
    // A detached Heartbeat reports its own outcome. Its scheduler pass only acknowledged the wake.
    async beginHeartbeat(name: string) {
      await change((s) => {
        s.inFlight = { source: hash(name), owner: ownerToken() }
      })
    },
    async heartbeat(name: string, failed: boolean | 'deferred', error?: unknown) {
      const signal = heartbeatSignal.safeParse((error as { heartbeatSignal?: unknown } | undefined)?.heartbeatSignal)
      await change((s) => {
        if (s.inFlight?.source === hash(name)) delete s.inFlight
        if (failed === 'deferred') return
        observe(
          s,
          {
            component: 'heartbeat',
            source: hash(name),
            command: hash('agent:heartbeat'),
            ...(failed && { code: errorCode(error), signals: [signal.data ?? 'operation'] }),
          },
          failed,
          now(),
        )
      })
    },
    async automation(job: JobRecord<PassSummary> | null, launchFailed = false) {
      if (!launchFailed && (!job || job.status === 'running')) return
      await change((s) => {
        const at = now()
        const passId = job && hash(job.id)
        if (!launchFailed && s.lastPass === passId) return
        const pass = job?.status === 'complete' ? job.result : undefined
        observe(s, { component: 'automation-worker' }, launchFailed || !pass, at)
        if (pass && s.lastPass !== passId) {
          observe(s, { component: 'automation-config' }, !!pass.stateError || !!pass.charterErrors.length, at)
          // A quiet minute proves nothing about a job that wasn't due. Retire paused or removed jobs.
          const active = new Set([...pass.notDue, ...pass.ran.map((r) => r.name)].map(hash))
          s.failures = s.failures.filter((f) => !f.source || active.has(f.source))
          for (const { name, run, outcome, deferred } of pass.ran) {
            // A retry delay or a handoff to a repair job is not evidence of recovery.
            if (deferred && outcome !== 'failed') continue
            if (retiredProjectCommand(run)) continue
            const component = run === 'agent:heartbeat' ? 'heartbeat' : 'automation'
            const source = hash(name)
            observe(s, { component, source, command: hash(run) }, outcome === 'failed', at)
          }
        }
        // After a status read outage the last result can be older than the incident. Even a healthy
        // worker must be identified so that rereading its result cannot prove a successful retry.
        if (passId) s.lastPass = passId
      })
    },
  }
}
export type OperationalMonitor = ReturnType<typeof operationalMonitor>
