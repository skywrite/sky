import * as path from 'node:path'
import { managedGuest } from '#lib/agents/managedGuest.ts'
import { missing, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { getDarwinIdleMs } from '#lib/sys/idle.ts'
import fetchNow from '#shared/nbfs/fetchNow.ts'
import readDay from '#shared/nbfs/readDay.ts'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { CIError, selectGate, type CIGate } from './ci.ts'
import { connected, connectivity, disconnected, intervalMs } from './connectivity.ts'
import { discover, pinned, recheck, type Range } from './discovery.ts'
import { Deferred, execute, green, production, WaitingForCI, type EngineTools } from './engine.ts'
import { Busy, participants, paused } from './gate.ts'
import { remoteHead, RemoteHeadError, revision } from './git.ts'
import { fingerprint, NotebookChanged, scan } from './notebook.ts'
import { createPlan, readPlan, type UpgradePlan } from './plan.ts'
import { IncompleteReview, MissingReviewKey, missingReviewKey, reviewKey } from './review.ts'
import { checkpoint, nowMs, policy, type Installation, type UpdatePolicy } from './state.ts'
import { exclusive, remoteCheckFailed, updateProblem, type Report } from './status.ts'

export { intervalMs }
const restMs = 3 * 3_600_000
const activityPath = (install: Installation) => path.join(install.state, 'activity.json')

export async function interaction(install: Installation, at = nowMs()) {
  await writeJson(activityPath(install), { at })
}

export function nightFor(now: ZonedDateTime) {
  const hour = Number(now.time.split(':')[0])
  const day = now.plainDateTime.plainDate
  return hour >= 22 ? day.addDays(1).ymd : hour < 4 ? day.ymd : null
}

interface Clock {
  now: () => ZonedDateTime
  nowMs?: () => number
  idle: () => Promise<number | null>
  started: (now: ZonedDateTime, install: Installation) => Promise<PlainDate | null>
}
export const clock: Clock = {
  now: () => ZonedDateTime.now(),
  idle: getDarwinIdleMs,
  started: async (now, install) => {
    const timeDir = path.join(install.notebook, 'time')
    const date = now.plainDateTime.plainDate
    // fetchNow normally walks past unreadable days. A malformed current file
    // cannot establish that the person has yet to start today.
    const today = await readDay(date, timeDir).catch((error: unknown) => {
      if (missing(error)) return null
      throw error
    })
    if (today?.yamlError) return null
    if (today?.started) return date
    return (await fetchNow({ now, timeDir, headless: false })).plainDateTime.plainDate
  },
}

// Notebook dates have minute precision. The retry deadlines need a real instant.
const schedulerClock: Clock = { ...clock, nowMs }
const timestamp = (time: Clock) => time.nowMs?.() ?? time.now().epochMilliseconds

export async function eligibleNight(install: Installation, time: Clock = clock) {
  const now = time.now()
  const night = nightFor(now)
  if (!night) return null
  const idle = await time.idle()
  if (idle === null || !Number.isFinite(idle) || idle <= restMs) return null
  const last = await readJson<{ at: number }>(activityPath(install))
  if (last && (!Number.isSafeInteger(last.at) || now.epochMilliseconds - last.at <= restMs)) return null
  const started = await time.started(now, install).catch(() => null)
  return started && PlainDate.compare(started, now.plainDateTime.plainDate) < 0 ? night : null
}

interface Poll {
  minute?: number
  night?: string
  retry?: number
}
interface Pending {
  target: string
  range?: Range
  plan?: string
  rehearsed?: boolean
  current?: boolean
  retryAt?: number
  reviewHold?: 'incomplete' | 'missing-key'
  reviewKey?: string
  waitingForCI?: number
  scope: 'app' | 'notebook'
  gate?: CIGate
}

function sameRange(saved: Range | undefined, range: Range) {
  return (
    saved?.target === range.target &&
    saved.buildHead === range.buildHead &&
    saved.lastMigratedHead === range.lastMigratedHead &&
    saved.reviewFrom === range.reviewFrom
  )
}

const pendingPath = (install: Installation) => path.join(install.state, 'pending.json')
const pollPath = (install: Installation) => path.join(install.state, 'poll.json')

/** The supervisor can skip spawning a new runtime for a sleeping or already
 * checked installation. Only the updater can claim this slot, under the lock. */
export async function nextPoll(
  install: Installation,
  settings: UpdatePolicy,
  time: Clock = schedulerClock,
): Promise<Poll | null> {
  if (settings.mode === 'off' || paused(install.root)) return null
  const night = nightFor(time.now())
  if (settings.mode === 'personal' && !night) return null
  const [previous, connection] = await Promise.all([readJson<Poll>(pollPath(install)), connectivity(install)])
  const now = timestamp(time)
  const retry = connection?.retryAt
  // A retry can fall in the same minute as its predecessor. Both supervisors
  // must claim the same deadline, and neither can bypass the overnight rules.
  if (retry && retry > now && now >= (connection.lastFailure?.at ?? 0)) return null
  const due = retry !== undefined && previous?.retry !== retry
  if (settings.mode === 'personal') {
    if (!night || (!due && previous?.night === night) || (await eligibleNight(install, time)) !== night) return null
    return { ...previous, night, ...(due && { retry }) }
  }
  const minute = Math.floor(now / intervalMs)
  return !due && previous?.minute === minute ? null : { ...previous, minute, ...(due && { retry }) }
}

async function claim(install: Installation, settings: UpdatePolicy, time: Clock): Promise<Poll | null> {
  return withProcessLock(path.join(install.root, 'poll-lock'), async () => {
    const next = await nextPoll(install, settings, time)
    if (next) await writeJson(pollPath(install), next)
    return next
  })
}

export interface SchedulerTools extends EngineTools {
  time: Clock
  remote: typeof remoteHead
  check: typeof discover
}
export const schedulerTools: SchedulerTools = {
  ...production,
  time: schedulerClock,
  remote: remoteHead,
  check: discover,
}

async function pendingAttempt(
  install: Installation,
  settings: UpdatePolicy,
  gate: CIGate,
  tools: SchedulerTools,
  remote: string | null,
  authorize: () => Promise<void>,
  signal: AbortSignal,
  tell: Report,
) {
  const file = pendingPath(install)
  const tellCurrent = (target: string) =>
    tell('current', settings.migrate ? 'Sky and this notebook are up to date.' : 'Sky is up to date.', target)
  const confirmed = async (target: string, current = false) => {
    signal.throwIfAborted()
    await connected(install, timestamp(tools.time))
    if (remoteCheckFailed(await updateProblem(install))) {
      if (current) await tellCurrent(target)
      else await tell('checked', 'Sky can reach origin/main again.', target)
    }
  }
  // Older schedulers could cache failed reviews even with migrate=false. Never
  // carry their plan, retry timer or review hold into an app-only update.
  const scope = settings.migrate ? 'notebook' : 'app'
  const previous = await readJson<Pending>(file)
  let saved = previous?.scope === scope ? previous : null
  // A plan or hold from before Pi was enabled, or from a different model assignment,
  // cannot stand in for an investigation with the current reviewers.
  if (settings.migrate && !tools.model && (saved?.plan || saved?.reviewHold) && saved.reviewKey !== (await reviewKey()))
    saved = null
  let pending = saved && saved.target === remote ? saved : null
  if (pending && pending.gate !== gate) {
    pending = {
      ...pending,
      gate,
      retryAt: undefined,
      reviewHold: undefined,
      waitingForCI: undefined,
      rehearsed: undefined,
    }
  }
  const now = timestamp(tools.time)
  // Discovery stays on its minute cadence. Do not repeatedly pay for an unavailable model,
  // rescan an ambiguous notebook, or exhaust the CI quota on a failing build.
  if (pending?.retryAt && pending.retryAt > now) return confirmed(pending.target)
  if (
    pending?.current &&
    (!settings.migrate || (await checkpoint(install)) === remote) &&
    (await revision(install.code, 'HEAD'))?.sha === remote
  ) {
    return confirmed(pending.target, true)
  }
  const held = await readJson<{ target: string }>(path.join(install.state, 'restored.json'))
  if (remote && held?.target === remote) {
    await connected(install, now)
    await tell('blocked', 'This build was rolled back. Waiting for a new build or a manual upgrade.', remote)
    return
  }
  if (pending?.rehearsed && (await participants(install.root)).some((entry) => entry.kind !== 'service')) {
    await confirmed(pending.target)
    throw new Busy()
  }
  let range = pending?.range
  if (
    pending?.reviewHold &&
    range &&
    (await checkpoint(install)) === range.lastMigratedHead &&
    (await revision(install.code, 'HEAD'))?.sha === range.buildHead
  ) {
    if (pending.reviewHold === 'incomplete' || (await missingReviewKey())) return confirmed(pending.target)
    pending.reviewHold = undefined
  }
  if (range) {
    try {
      await recheck(install, range)
    } catch {
      range = undefined
    }
  }
  if (!range || range.target !== remote || range.reviewFrom !== undefined || !pending) {
    await authorize()
    // A successful lookup alone cannot resolve a failed fetch. Do not publish a
    // checking event for a retry that may need to stay silent.
    const checked = await tools.check(install, signal)
    signal.throwIfAborted()
    if (checked.remoteFailure) throw new RemoteHeadError(checked.remoteFailure, 'fetch')
    if (checked.target) await confirmed(checked.target)
    if (checked.blocked.length) {
      await tell('blocked', checked.blocked.join(' '), checked.target ?? undefined)
      return
    }
    range = pinned(checked)
    if (held?.target === range.target) {
      await tell('blocked', 'This build was rolled back. Waiting for a new build or a manual upgrade.', range.target)
      return
    }
    pending = {
      target: range.target,
      range,
      scope,
      gate,
      plan: settings.migrate && sameRange(saved?.range, range) ? saved?.plan : undefined,
      reviewKey: saved?.reviewKey,
    }
    if (range.buildHead === range.target && (!settings.migrate || !checked.needsReview)) {
      await writeJson(file, { ...pending, current: true })
      await tellCurrent(range.target)
      return
    }
    await writeJson(file, pending)
  } else await confirmed(range.target)
  const { target } = range
  // A missing preview or a stale pointer must never redirect this attempt to
  // another valid plan. Rebuild from the pinned range and recheck CI instead.
  const cached = settings.migrate && pending.plan ? await readPlan(install, pending.plan).catch(() => null) : null
  let plan: UpgradePlan | null = cached && sameRange(cached.range, range) ? cached : null
  // Only ask the model again for a blocked decision if the notebook changed.
  if (
    plan?.assessment.decisions.length &&
    plan.before !== fingerprint(await scan(install.notebook, undefined, signal))
  ) {
    plan = null
    pending.plan = undefined
  }
  let runUrl: string | undefined
  for (let attempt = 0; ; attempt++) {
    try {
      if (settings.migrate && !plan) {
        await authorize()
        // Never send an unverified branch to the configured model automatically.
        await tell('checking', `Checking CI gate ${gate} in GitHub Actions.`, target, undefined, {
          gate,
          runUrl: undefined,
        })
        const ci = await green(install, target, tools, gate, signal)
        runUrl = ci.runUrl
        if (!tools.model) pending.reviewKey = await reviewKey()
        const message =
          !tools.model && managedGuest()
            ? 'Pi is inspecting source changes for Sky’s notebook migration review.'
            : 'Inspecting changes since the last verified notebook build.'
        await tell('planning', message, target, undefined, {
          gate,
          runUrl: ci.runUrl,
        })
        plan = await createPlan(install, range, tools.model, signal)
        pending.plan = plan.id
        await writeJson(file, pending)
      }
      if (plan?.assessment.decisions.length) {
        // Authorization changes invalidate this cache. Revisit unresolved owner decisions
        // periodically so that correcting a collision can unblock the same build.
        await writeJson(file, { ...pending, retryAt: tools.time.now().epochMilliseconds + 15 * intervalMs })
        await tell('blocked', plan.assessment.decisions.join(' '), target, plan.id)
        return
      }
      await execute(install, plan ?? { range }, { automatic: true, gate, authorize, signal }, tell, tools)
      await writeJson(file, { target, current: true, scope, gate })
      return
    } catch (error) {
      if ((error instanceof IncompleteReview || error instanceof MissingReviewKey) && !signal.aborted) {
        // Keep polling Git without repeating an unresolved review. A missing
        // connection can be detected locally before repeating CI or the copy.
        const missing = error instanceof MissingReviewKey
        await writeJson(file, { ...pending, reviewHold: missing ? 'missing-key' : 'incomplete' })
        const retry =
          settings.mode === 'autonomous' && !missing ? ' Automatic review will resume on the next push.' : ''
        await tell('blocked', error.message + retry, target, undefined, { gate, runUrl })
        return
      }
      if (error instanceof NotebookChanged) {
        plan = null
        pending = { target, range, scope, gate }
        await writeJson(file, pending)
        if (!attempt) continue
        throw new Deferred('The notebook is still changing. Sky will review it again at the next check.', { gate })
      }
      if (error instanceof Busy) await writeJson(file, { ...pending, rehearsed: true })
      else if (error instanceof WaitingForCI) {
        const waitingForCI = (pending.waitingForCI ?? 0) + 1
        const minutes = waitingForCI < 5 ? 1 : 5
        await writeJson(file, {
          ...pending,
          waitingForCI,
          retryAt: tools.time.now().epochMilliseconds + minutes * intervalMs,
        })
      } else if (!signal.aborted && !(error instanceof Deferred)) {
        const backoff =
          error instanceof CIError && error.retryAfterMs !== undefined
            ? Math.min(Math.max(error.retryAfterMs, intervalMs), 60 * intervalMs)
            : 15 * intervalMs
        await writeJson(file, { ...pending, retryAt: tools.time.now().epochMilliseconds + backoff })
      }
      throw error
    }
  }
}

/** The service and a standalone watcher may both be running. Only one claims a minute
 * or a night, and every switch uses the same serialized runner as the manual command. */
export async function tick(install: Installation, tools = schedulerTools) {
  const settings = await policy(install)
  if (settings.mode === 'off' || paused(install.root)) return
  const slot = await claim(install, settings, tools.time)
  if (!slot) return
  const gate = selectGate({ automatic: true, mode: settings.mode, headless: install.headless })
  const controller = new AbortController()
  const { signal } = controller
  const authorize = async () => {
    signal.throwIfAborted()
    const current = await policy(install)
    if (
      current.mode !== settings.mode ||
      current.migrate !== settings.migrate ||
      selectGate({ automatic: true, mode: current.mode, headless: install.headless }) !== gate
    )
      throw new Deferred('Automatic update settings changed.', { gate })
    if (settings.mode === 'personal' && (await eligibleNight(install, tools.time)) !== slot.night) {
      throw new Deferred('Overnight update deferred until the next quiet night.', { gate })
    }
  }
  const monitor = setInterval(() => void authorize().catch((error) => controller.abort(error)), 5000)
  try {
    await exclusive(install, async (tell) => {
      const started = timestamp(tools.time)
      try {
        await authorize()
        const remote = settings.mode === 'autonomous' ? await tools.remote(install.code, signal) : null
        await pendingAttempt(install, settings, gate, tools, remote, authorize, signal, tell)
      } catch (error) {
        const reason = signal.aborted ? signal.reason : error
        if (reason instanceof RemoteHeadError) {
          const warn = await disconnected(install, reason, started, timestamp(tools.time))
          if (!warn) return
          // A failed probe must not replace a build or migration problem that
          // still needs attention. Connectivity details remain in upgrade:status.
          const problem = await updateProblem(install)
          if (problem && (!remoteCheckFailed(problem) || problem.message === reason.message)) return
        }
        if (reason instanceof Deferred || reason instanceof Busy) {
          const target = reason instanceof WaitingForCI ? reason.result.target : undefined
          const meta =
            reason instanceof WaitingForCI
              ? { gate: reason.result.gate, runUrl: reason.result.runUrl }
              : reason instanceof Deferred
                ? { gate: reason.gate ?? gate, runUrl: reason.runUrl }
                : { gate }
          await tell('deferred', reason.message, target, undefined, meta)
        } else throw error
      }
    })
  } finally {
    clearInterval(monitor)
  }
}
