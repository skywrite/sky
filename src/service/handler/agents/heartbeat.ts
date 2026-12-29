import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { AssignmentReport } from '#lib/agents/assignments.ts'
import { heartbeatPlanning } from '#lib/agents/autonomy.ts'
import { heartbeatCommand, heartbeatRevision } from '#lib/agents/heartbeat.ts'
import {
  heartbeatCommandRequest,
  heartbeatReport,
  type CheckSchedule,
  type HeartbeatCommandRequest,
  type HeartbeatReport,
} from '#lib/agents/heartbeatReport.ts'
import { AgentError, type AgentsHost } from '#lib/agents/host.ts'
import { agentKey, selfKey } from '#lib/agents/types.ts'
import { hash } from '#lib/outbox/files.ts'
import type { AgentIdentity } from '#shared/config/types.ts'
import Automation from '#shared/models/Automation/mod.ts'
import { setAutomationStatus } from '#shared/models/Automation/setStatus.ts'
import { dueFiring, parseTrigger, resolveNow } from '#shared/models/Automation/trigger.ts'
import { PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { setupFromCharter } from '../automations/configure.ts'
import type { AutomationsRoutesOptions } from '../automations/mod.ts'
import type { WorkstreamsRoutesOptions } from '../workstreams/mod.ts'
import { readGuestJson, readReport } from './bridge.ts'

const changed = 'Heartbeat changed. Refresh and review its current settings before trying again.'
const result = z.object({
  utc: z.string().max(16),
  clock: z.string().max(16),
  outcome: z.enum(['acted', 'nothing', 'failed']),
  message: z.string().optional(),
})
// Older guests already expose the scheduler ledger. Discard paths, arguments and unrelated jobs.
const ledger = z.object({
  rows: z.array(
    z.object({
      name: z.string(),
      run: z.string(),
      commands: z.array(z.object({ run: z.string() })).optional(),
      trigger: z.string(),
      frame: z.string(),
      due: z.boolean(),
      state: z.enum(['active', 'expired', 'paused']),
      brief: z.string(),
      runs: z.array(result),
      lastRun: result.optional(),
    }),
  ),
  stateError: z.string().optional(),
})
type Row = z.infer<typeof ledger>['rows'][number]
const includes = (row: Row, run: string) => row.commands?.some((c) => c.run === run) ?? row.run === run

// The scheduler compares minute-resolution stamps. A manual check never moves the last scheduled stamp.
export function nextCheck(row: Row, automation?: Automation, now = ZonedDateTime.now()) {
  if (row.state !== 'active' || row.due) return
  const trigger =
    automation?.trigger ??
    (row.frame === 'elapsed' ? parseTrigger({ every: row.trigger.replace(/^every /, '') }) : undefined)
  if (!trigger) return
  let next: ZonedDateTime | undefined
  if (trigger.kind === 'every') {
    if (!row.lastRun) return
    const last = new PlainDateTime(row.lastRun.utc)
    const minutes = Math.ceil(trigger.intervalMs / 60_000)
    const date = last.plainDate.addDays(Math.floor(minutes / 1440)).ymd
    const time = new PlainDateTime({ date, time: last.time }).addHours((minutes % 1440) / 60).normalize()
    next = new ZonedDateTime(time, 'UTC')
  } else {
    // Use the scheduler's own day-pattern and extended-hour checks. Never guess a date beyond the horizon.
    const clock = resolveNow(trigger, now)
    const lastRun = row.lastRun ? new PlainDateTime(row.lastRun.clock) : undefined
    const times = [
      ...new Set(
        trigger.times.map((t) => String(t.hour % 24).padStart(2, '0') + ':' + String(t.minute).padStart(2, '0')),
      ),
    ].sort()
    for (let day = 0; day < 367 && !next; day++) {
      const date = clock.plainDate.addDays(day).ymd
      for (const time of times) {
        if (day === 0 && time <= clock.time) continue
        const candidate = new PlainDateTime({ date, time })
        if (dueFiring(trigger, { now: candidate, lastRun })) {
          next = new ZonedDateTime(candidate, trigger.zone ?? now.timezone)
          break
        }
      }
    }
  }
  if (!next || (automation?.until && next.inTimeZone(now.timezone).normalize().date > automation.until.ymd)) return
  return next.toUTC().normalize().plainDateTime.toString()
}

function schedule(row: Row, automation?: Automation): CheckSchedule {
  const runs = row.runs.length ? row.runs : row.lastRun ? [row.lastRun] : []
  return {
    name: row.name,
    state: row.state,
    trigger: row.trigger,
    frame: row.frame,
    due: row.due,
    nextUTC: nextCheck(row, automation),
    runs: runs.slice(0, 50).map(({ utc, outcome, message }) => ({ utc, outcome, message: message?.slice(0, 1200) })),
  }
}

function summarize(
  agent: string,
  data: Pick<z.infer<typeof ledger>, 'rows' | 'stateError'>,
  name?: string,
  automation?: Automation,
): HeartbeatReport {
  const row = data.rows.find((r) => (!name || r.name === name) && includes(r, heartbeatCommand))
  return {
    agent,
    protocol: 1,
    heartbeat: row
      ? {
          ...schedule(row, automation),
          brief: row.brief.slice(0, 16000),
          until: automation?.until?.ymd,
          grouped: (automation?.commands.length ?? row.commands?.length ?? 1) !== 1,
        }
      : undefined,
    warning: data.stateError
      ? 'The run history could not be read. Check Automations in the agent’s notebook.'
      : undefined,
  }
}

async function inGuest(
  agent: string,
  identity: AgentIdentity,
  host: AgentsHost,
  projects: WorkstreamsRoutesOptions,
  automations: AutomationsRoutesOptions,
  input?: HeartbeatCommandRequest,
): Promise<HeartbeatReport> {
  const job = await host.heartbeat?.()
  const contents = job && (await automations.readCharter?.(job.name))
  const automation = job && contents ? Automation.fromMarkdown(contents, job.name) : undefined
  // Default files may be identical across agents. A control applies only to this agent and file.
  const revision = contents ? hash(JSON.stringify([agent, job?.name, contents])) : undefined
  const single = automation?.commands.length === 1 && automation.run === heartbeatCommand
  if (automation && heartbeatRevision(automation) !== job?.revision) throw new AgentError(changed)
  if (input) {
    if (!single || !contents || input.name !== job?.name || input.revision !== revision) throw new AgentError(changed)
    if (input.action === 'run') {
      const run = await automations.runNow(input.name, hash(contents))
      if (!run) throw new AgentError(changed)
      const report = await inGuest(agent, identity, host, projects, automations)
      return { ...report, manual: { outcome: run.outcome, message: run.message?.slice(0, 1200) } }
    }
    let updated: string
    if (input.action === 'status') updated = setAutomationStatus(contents, input.status)
    else {
      const setup = setupFromCharter(input.name, contents)
      setup.brief = input.brief
      if (input.schedule?.kind === 'every') {
        setup.every = input.schedule.interval
        delete setup.at
        delete setup.tz
      } else if (input.schedule?.kind === 'daily') {
        delete setup.every
        setup.at = [input.schedule.time]
      }
      try {
        updated = (await automations.preview({ ...setup, template: contents })).contents
      } catch (e) {
        throw new AgentError(e instanceof Error ? e.message : 'Check the Heartbeat schedule and instructions.')
      }
    }
    const parsed = Automation.fromMarkdown(updated, input.name)
    if (
      parsed.commands.length !== 1 ||
      parsed.run !== heartbeatCommand ||
      JSON.stringify(parsed.commands) !== JSON.stringify(automation.commands)
    )
      throw new AgentError(changed)
    const saved = await automations.save(input.name, updated, undefined, hash(contents))
    if (saved.kind !== 'saved') throw new AgentError(saved.kind === 'invalid' ? saved.message : changed)
    return inGuest(agent, identity, host, projects, automations)
  }
  const status = await automations.status()
  const report = summarize(agent, status, job?.name, automation)
  if (!job || !report.heartbeat) {
    if (status.charterErrors.length) report.warning = 'An automation could not be read. Check the files in Automations.'
    return report
  }
  if (single) report.heartbeat.revision = revision
  report.warning ??= await projects.store.requestReviews
    ?.warning()
    .catch(() => 'Could not read the last question review.')
  try {
    report.planning = await heartbeatPlanning(projects.store, identity, job)
  } catch {
    report.warning ??= 'Planning details are unavailable. Check the agent’s About Me and Heartbeat settings.'
  }
  return report
}

async function fromOwner(host: AgentsHost, key: string, input?: HeartbeatCommandRequest) {
  host.requireOwner()
  const port = await host.assignmentPort(key)
  const base = 'http://127.0.0.1:' + port
  const url = base + '/agents/_api/' + selfKey
  const options = { redirect: 'error', signal: AbortSignal.timeout(12000) } as const
  const response = await fetch(url + '/heartbeat', options)
  if (response.status === 404 && !input) {
    await readReport(await fetch(url + '/assignments?check=1', options), key, AssignmentReport, 4096)
    const data = ledger.parse(await readGuestJson(await fetch(base + '/automations/_api/status', options), 2_000_000))
    return { ...summarize(key, data), legacy: true }
  }
  const snapshot = await readReport(response, key, heartbeatReport, 256_000)
  if (!input) return snapshot
  if (snapshot.heartbeat?.revision !== input.revision || snapshot.heartbeat.name !== input.name)
    throw new AgentError(changed)
  const result = await fetch(url + '/heartbeat', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(input.action === 'run' ? 120000 : 15000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  return readReport(result, key, heartbeatReport, 256_000)
}

export function heartbeatRoutes(
  host: AgentsHost,
  projects?: WorkstreamsRoutesOptions,
  automations?: AutomationsRoutesOptions,
) {
  const app = new Hono()
  app.on(['GET', 'POST'], '/:key/heartbeat', bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    c.header('Cache-Control', 'private, no-store')
    const key = c.req.param('key')
    const identity = host.identity()
    if ((key === selfKey) !== !!identity) return c.notFound()
    let input: HeartbeatCommandRequest | undefined
    if (c.req.method === 'POST') {
      const origin = c.req.header('Origin')
      if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
        return c.json({ message: 'Open Heartbeat in Sky to make this change.' }, 403)
      if (!c.req.header('Content-Type')?.startsWith('application/json'))
        return c.json({ message: 'Expected JSON.' }, 415)
      const parsed = heartbeatCommandRequest.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success)
        return c.json({ message: 'Check the schedule and enter 1 to 8,000 characters of instructions.' }, 400)
      input = parsed.data
    }
    if (!identity) {
      try {
        return c.json(heartbeatReport.parse(await fromOwner(host, key, input)))
      } catch (e) {
        if (e instanceof AgentError) throw e
        return c.json(
          {
            message: input
              ? 'Could not confirm the change. Refresh Heartbeat before trying again.'
              : 'Could not read Heartbeat. Check the agent connection and refresh.',
          },
          503,
        )
      }
    }
    if (!projects || !automations || !host.heartbeat) return c.notFound()
    return c.json(
      heartbeatReport.parse(
        await inGuest(identity.folder ?? agentKey(identity.name), identity, host, projects, automations, input),
      ),
    )
  })
  return app
}
