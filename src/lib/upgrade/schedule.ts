import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import process from 'node:process'
import { missing, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { getDarwinIdleMs } from '#lib/sys/idle.ts'
import fetchNow from '#shared/nbfs/fetchNow.ts'
import readDay from '#shared/nbfs/readDay.ts'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { FirmwareDeferred, FirmwareWaitingForCI, flashCode } from './bootstrap.ts'
import { CIError, selectGate, type CIGate } from './ci.ts'
import { connected, connectivity, disconnected, intervalMs } from './connectivity.ts'
import { discover, pinned, recheck, type Range } from './discovery.ts'
import { Deferred, execute, green, production, WaitingForCI, type EngineTools } from './engine.ts'
import { assertIdle, Busy, participants, paused } from './gate.ts'
import { remoteHead, RemoteHeadError, revision } from './git.ts'
import { guestBinary } from './guestBun.ts'
import { fingerprint, NotebookChanged, scan } from './notebook.ts'
import type { UpgradePlan } from './plan.ts'
import { prepareBootstrap } from './safety.ts'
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
  connectionChecks?: number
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

/** Spawn the newly installed build’s tick.ts --migrate so post-boot migrations always execute new code. */
export async function spawnNewMigration(install: Installation, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const guestBun = guestBinary(install.home)
  const runtime = install.headless && existsSync(guestBun) ? guestBun : process.execPath
  const child = spawn(runtime, ['--env-file=.env', 'run', 'lib/upgrade/tick.ts', '--migrate'], {
    cwd: path.join(install.code, 'src'),
    env: { ...process.env, SKY_CODE_DIR: install.code, SKY_DIR: install.notebook },
    stdio: 'ignore',
  })
  const abort = () => {
    child.kill()
  }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (code) =>
        code === 0 ? resolve() : reject(new Error('Post-update notebook migration failed. See sky upgrade:status.')),
      )
    })
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}

export interface SchedulerTools extends EngineTools {
  time: Clock
  remote: typeof remoteHead
  check: typeof discover
  /** Runs after Stage 1 switches HEAD when migrations are enabled, so the newly installed code migrates the notebook. */
  handoff?: (install: Installation, signal?: AbortSignal) => Promise<void>
}
export const schedulerTools: SchedulerTools = {
  ...production,
  time: schedulerClock,
  remote: remoteHead,
  check: discover,
}

async function currentReview(install: Installation, saved: Pending | null, tools: SchedulerTools) {
  if (tools.migrator || (!saved?.plan && !saved?.reviewHold)) return saved
  const { reviewKey } = await import('./review.ts')
  return saved.reviewKey === (await reviewKey(install)) ? saved : null
}

