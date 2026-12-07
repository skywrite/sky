import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import { BEEPER_NOT_RUNNING, BEEPER_UNRESPONSIVE, BeeperError } from './client.ts'
import {
  BEEPER_BUNDLE_ID,
  BEEPER_OPENED,
  BEEPER_RESTARTED,
  macHost,
  openClosedBeeper,
  restartRefusal,
  restartStuckBeeper,
  syncRestartingBeeper,
  type BeeperAppHost,
} from './restart.ts'

const START = Instant.from('2026-12-04T15:00:00Z').epochMilliseconds
const at = (minutesAgo: number) => Instant.fromEpochMilliseconds(START - minutesAgo * 60_000).toString()

/** A stand-in Mac on a fake clock: Beeper runs as process 42 until it is told to stop. */
function fakeMac(script: {
  running?: boolean
  front?: string
  /** A maintenance wake with the lid closed */
  asleep?: boolean
  /** The person typed or clicked moments ago */
  typing?: boolean
  /** How long Beeper takes to quit after SIGTERM; null ignores it */
  quitsAfterMs?: number | null
  /** Which launch brings it back */
  launchWorksOn?: number
}) {
  let clock = START
  let running = script.running ?? true
  let stoppedAt: number | null = null
  let killed = false
  let launches = 0
  let upAt: number | null = null
  const calls: string[] = []
  const quitsAfterMs = script.quitsAfterMs === undefined ? 0 : script.quitsAfterMs
  const host: BeeperAppHost = {
    pid: async () => (running ? 42 : null),
    frontmost: async () => script.front ?? 'com.example.editor',
    awake: async () => !script.asleep,
    idleMs: async () => (script.typing ? 5_000 : 300_000),
    stop(pid, signal) {
      calls.push(`stop ${pid} ${signal}`)
      stoppedAt ??= clock
      if (signal === 'SIGKILL') killed = true
    },
    alive() {
      if (running && (killed || (quitsAfterMs !== null && stoppedAt !== null && clock - stoppedAt >= quitsAfterMs)))
        running = false
      return running
    },
    async launch() {
      calls.push('launch')
      launches += 1
      if (launches >= (script.launchWorksOn ?? 1)) {
        running = true
        upAt = clock
      }
    },
    answers: async () => upAt !== null && clock - upAt >= 1000,
    sleep: async (ms) => {
      clock += ms
    },
    now: () => clock,
  }
  return { host, calls }
}

async function inStateDir<T>(run: (stateDir: string) => Promise<T>): Promise<T> {
  const stateDir = await mkdtemp(path.join(tmpdir(), 'sky-beeper-restart-'))
  try {
    return await run(stateDir)
  } finally {
    await rm(stateDir, { recursive: true, force: true })
  }
}

const restartFile = (stateDir: string) => path.join(stateDir, 'beeper', 'restart.json')
const openFile = (stateDir: string) => path.join(stateDir, 'beeper', 'open.json')

/** A sync that fails or succeeds in turn, one outcome per run. */
function syncRuns(outcomes: (Error | 'ok')[]) {
  let call = 0
  return async () => {
    const outcome = outcomes[call++]
    if (outcome instanceof Error) throw outcome
    return { notes: ['3 chats'] }
  }
}

const failureOf = (run: Promise<unknown>) =>
  run.then(
    () => 'ok',
    (error: unknown) => (error instanceof BeeperError ? `${error.kind}: ${error.message}` : 'other'),
  )

test('beeper restart - an hour apart, and a day after a restart that did not help', () => {
  assert({
    given: 'no restart yet, one 30 minutes ago, one 2 hours ago with a sync since, without one, and one 25 hours ago',
    should:
      'allow the first, refuse within the hour, allow after a restart that helped, wait a day after one that did not',
    actual: [
      restartRefusal(undefined, undefined, START),
      restartRefusal(at(30), at(10), START),
      restartRefusal(at(120), at(60), START),
      restartRefusal(at(120), at(180), START),
      restartRefusal(at(25 * 60), undefined, START),
    ],
    expected: [
      null,
      'Sky restarted it less than an hour ago.',
      null,
      'Restarting it earlier did not help, so Sky waits a day before trying again. Quit and reopen Beeper Desktop to clear it sooner.',
      null,
    ],
  })
})

