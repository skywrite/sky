import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { dayDir, dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import {
  checkSummaryFreshness,
  daysSince,
  findOpenPastDays,
  isMeetingExpired,
  runAutoClosePass,
  runAutoRefreshPass,
  type RecoveryAttempt,
} from './mod.ts'

async function writeDay(
  timeDir: string,
  ymd: string,
  options: { summarized?: boolean; dayMtimeSec?: number; summaryMtimeSec?: number; extraFile?: [string, number] } = {},
) {
  const file = path.join(timeDir, dayFile(ymd))
  const dir = path.join(timeDir, dayDir(ymd))
  await mkdir(dir, { recursive: true })
  await writeFile(file, '---\nstarted: 08:00\n---\n\n## Professional Todos\n\n- Review Atlas\n')
  if (options.dayMtimeSec !== undefined) await utimes(file, options.dayMtimeSec, options.dayMtimeSec)
  if (options.summarized) {
    const summaryPath = path.join(dir, 'summary.md')
    await writeFile(summaryPath, '# Summary\n\nAtlas progress.\n')
    if (options.summaryMtimeSec !== undefined)
      await utimes(summaryPath, options.summaryMtimeSec, options.summaryMtimeSec)
  }
  if (options.extraFile) {
    const [rel, mtimeSec] = options.extraFile
    const target = path.join(dir, rel)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, '# Late Meeting Notes\n')
    await utimes(target, mtimeSec, mtimeSec)
  }
}

test('isMeetingExpired honors disabled 0 and exact 7-day boundary without JS Date drift', () => {
  assert({
    given: 'meetings at 0, 7, and 8 days old with expiry disabled vs 7 days',
    should: 'never expire when 0, keep 7-day-old meetings active, and expire 8+ day old meetings',
    actual: [
      daysSince('2030-06-11', '2030-06-18'),
      isMeetingExpired('2030-06-01', '2030-06-18', 0),
      isMeetingExpired('2030-06-18', '2030-06-18', 7),
      isMeetingExpired('2030-06-11', '2030-06-18', 7),
      isMeetingExpired('2030-06-10', '2030-06-18', 7),
      isMeetingExpired('2030-06-15', '2030-06-18', 2),
    ],
    expected: [7, false, false, false, true, true],
  })
})