async function runStageTwoMigration(
  install: Installation,
  settings: UpdatePolicy,
  gate: CIGate,
  range: Range,
  saved: Pending | null,
  tools: SchedulerTools,
  authorize: () => Promise<void>,
  signal: AbortSignal,
  tell: Report,
) {
  const file = pendingPath(install)
  const { target } = range
  const [{ createPlan, readPlan }, review] = await Promise.all([import('./plan.ts'), import('./review.ts')])
  const { IncompleteReview, MissingReviewKey } = review
  const guest = tools.migrator ? undefined : await review.guestReviewHarness(install)
  let pending: Pending = {
    target,
    range,
    scope: 'notebook',
    gate,
    plan: sameRange(saved?.range, range) ? saved?.plan : undefined,
    reviewKey: saved?.reviewKey,
  }
  const cached = pending.plan ? await readPlan(install, pending.plan).catch(() => null) : null
  let plan: UpgradePlan | null = cached && sameRange(cached.range, range) ? cached : null
  // Only ask the harness again for a blocked decision if the notebook changed.
  if (
    plan?.assessment.decisions.length &&
    plan.before !== fingerprint(await scan(install.notebook, undefined, signal))
  ) {
    plan = null
    pending.plan = undefined
  }
  let runUrl: string | undefined
  const checks = sameRange(saved?.range, range) ? (saved?.connectionChecks ?? 0) : 0
  const waitForConnection = async () => {
    // Count actual checks, not time spent asleep. A later build can still install on the next poll.
    await writeJson(file, { ...pending, connectionChecks: checks + 1 })
    const persistent = checks >= 15
    await tell(
      persistent ? 'blocked' : 'deferred',
      persistent
        ? 'The app is installed. Notebook review is waiting for model access. Check the agent’s AI & Shared Models settings on the Mac. Sky will retry automatically.'
        : 'The app is installed. Waiting for the agent’s model connection to review the notebook.',
      target,
      undefined,
      { gate, runUrl, failure: 'review-connection' },
    )
  }
  for (let attempt = 0; ; attempt++) {
    try {
      if (!plan) {
        await authorize()
        if (guest && !(await review.guestReviewConnected(install, guest))) return waitForConnection()
        await tell('checking', `Checking CI gate ${gate} in GitHub Actions.`, target, undefined, {
          gate,
          runUrl: undefined,
        })
        const ci = await green(install, target, tools, gate, signal)
        runUrl = ci.runUrl
        if (!tools.migrator) pending.reviewKey = await review.reviewKey(install)
        if (checks)
          await tell('checked', 'The agent’s model connection is available again.', target, undefined, { gate })
        await tell('planning', 'Reviewing source changes and preparing any notebook migrations.', target, undefined, {
          gate,
          runUrl: ci.runUrl,
        })
        try {
          plan = await createPlan(install, range, tools.migrator, signal)
        } catch (error) {
          if (guest && !signal.aborted && (await review.connectionInterrupted(error))) return waitForConnection()
          throw error
        }
        pending.plan = plan.id
        await writeJson(file, pending)
      }
      if (plan.assessment.decisions.length) {
        await writeJson(file, { ...pending, retryAt: tools.time.now().epochMilliseconds + 15 * intervalMs })
        await tell('blocked', plan.assessment.decisions.join(' '), target, plan.id)
        return
      }
      await execute(install, plan, { automatic: true, gate, authorize, signal }, tell, tools)
      await writeJson(file, { target, current: true, scope: 'notebook', gate })
      return
    } catch (error) {
      if ((error instanceof IncompleteReview || error instanceof MissingReviewKey) && !signal.aborted) {
        // Keep polling Git without repeating an unresolved review. A missing
        // connection can be detected locally before repeating CI or staging.
        const missingKey = error instanceof MissingReviewKey
        await writeJson(file, { ...pending, reviewHold: missingKey ? 'missing-key' : 'incomplete' })
        const retry =
          settings.mode === 'autonomous' && !missingKey ? ' Automatic review will resume on the next push.' : ''
        await tell('blocked', error.message + retry, target, undefined, { gate, runUrl })
        return
      }
      if (error instanceof NotebookChanged) {
        plan = null
        pending = { target, range, scope: 'notebook', gate }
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

async function pendingAttempt(
  install: Installation,
  settings: UpdatePolicy,
  gate: CIGate,
  tools: SchedulerTools,
  remote: string | null,
  authorize: () => Promise<void>,
  signal: AbortSignal,
  tell: Report,
): Promise<{ handoffMigrate: boolean }> {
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
  const scope = settings.migrate ? 'notebook' : 'app'
  const previous = await readJson<Pending>(file)
  let saved = previous?.scope === scope ? previous : null
  if (settings.migrate && (!remote || saved?.target === remote)) saved = await currentReview(install, saved, tools)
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
  const head = (await revision(install.code, 'HEAD'))?.sha ?? null
  const currentCheckpoint = await checkpoint(install)
  // Discovery stays on its minute cadence. Do not repeatedly pay for an unavailable model,
  // rescan an ambiguous notebook, or exhaust the CI quota on a failing build.
  if (pending?.retryAt && pending.retryAt > now) {
    await confirmed(pending.target)
    return { handoffMigrate: false }
  }
  if (pending?.current && (!settings.migrate || currentCheckpoint === remote) && head === remote) {
    await confirmed(pending.target, true)
    return { handoffMigrate: false }
  }
  const held = await readJson<{ target: string }>(path.join(install.state, 'restored.json'))
  if (remote && held?.target === remote) {
    await connected(install, now)
    await tell('blocked', 'This build was rolled back. Waiting for a new build or a manual upgrade.', remote)
    return { handoffMigrate: false }
  }
  if (pending?.rehearsed) {
    const active = await participants(install.root)
    if (active.some((entry) => entry.kind !== 'service')) {
      await confirmed(pending.target)
      assertIdle(active)
    }
  }
  let range = pending?.range
  // A review hold only pauses Stage 2 migration on the ALREADY installed commit.
  // A newer remote commit (head !== remote) always bypasses reviewHold so Stage 1 flashes new code immediately.
  if (
    pending?.reviewHold &&
    range &&
    head === range.target &&
    currentCheckpoint === range.lastMigratedHead &&
    head === range.buildHead
  ) {
    const holdActive =
      pending.reviewHold === 'incomplete' || (await (await import('./review.ts')).missingReviewKey()) !== null
    if (holdActive) {
      await confirmed(pending.target)
      return { handoffMigrate: false }
    }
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
      return { handoffMigrate: false }
    }
    range = pinned(checked)
    if (held?.target === range.target) {
      await tell('blocked', 'This build was rolled back. Waiting for a new build or a manual upgrade.', range.target)
      return { handoffMigrate: false }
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
      return { handoffMigrate: false }
    }
    await writeJson(file, pending)
  } else await confirmed(range.target)

  // STAGE 1: FIRMWARE CODE UPDATE FIRST.
  // Never run AI or notebook migrations before downloading and switching to the new build.
  if (range.buildHead !== range.target) {
    try {
      await flashCode(
        install,
        range,
        { automatic: true, gate, migratePending: settings.migrate, authorize, signal },
        tell,
        tools,
      )
      await prepareBootstrap(install.root).catch(() => {})
      const needsMigrate = settings.migrate && (await checkpoint(install)) !== range.target
      if (needsMigrate) {
        await writeJson(file, {
          target: range.target,
          range: { ...range, buildHead: range.target },
          scope: 'notebook',
          gate,
        })
        return { handoffMigrate: true }
      }
      await writeJson(file, { target: range.target, current: true, scope, gate })
      return { handoffMigrate: false }
    } catch (error) {
      if (error instanceof FirmwareWaitingForCI) {
        const waitingForCI = (pending.waitingForCI ?? 0) + 1
        const minutes = waitingForCI < 5 ? 1 : 5
        await writeJson(file, {
          ...pending,
          waitingForCI,
          retryAt: tools.time.now().epochMilliseconds + minutes * intervalMs,
        })
        throw new WaitingForCI(error.result)
      }
      if (error instanceof FirmwareDeferred)
        throw new Deferred(error.message, { gate: error.gate, runUrl: error.runUrl })
      if (error instanceof Busy) await writeJson(file, { ...pending, rehearsed: true })
      else if (!signal.aborted && !(error instanceof Deferred)) {
        const backoff =
          error instanceof CIError && error.retryAfterMs !== undefined
            ? Math.min(Math.max(error.retryAfterMs, intervalMs), 60 * intervalMs)
            : 15 * intervalMs
        await writeJson(file, { ...pending, retryAt: tools.time.now().epochMilliseconds + backoff })
      }
      throw error
    }
  }

  // STAGE 2: POST-BOOT NOTEBOOK MIGRATION (already running the new build!).
  if (settings.migrate && (await checkpoint(install)) !== range.target) {
    await runStageTwoMigration(install, settings, gate, range, saved, tools, authorize, signal, tell)
  }
  return { handoffMigrate: false }
}

function makeAuthorization(
  install: Installation,
  settings: UpdatePolicy,
  gate: CIGate,
  tools: SchedulerTools,
  night?: string,
) {
  return async (signal: AbortSignal) => {
    signal.throwIfAborted()
    const current = await policy(install)
    if (
      current.mode !== settings.mode ||
      current.migrate !== settings.migrate ||
      selectGate({ automatic: true, mode: current.mode, headless: install.headless }) !== gate
    )
      throw new Deferred('Automatic update settings changed.', { gate })
    if (settings.mode === 'personal' && night && (await eligibleNight(install, tools.time)) !== night) {
      throw new Deferred('Overnight update deferred until the next quiet night.', { gate })
    }
  }
}

/**
 * Stage 2 entry point: runs notebook migration inside the already-installed build (`HEAD === target`).
 * Invoked by `tick.ts --migrate` immediately after Stage 1 flashes a new build, so the NEW build’s
 * migrator always runs instead of the old build’s.
 */
export async function migrateInstalled(install: Installation, tools: SchedulerTools = schedulerTools) {
  const settings = await policy(install)
  if (settings.mode === 'off' || !settings.migrate || paused(install.root)) return
  const head = (await revision(install.code, 'HEAD'))?.sha ?? null
  const cp = await checkpoint(install)
  if (!head || cp === head) return
  const gate = selectGate({ automatic: true, mode: settings.mode, headless: install.headless })
  const night = settings.mode === 'personal' ? (nightFor(tools.time.now()) ?? undefined) : undefined
  const controller = new AbortController()
  const { signal } = controller
  const checkAuth = makeAuthorization(install, settings, gate, tools, night)
  const authorize = () => checkAuth(signal)
  const monitor = setInterval(() => void authorize().catch((error) => controller.abort(error)), 5000)
  try {
    await prepareBootstrap(install.root).catch(() => {})
    await exclusive(install, async (tell) => {
      try {
        await authorize()
        const range: Range = { buildHead: head, lastMigratedHead: cp, target: head }
        await recheck(install, range)
        const previous = await readJson<Pending>(pendingPath(install))
        const saved =
          previous?.scope === 'notebook' && previous.target === head
            ? await currentReview(install, previous, tools)
            : null
        await runStageTwoMigration(install, settings, gate, range, saved, tools, authorize, signal, tell)
      } catch (error) {
        const reason = signal.aborted ? signal.reason : error
        if (reason instanceof Deferred || reason instanceof Busy) {
          const target = reason instanceof WaitingForCI ? reason.result.target : undefined
          const meta =
            reason instanceof WaitingForCI
              ? { gate: reason.result.gate, runUrl: reason.result.runUrl }
              : reason instanceof Deferred
                ? { gate: reason.gate ?? gate, runUrl: reason.runUrl }
                : { gate }
          await tell('deferred', reason.message, target, undefined, {
            ...meta,
            waitingForApp: reason instanceof Busy && !!reason.appTitle,
          })
        } else throw error
      }
    })
  } finally {
    clearInterval(monitor)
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
  const checkAuth = makeAuthorization(install, settings, gate, tools, slot.night)
  const authorize = () => checkAuth(signal)
  const monitor = setInterval(() => void authorize().catch((error) => controller.abort(error)), 5000)
  let handoffMigrate = false
  try {
    await exclusive(install, async (tell) => {
      const started = timestamp(tools.time)
      try {
        await authorize()
        const remote = settings.mode === 'autonomous' ? await tools.remote(install.code, signal) : null
        const outcome = await pendingAttempt(install, settings, gate, tools, remote, authorize, signal, tell)
        handoffMigrate = outcome.handoffMigrate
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
          await tell('deferred', reason.message, target, undefined, {
            ...meta,
            waitingForApp: reason instanceof Busy && !!reason.appTitle,
          })
        } else throw error
      }
    })
  } finally {
    clearInterval(monitor)
  }
  // Release upgrade-lock before handing off to the newly installed build’s migrator.
  if (handoffMigrate) {
    if (tools.handoff) {
      await tools.handoff(install, signal)
    } else if (tools === schedulerTools) {
      await spawnNewMigration(install, signal)
    } else {
      await migrateInstalled(install, tools)
    }
  }
}