test('beeper restart - quits Beeper, opens it again, and keeps the time of the restart', async () => {
  await inStateDir(async (stateDir) => {
    const { host, calls } = fakeMac({})
    const outcome = await restartStuckBeeper({ stateDir, host })
    const kept = JSON.parse(await readFile(restartFile(stateDir), 'utf8'))
    assert({
      given: 'a running Beeper that is not in front and quits when asked',
      should: 'stop it, launch it, wait until it answers, and keep the restart time',
      actual: [outcome, calls, kept],
      expected: [{ restarted: true }, ['stop 42 SIGTERM', 'launch'], { at: at(0) }],
    })
  })
})

test('beeper restart - never while Beeper is in front, closed, or restarted within the hour', async () => {
  await inStateDir(async (stateDir) => {
    const front = fakeMac({ front: BEEPER_BUNDLE_ID })
    const closed = fakeMac({ running: false })
    const inFront = await restartStuckBeeper({ stateDir, host: front.host })
    const notRunning = await restartStuckBeeper({ stateDir, host: closed.host })
    await mkdir(path.dirname(restartFile(stateDir)), { recursive: true })
    await writeFile(restartFile(stateDir), JSON.stringify({ at: at(30) }))
    const recent = fakeMac({})
    const tooSoon = await restartStuckBeeper({ stateDir, host: recent.host })
    assert({
      given: 'Beeper in front, Beeper closed, and a restart 30 minutes ago',
      should: 'leave the app alone each time, with the reason',
      actual: [inFront, notRunning, tooSoon, [...front.calls, ...closed.calls, ...recent.calls]],
      expected: [
        { restarted: false, reason: 'Beeper is the app in front, so Sky restarts it after you switch away.' },
        { restarted: false, reason: 'Beeper Desktop is not running.' },
        { restarted: false, reason: 'Sky restarted it less than an hour ago.' },
        [],
      ],
    })
  })
})

test('beeper restart - forces a quit it ignores, launches again when the first launch comes to nothing', async () => {
  await inStateDir(async (stateDir) => {
    const stubborn = fakeMac({ quitsAfterMs: null })
    const forced = await restartStuckBeeper({ stateDir, host: stubborn.host })
    await rm(restartFile(stateDir))
    const updating = fakeMac({ launchWorksOn: 2 })
    const relaunched = await restartStuckBeeper({ stateDir, host: updating.host })
    await rm(restartFile(stateDir))
    const gone = fakeMac({ launchWorksOn: 99 })
    const lost = await restartStuckBeeper({ stateDir, host: gone.host })
    assert({
      given: 'a Beeper that ignores SIGTERM, one whose first launch does nothing, and one that never comes back',
      should: 'force the quit, launch a second time, and say plainly when Beeper did not open again',
      actual: [forced, stubborn.calls, relaunched, updating.calls, lost],
      expected: [
        { restarted: true },
        ['stop 42 SIGTERM', 'stop 42 SIGKILL', 'launch'],
        { restarted: true },
        ['stop 42 SIGTERM', 'launch', 'launch'],
        {
          restarted: false,
          reason: 'Sky quit Beeper Desktop to restart it, but it did not open again. Open it from Applications.',
        },
      ],
    })
  })
})

test('beeper restart - the sync restarts a Beeper that stopped answering once, then runs again', async () => {
  const unresponsive = () => new BeeperError(BEEPER_UNRESPONSIVE, 'unresponsive')
  const runs = (outcomes: (Error | 'ok')[]) => {
    let call = 0
    return async () => {
      const outcome = outcomes[call++]
      if (outcome instanceof Error) throw outcome
      return { notes: ['3 chats'] }
    }
  }
  let restarts = 0
  const restart = async () => {
    restarts += 1
    return { restarted: true as const }
  }
  const refused = async () => ({ restarted: false as const, reason: 'Sky restarted it less than an hour ago.' })
  const failure = (run: Promise<unknown>) =>
    run.then(
      () => 'ok',
      (error: unknown) => (error instanceof BeeperError ? `${error.kind}: ${error.message}` : 'other'),
    )
  const fine = await syncRestartingBeeper(runs(['ok']), restart)
  const healed = await syncRestartingBeeper(runs([unresponsive(), 'ok']), restart)
  const stillStuck = await failure(syncRestartingBeeper(runs([unresponsive(), unresponsive()]), restart))
  const notNow = await failure(syncRestartingBeeper(runs([unresponsive()]), refused))
  const closed = await failure(
    syncRestartingBeeper(runs([new BeeperError(BEEPER_NOT_RUNNING, 'unavailable')]), restart),
  )
  assert({
    given:
      'a sync that works, one healed by a restart, one still stuck after it, one refused a restart, and a closed app',
    should: 'restart only for a Beeper that stopped answering, note the restart, and say why when it does not help',
    actual: [fine, healed, stillStuck, notNow, closed, restarts],
    expected: [
      { notes: ['3 chats'] },
      { notes: [BEEPER_RESTARTED, '3 chats'] },
      `unresponsive: ${BEEPER_UNRESPONSIVE} It still did not answer after Sky restarted it.`,
      `unresponsive: ${BEEPER_UNRESPONSIVE} Sky restarted it less than an hour ago.`,
      `unavailable: ${BEEPER_NOT_RUNNING}`,
      2,
    ],
  })
})