test('checkSummaryFreshness detects late meeting files after summary.md and respects grace window', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-freshness-'))
  try {
    const timeDir = path.join(root, 'time')
    const baseSec = 1_900_000_000
    await writeDay(timeDir, '2030-06-15', { summarized: true, dayMtimeSec: baseSec, summaryMtimeSec: baseSec + 10 })
    await writeDay(timeDir, '2030-06-16', {
      summarized: true,
      dayMtimeSec: baseSec,
      summaryMtimeSec: baseSec + 10,
      extraFile: ['actions/meetings/10-00_Atlas.md', baseSec + 20],
    })
    await writeDay(timeDir, '2030-06-17', { summarized: false, dayMtimeSec: baseSec })

    const fresh = await checkSummaryFreshness(path.join(timeDir, dayDir('2030-06-15')))
    const stale = await checkSummaryFreshness(path.join(timeDir, dayDir('2030-06-16')))
    const none = await checkSummaryFreshness(path.join(timeDir, dayDir('2030-06-17')))
    assert({
      given: 'a clean summarized day, a day with a late meeting note, and an unsummarized day',
      should: 'mark only the day modified after summary.md as stale',
      actual: [
        [fresh.hasSummary, fresh.stale],
        [stale.hasSummary, stale.stale],
        [none.hasSummary, none.stale],
      ],
      expected: [
        [true, false],
        [true, true],
        [false, false],
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('runAutoRefreshPass is a no-op when disabled and refreshes settled stale days once per pass when enabled', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-auto-refresh-'))
  try {
    const timeDir = path.join(root, 'time')
    const today = new PlainDate('2030-06-18')
    const nowSec = 1_900_010_000
    // 2030-06-17: stale but just edited 10s ago (still settling)
    await writeDay(timeDir, '2030-06-17', {
      summarized: true,
      dayMtimeSec: nowSec - 1_000,
      summaryMtimeSec: nowSec - 500,
      extraFile: ['actions/meetings/14-00_Sync.md', nowSec - 10],
    })
    // 2030-06-16: stale and settled 10 minutes ago -> should refresh
    await writeDay(timeDir, '2030-06-16', {
      summarized: true,
      dayMtimeSec: nowSec - 2_000,
      summaryMtimeSec: nowSec - 1_500,
      extraFile: ['actions/meetings/11-00_Atlas.md', nowSec - 600],
    })

    const calls: string[] = []
    const state = new Map<string, RecoveryAttempt>()

    const disabled = await runAutoRefreshPass({
      timeDir,
      today,
      nowMs: nowSec * 1_000,
      enabled: false,
      refresh: async (ymd) => {
        calls.push(ymd)
      },
      state,
    })

    const enabled = await runAutoRefreshPass({
      timeDir,
      today,
      nowMs: nowSec * 1_000,
      enabled: true,
      refresh: async (ymd) => {
        calls.push(ymd)
      },
      state,
    })

    assert({
      given: 'disabled pass followed by enabled pass over settling and settled stale days',
      should: 'skip all work when disabled and refresh only the settled stale day when enabled',
      actual: [disabled, enabled, calls],
      expected: [
        { checked: 0, refreshed: [], errors: [] },
        { checked: 2, refreshed: ['2030-06-16'], errors: [] },
        ['2030-06-16'],
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('findOpenPastDays and runAutoClosePass respect disabled flag, age threshold, and recent edits', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-auto-close-'))
  try {
    const timeDir = path.join(root, 'time')
    const today = new PlainDate('2030-06-18')
    const nowSec = 1_900_020_000
    // 3 days old, untouched for 10h -> eligible when afterDays=2
    await writeDay(timeDir, '2030-06-15', { summarized: false, dayMtimeSec: nowSec - 36_000 })
    // 2 days old, edited 5 minutes ago -> still settling
    await writeDay(timeDir, '2030-06-16', { summarized: false, dayMtimeSec: nowSec - 300 })
    // 1 day old (yesterday) -> too fresh for afterDays=2
    await writeDay(timeDir, '2030-06-17', { summarized: false, dayMtimeSec: nowSec - 36_000 })
    // Today -> never included
    await writeDay(timeDir, '2030-06-18', { summarized: false, dayMtimeSec: nowSec - 36_000 })

    const open = await findOpenPastDays({ timeDir, today, maxDaysBack: 14 })
    const calls: string[] = []
    const state = new Map<string, RecoveryAttempt>()

    const disabled = await runAutoClosePass({
      timeDir,
      today,
      nowMs: nowSec * 1_000,
      enabled: false,
      afterDays: 2,
      close: async (ymd) => {
        calls.push(ymd)
      },
      state,
    })

    const enabled = await runAutoClosePass({
      timeDir,
      today,
      nowMs: nowSec * 1_000,
      enabled: true,
      afterDays: 2,
      close: async (ymd) => {
        calls.push(ymd)
        await writeFile(path.join(timeDir, dayDir(ymd), 'summary.md'), '# Summary\n')
      },
      state,
    })

    // Second pass verifies 2030-06-16 is skipped because it was edited 5 minutes ago (still settling).
    const secondPass = await runAutoClosePass({
      timeDir,
      today,
      nowMs: nowSec * 1_000,
      enabled: true,
      afterDays: 2,
      close: async (ymd) => {
        calls.push(ymd)
      },
      state,
    })

    assert({
      given: 'three open past days at different ages and mtimes plus today',
      should:
        'list all open past days oldest-first, do nothing when disabled, auto-close only the oldest settled eligible day, and skip recently edited days',
      actual: [open, disabled, enabled, secondPass, calls],
      expected: [
        ['2030-06-15', '2030-06-16', '2030-06-17'],
        { eligible: 0, closed: [], errors: [] },
        { eligible: 1, closed: ['2030-06-15'], errors: [] },
        { eligible: 1, closed: [], errors: [] },
        ['2030-06-15'],
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
