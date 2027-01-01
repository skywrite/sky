import * as path from 'node:path'
import process from 'node:process'
import { isProcessAlive, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { getDarwinIdleMs, runExecutable } from '#lib/sys/mod.ts'
import { calendarInstant, Instant, instantNow } from '#universal/dates/nbdt/mod.ts'
import { BEEPER_NOT_RUNNING, BeeperError, beeperInfo } from './client.ts'

/**
 * Keeping Beeper Desktop running for the sync: opening it when it is closed,
 * and restarting it when it is open but stopped answering
 * (docs/2026-12-04-beeper-stopped-answering.md). Neither happens while the Mac
 * sleeps: with the lid closed it wakes for seconds at a time, too briefly to
 * start an app (docs/2026-12-06-beeper-restarts-while-asleep.md). Neither
 * happens until a minute passes without typing or clicking: Beeper takes the
 * keyboard for a moment as it starts. Sky opens it at most every 10 minutes.
 * It restarts it only when it is not the app in front, at most once an hour,
 * and after a restart that did not help, not again for a day.
 */

export const BEEPER_BUNDLE_ID = 'com.automattic.beeper.desktop'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const OPEN_EVERY_MS = 10 * 60_000
const QUIT_WAIT_MS = 20_000
const KILL_WAIT_MS = 5_000
const READY_WAIT_MS = 90_000
/** Beeper installs a waiting update as it quits; a launch during the install can come to nothing. */
const RELAUNCH_AFTER_MS = 15_000
const POLL_MS = 500
/** Opening or restarting waits this long after the last key press or click. */
const IDLE_MS = 60_000

export const BEEPER_RESTARTED = 'Beeper Desktop stopped answering, so Sky restarted it.'
export const BEEPER_OPENED = 'Beeper Desktop was closed, so Sky opened it.'

/** What opening and restarting Beeper need from this Mac; tests stand in for it. */
export interface BeeperAppHost {
  /** Beeper Desktop's process, or null when it is not running */
  pid(): Promise<number | null>
  /** The bundle id of the app in front, when macOS says */
  frontmost(): Promise<string | null>
  /** Whether the Mac is fully awake, not in a maintenance wake with the lid closed */
  awake(): Promise<boolean>
  /** Milliseconds since the last key press, click or pointer move, or null when macOS does not say */
  idleMs(): Promise<number | null>
  stop(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void
  alive(pid: number): boolean
  launch(): Promise<void>
  /** Whether Beeper's local API answers */
  answers(): Promise<boolean>
  sleep(ms: number): Promise<void>
  /** Epoch milliseconds */
  now(): number
}

export type BeeperRestart = { restarted: true } | { restarted: false; reason: string }
/** A refusal's reason is a whole sentence about where Beeper stands. */
export type BeeperOpen = { opened: true } | { opened: false; reason: string }

/** Why Sky should not restart Beeper now, or null when it may. Instants are ISO text. */
export function restartRefusal(lastRestart: string | undefined, lastFinished: string | undefined, nowMs: number) {
  if (!lastRestart) return null
  const restartMs = calendarInstant(lastRestart)
  if (nowMs - restartMs < HOUR_MS) return 'Sky restarted it less than an hour ago.'
  const helped = lastFinished !== undefined && calendarInstant(lastFinished) > restartMs
  if (!helped && nowMs - restartMs < DAY_MS)
    return 'Restarting it earlier did not help, so Sky waits a day before trying again. Quit and reopen Beeper Desktop to clear it sooner.'
  return null
}

/** This Mac, as opening and restarting Beeper see it; `run` is replaceable for tests. */
export function macHost(run: typeof runExecutable = runExecutable): BeeperAppHost {
  const lsappinfo = (args: string[]) => run('/usr/bin/lsappinfo', args, { timeout: 5000 })
  return {
    async pid() {
      const pid = Number(
        (await lsappinfo(['info', '-only', 'pid', '-app', BEEPER_BUNDLE_ID])).stdout.match(/pid\s*=\s*(\d+)/)?.[1],
      )
      // macOS can list Beeper for minutes after it quit, with no bundle and the old pid: only a live pid counts.
      return Number.isSafeInteger(pid) && pid > 0 && isProcessAlive(pid) ? pid : null
    },
    async frontmost() {
      const front = (await lsappinfo(['front'])).stdout.trim()
      if (!front) return null
      return (await lsappinfo(['info', '-only', 'bundleid', front])).stdout.match(/bundleID="([^"]*)"/i)?.[1] ?? null
    },
    async awake() {
      // A maintenance wake with the lid closed runs without graphics; only a full wake lists Graphics.
      const state = (await run('/usr/bin/pmset', ['-g', 'systemstate'], { timeout: 5000 })).stdout
      const capabilities = state.match(/Capabilities are:([^\n]*)/)?.[1]
      return capabilities === undefined || /\bGraphics\b/.test(capabilities)
    },
    idleMs: getDarwinIdleMs,
    stop(pid, signal) {
      try {
        // Beeper is an Electron app: SIGTERM quits it the way Quit in its menu does.
        process.kill(pid, signal)
      } catch {
        // Already gone
      }
    },
    alive: isProcessAlive,
    async launch() {
      // -g -j: behind the app in use, windows hidden. Beeper still makes itself the front app for a
      // moment as it starts. A launch that fails shows up as no process.
      await run('/usr/bin/open', ['-g', '-j', '-b', BEEPER_BUNDLE_ID], { timeout: 15000 })
    },
    answers: async () => (await beeperInfo({ timeoutMs: 3000 })) !== null,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => calendarInstant(instantNow()),
  }
}

/** No key press or click for a minute; unknown counts as yes, so a Mac that will not say still gets Beeper back. */
async function personIdle(host: BeeperAppHost): Promise<boolean> {
  const idle = await host.idleMs()
  return idle === null || idle >= IDLE_MS
}

async function waitUntil(host: BeeperAppHost, done: () => boolean, ms: number): Promise<boolean> {
  const start = host.now()
  while (!done()) {
    if (host.now() - start >= ms) return false
    await host.sleep(POLL_MS)
  }
  return true
}

/** Launch Beeper and wait for its API: 'answering', 'silent' (its process runs but does not answer) or 'gone'. */
async function launchAndWait(host: BeeperAppHost): Promise<'answering' | 'silent' | 'gone'> {
  await host.launch()
  const start = host.now()
  let relaunched = false
  while (host.now() - start < READY_WAIT_MS) {
    if (await host.answers()) return 'answering'
    if (!relaunched && host.now() - start >= RELAUNCH_AFTER_MS && (await host.pid()) === null) {
      relaunched = true
      await host.launch()
    }
    await host.sleep(POLL_MS)
  }
  return (await host.pid()) === null ? 'gone' : 'silent'
}

/**
 * Quit Beeper Desktop and open it again, then wait until its API answers.
 * `lastFinished` is when a sync last finished (the sync state's `lastRun.at`):
 * a sync finishing after the last restart is how Sky knows that restart helped.
 */
export async function restartStuckBeeper(options: {
  stateDir: string
  lastFinished?: string
  host?: BeeperAppHost
}): Promise<BeeperRestart> {
  if (!options.host && process.platform !== 'darwin')
    return { restarted: false, reason: 'Sky restarts Beeper Desktop only on a Mac.' }
  const host = options.host ?? macHost()
  const file = path.join(options.stateDir, 'beeper', 'restart.json')
  return withProcessLock(`${file}.lock`, async (): Promise<BeeperRestart> => {
    const last = (await readJson<{ at?: string }>(file))?.at
    const refusal = restartRefusal(last, options.lastFinished, host.now())
    if (refusal) return { restarted: false, reason: refusal }
    const pid = await host.pid()
    if (pid === null) return { restarted: false, reason: 'Beeper Desktop is not running.' }
    if (!(await host.awake())) return { restarted: false, reason: 'The Mac is asleep, so Sky waits until it is awake.' }
    if (!(await personIdle(host)))
      return {
        restarted: false,
        reason: 'Sky restarts it after a minute without typing or clicking, so it does not take your keyboard.',
      }
    if ((await host.frontmost()) === BEEPER_BUNDLE_ID)
      return { restarted: false, reason: 'Beeper is the app in front, so Sky restarts it after you switch away.' }
    // Kept before acting: a restart cut off halfway still counts toward the limits.
    await writeJson(file, { at: Instant.fromEpochMilliseconds(host.now()).toString() }, 2)
    host.stop(pid, 'SIGTERM')
    if (!(await waitUntil(host, () => !host.alive(pid), QUIT_WAIT_MS))) {
      host.stop(pid, 'SIGKILL')
      await waitUntil(host, () => !host.alive(pid), KILL_WAIT_MS)
    }
    const launched = await launchAndWait(host)
    if (launched === 'answering') return { restarted: true }
    return {
      restarted: false,
      reason:
        launched === 'gone'
          ? 'Sky quit Beeper Desktop to restart it, but it did not open again. Open it from Applications.'
          : 'Sky restarted Beeper Desktop, but it is not answering yet.',
    }
  })
}

/** Open Beeper Desktop when the sync found it closed, then wait until its API answers. */
export async function openClosedBeeper(options: { stateDir: string; host?: BeeperAppHost }): Promise<BeeperOpen> {
  if (!options.host && process.platform !== 'darwin') return { opened: false, reason: BEEPER_NOT_RUNNING }
  const host = options.host ?? macHost()
  const file = path.join(options.stateDir, 'beeper', 'open.json')
  return withProcessLock(`${file}.lock`, async (): Promise<BeeperOpen> => {
    if ((await host.pid()) !== null)
      return { opened: false, reason: 'Beeper Desktop is open but not answering yet. Sky tries again next run.' }
    const last = (await readJson<{ at?: string }>(file))?.at
    if (last && host.now() - calendarInstant(last) < OPEN_EVERY_MS)
      return {
        opened: false,
        reason: 'Beeper Desktop is closed. Sky tried to open it in the last 10 minutes and tries again after that.',
      }
    if (!(await host.awake()))
      return { opened: false, reason: 'Beeper Desktop is closed. Sky opens it once the Mac is awake.' }
    if (!(await personIdle(host)))
      return {
        opened: false,
        reason:
          'Beeper Desktop is closed. Sky opens it after a minute without typing or clicking, so it does not take your keyboard.',
      }
    await writeJson(file, { at: Instant.fromEpochMilliseconds(host.now()).toString() }, 2)
    const launched = await launchAndWait(host)
    if (launched === 'answering') return { opened: true }
    return {
      opened: false,
      reason:
        launched === 'gone'
          ? 'Beeper Desktop is closed, and it did not start when Sky opened it. Open it from Applications.'
          : 'Sky opened Beeper Desktop, but it is not answering yet.',
    }
  })
}

/**
 * Run the sync. When Beeper is closed, open it and run again. When it is open
 * but stopped answering, restart it and run again, once: the run after a
 * restart is told so, and asks again for the chats Beeper left unanswered.
 * A chat left unanswered does not stop the run; the run names the ones no
 * restart has been tried for, and Sky restarts Beeper for them. Any other
 * failure passes through untouched.
 */
export async function syncRestartingBeeper<T extends { notes: string[]; unanswered?: string[] }>(
  sync: (afterRestart: boolean) => Promise<T>,
  restart: () => Promise<BeeperRestart>,
  open?: () => Promise<BeeperOpen>,
): Promise<T> {
  const restarted = async (): Promise<T> => {
    try {
      const result = await sync(true)
      result.notes.unshift(BEEPER_RESTARTED)
      return result
    } catch (retry) {
      if (!(retry instanceof BeeperError) || retry.kind !== 'unresponsive') throw retry
      throw new BeeperError(`${retry.message} It still did not answer after Sky restarted it.`, 'unresponsive')
    }
  }
  let result: T
  try {
    result = await sync(false)
  } catch (error) {
    if (!(error instanceof BeeperError)) throw error
    if (error.kind === 'unavailable' && open) {
      const opened = await open()
      if (!opened.opened) throw new BeeperError(opened.reason, 'unavailable')
      result = await sync(false)
      result.notes.unshift(BEEPER_OPENED)
      return result
    }
    if (error.kind !== 'unresponsive') throw error
    const outcome = await restart()
    if (!outcome.restarted) throw new BeeperError(`${error.message} ${outcome.reason}`, 'unresponsive')
    return restarted()
  }
  const unanswered = result.unanswered ?? []
  if (!unanswered.length) return result
  const outcome = await restart()
  if (outcome.restarted) return restarted()
  result.notes.push(`Beeper Desktop did not answer for ${unanswered.join(', ')}. ${outcome.reason}`)
  return result
}