test('beeper restart - while the Mac sleeps, Sky neither restarts nor opens Beeper', async () => {
  await inStateDir(async (stateDir) => {
    const stuck = fakeMac({ asleep: true })
    const restart = await restartStuckBeeper({ stateDir, host: stuck.host })
    const closed = fakeMac({ running: false, asleep: true })
    const open = await openClosedBeeper({ stateDir, host: closed.host })
    assert({
      given: 'a Mac in a maintenance wake with the lid closed, once with Beeper stuck and once with Beeper closed',
      should: 'neither quit nor launch Beeper, and say Sky waits for the Mac to wake',
      actual: [restart, open, [...stuck.calls, ...closed.calls]],
      expected: [
        { restarted: false, reason: 'The Mac is asleep, so Sky waits until it is awake.' },
        { opened: false, reason: 'Beeper Desktop is closed. Sky opens it once the Mac is awake.' },
        [],
      ],
    })
  })
})

test('beeper restart - a Beeper that macOS still lists after it quit counts as closed', async () => {
  /** lsappinfo's answer for an app that quit minutes ago: no bundle, the old pid */
  const listing = (pid: number) => async () => ({
    success: true,
    code: 0,
    stdout: `[ NULL ]  [ NULL ]\n    bundleID=[ NULL ]\n    pid = ${pid} !cgsConnection !signalled type=[ NULL ]\n`,
    stderr: '',
  })
  assert({
    given: 'macOS listing a pid whose process has ended, and one whose process runs',
    should: 'read the ended one as closed, so Sky opens Beeper again, and keep the running one',
    actual: [await macHost(listing(4_000_000)).pid(), await macHost(listing(process.pid)).pid()],
    expected: [null, process.pid],
  })
})

test('beeper restart - waits for a minute without typing or clicking before opening or restarting Beeper', async () => {
  await inStateDir(async (stateDir) => {
    const stuck = fakeMac({ typing: true })
    const restart = await restartStuckBeeper({ stateDir, host: stuck.host })
    const closed = fakeMac({ running: false, typing: true })
    const open = await openClosedBeeper({ stateDir, host: closed.host })
    const later = fakeMac({ running: false })
    const openedLater = await openClosedBeeper({ stateDir, host: later.host })
    assert({
      given: 'someone typing while Beeper is stuck, then while it is closed, then a quiet minute later',
      should: 'leave Beeper alone while they type, say why, and open it once they stop',
      actual: [restart, open, [...stuck.calls, ...closed.calls], openedLater, later.calls],
      expected: [
        {
          restarted: false,
          reason: 'Sky restarts it after a minute without typing or clicking, so it does not take your keyboard.',
        },
        {
          opened: false,
          reason:
            'Beeper Desktop is closed. Sky opens it after a minute without typing or clicking, so it does not take your keyboard.',
        },
        [],
        { opened: true },
        ['launch'],
      ],
    })
  })
})

