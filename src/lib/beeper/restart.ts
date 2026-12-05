import * as path from 'node:path'
import process from 'node:process'
import { isProcessAlive, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { runCommand } from '#lib/sys/mod.ts'
import { calendarInstant, Instant, instantNow } from '#universal/dates/nbdt/mod.ts'
import { BeeperError, beeperInfo } from './client.ts'

/**
 * Restarting Beeper Desktop when it is open but stopped answering. One request
 * Beeper never answers otherwise stalls every sync after it
 * (docs/2026-12-04-beeper-stopped-answering.md). Sky restarts the app only
 * while it runs and is not the app in front, at most once an hour, and after
 * a restart that did not help, not again for a day.
 */

export const BEEPER_BUNDLE_ID = 'com.automattic.beeper.desktop'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const QUIT_WAIT_MS = 20_000
const KILL_WAIT_MS = 5_000
const READY_WAIT_MS = 90_000
/** Beeper installs a waiting update as it quits; a launch during the install can come to nothing. */
const RELAUNCH_AFTER_MS = 15_000
const POLL_MS = 500

export const BEEPER_RESTARTED = 'Beeper Desktop stopped answering, so Sky restarted it.'

/** What the restart needs from this Mac; tests stand in for it. */
export interface BeeperAppHost {
  /** Beeper Desktop's process, or null when it is not running */
  pid(): Promise<number | null>
  /** The bundle id of the app in front, when macOS says */
  frontmost(): Promise<string | null>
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

function macHost(run: typeof runCommand = runCommand): BeeperAppHost {
  const lsappinfo = (args: string[]) => run('/usr/bin/lsappinfo', args, { timeout: 5000 })
  return {
    async pid() {
      const pid = Number(
        (await lsappinfo(['info', '-only', 'pid', '-app', BEEPER_BUNDLE_ID])).stdout.match(/pid\s*=\s*(\d+)/)?.[1],
      )
      return Number.isSafeInteger(pid) && pid > 0 ? pid : null
    },
    async frontmost() {
      const front = (await lsappinfo(['front'])).stdout.trim()
      if (!front) return null
      return (await lsappinfo(['info', '-only', 'bundleid', front])).stdout.match(/bundleID="([^"]*)"/i)?.[1] ?? null
    },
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
      // -g asks macOS to leave it behind the app in use, yet Beeper brings itself to the front as it starts.
      await run('/usr/bin/open', ['-g', '-b', BEEPER_BUNDLE_ID], { timeout: 15000 })
    },
    answers: async () => (await beeperInfo({ timeoutMs: 3000 })) !== null,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => calendarInstant(instantNow()),
  }
}

async function waitUntil(host: BeeperAppHost, done: () => boolean, ms: number): Promise<boolean> {
  const start = host.now()
  while (!done()) {
    if (host.now() - start >= ms) return false
    await host.sleep(POLL_MS)
  }
  return true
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
    if ((await host.frontmost()) === BEEPER_BUNDLE_ID)
      return { restarted: false, reason: 'Beeper is the app in front, so Sky restarts it after you switch away.' }
    // Kept before acting: a restart cut off halfway still counts toward the limits.
    await writeJson(file, { at: Instant.fromEpochMilliseconds(host.now()).toString() }, 2)
    host.stop(pid, 'SIGTERM')
    if (!(await waitUntil(host, () => !host.alive(pid), QUIT_WAIT_MS))) {
      host.stop(pid, 'SIGKILL')
      await waitUntil(host, () => !host.alive(pid), KILL_WAIT_MS)
    }
    await host.launch()
    const start = host.now()
    let relaunched = false
    while (host.now() - start < READY_WAIT_MS) {
      if (await host.answers()) return { restarted: true }
      if (!relaunched && host.now() - start >= RELAUNCH_AFTER_MS && (await host.pid()) === null) {
        relaunched = true
        await host.launch()
      }
      await host.sleep(POLL_MS)
    }
    return {
      restarted: false,
      reason:
        (await host.pid()) === null
          ? 'Sky quit Beeper Desktop to restart it, but it did not open again. Open it from Applications.'
          : 'Sky restarted Beeper Desktop, but it is not answering yet.',
    }
  })
}

/**
 * Run the sync; when Beeper is open but stopped answering, restart it once and
 * run again. Any other failure passes through untouched.
 */
export async function syncRestartingBeeper<T extends { notes: string[] }>(
  sync: () => Promise<T>,
  restart: () => Promise<BeeperRestart>,
): Promise<T> {
  try {
    return await sync()
  } catch (error) {
    if (!(error instanceof BeeperError) || error.kind !== 'unresponsive') throw error
    const outcome = await restart()
    if (!outcome.restarted) throw new BeeperError(`${error.message} ${outcome.reason}`, 'unresponsive')
    try {
      const result = await sync()
      result.notes.unshift(BEEPER_RESTARTED)
      return result
    } catch (retry) {
      if (!(retry instanceof BeeperError) || retry.kind !== 'unresponsive') throw retry
      throw new BeeperError(`${retry.message} It still did not answer after Sky restarted it.`, 'unresponsive')
    }
  }
}