test('beeper restart - a chat left unanswered gets one restart, then the rest of the run stands', async () => {
  const runs: boolean[] = []
  /** Each run reports the chats left unanswered that no restart was tried for */
  const syncing = (unanswered: string[][]) => async (afterRestart: boolean) => {
    runs.push(afterRestart)
    return { notes: ['3 chats'], unanswered: unanswered[runs.length - 1] ?? [] }
  }
  const restart = async () => ({ restarted: true as const })
  const refused = async () => ({
    restarted: false as const,
    reason: 'Sky restarts it after a minute without typing or clicking, so it does not take your keyboard.',
  })
  const healed = await syncRestartingBeeper(syncing([['Jane Doe'], []]), restart)
  const healedRuns = runs.splice(0)
  const notNow = await syncRestartingBeeper(syncing([['Jane Doe']]), refused)
  const notNowRuns = runs.splice(0)
  const nothingStuck = await syncRestartingBeeper(syncing([[]]), restart)
  assert({
    given: 'a run that left a chat unanswered and a restart that may happen, one that may not, and a clean run',
    should: 'restart and run again told so; otherwise keep the saved run and say why; leave a clean run alone',
    actual: [healed, healedRuns, notNow, notNowRuns, nothingStuck, runs],
    expected: [
      { notes: [BEEPER_RESTARTED, '3 chats'], unanswered: [] },
      [false, true],
      {
        notes: [
          '3 chats',
          'Beeper Desktop did not answer for Jane Doe. Sky restarts it after a minute without typing or clicking, so it does not take your keyboard.',
        ],
        unanswered: ['Jane Doe'],
      },
      [false],
      { notes: ['3 chats'], unanswered: [] },
      [false],
    ],
  })
})

test('beeper open - opens a closed Beeper at most every 10 minutes and leaves a running one alone', async () => {
  await inStateDir(async (stateDir) => {
    const closed = fakeMac({ running: false })
    const opened = await openClosedBeeper({ stateDir, host: closed.host })
    const kept = JSON.parse(await readFile(openFile(stateDir), 'utf8'))
    const again = fakeMac({ running: false })
    const tooSoon = await openClosedBeeper({ stateDir, host: again.host })
    const running = fakeMac({})
    const leftAlone = await openClosedBeeper({ stateDir, host: running.host })
    await rm(openFile(stateDir))
    const broken = fakeMac({ running: false, launchWorksOn: 99 })
    const neverStarts = await openClosedBeeper({ stateDir, host: broken.host })
    assert({
      given: 'a closed Beeper, a second try moments later, a running Beeper, and one that never starts',
      should:
        'open the first and keep when, wait out 10 minutes, leave a running one alone, and say when it does not start',
      actual: [opened, closed.calls, kept, tooSoon, leftAlone, [...again.calls, ...running.calls], neverStarts],
      expected: [
        { opened: true },
        ['launch'],
        { at: at(0) },
        {
          opened: false,
          reason: 'Beeper Desktop is closed. Sky tried to open it in the last 10 minutes and tries again after that.',
        },
        { opened: false, reason: 'Beeper Desktop is open but not answering yet. Sky tries again next run.' },
        [],
        {
          opened: false,
          reason: 'Beeper Desktop is closed, and it did not start when Sky opened it. Open it from Applications.',
        },
      ],
    })
  })
})

test('beeper open - the sync opens a closed Beeper once, then runs again', async () => {
  const closed = () => new BeeperError(BEEPER_NOT_RUNNING, 'unavailable')
  const restart = async () => ({ restarted: true as const })
  let opens = 0
  const open = async () => {
    opens += 1
    return { opened: true as const }
  }
  const notNow = async () => ({
    opened: false as const,
    reason: 'Beeper Desktop is closed. Sky opens it once the Mac is awake.',
  })
  const healed = await syncRestartingBeeper(syncRuns([closed(), 'ok']), restart, open)
  const waiting = await failureOf(syncRestartingBeeper(syncRuns([closed()]), restart, notNow))
  const withoutOpener = await failureOf(syncRestartingBeeper(syncRuns([closed()]), restart))
  assert({
    given: 'a sync that finds Beeper closed and opens it, one that may not open it now, and one with no opener',
    should: 'open it, note it and run again; otherwise stay a quiet closed-app failure that says why',
    actual: [healed, waiting, withoutOpener, opens],
    expected: [
      { notes: [BEEPER_OPENED, '3 chats'] },
      'unavailable: Beeper Desktop is closed. Sky opens it once the Mac is awake.',
      `unavailable: ${BEEPER_NOT_RUNNING}`,
      1,
    ],
  })
})
