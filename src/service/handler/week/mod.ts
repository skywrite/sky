/**
 * The week the days live in — what the week page renders. Nothing here is
 * new to the notebook: the days are the week's day files read for their
 * start stamps and saved summaries, the plan is week.md, the check-ins are
 * checkins.md, and what waits for a week that has no plan yet is the
 * standing next and schedule files at the top of time/.
 *
 * Time is the notebook's own. The notebook clock runs in the started
 * day's zone with hours past 24 until the next day starts, so the day
 * waiting to be started is the clock's calendar date when it has moved
 * past the notebook's day — 30:52 on Thursday is Friday, due. This week
 * is the week of that calendar day.
 */

import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { type Context, Hono } from 'hono'
import { appendTaskBlock } from '#lib/nbfs/fileTaskItems.ts'
import { writePlanningChanges } from '#lib/nbfs/planningChanges.ts'
import { emptySchedule } from '#lib/nbfs/scheduledItems.ts'
import { taskDestination } from '#lib/nbfs/taskDestination.ts'
import { hash, readOptional, withLock } from '#lib/outbox/files.ts'
import { OutboxError } from '#lib/outbox/types.ts'
import { isWrittenPlan } from '#lib/weekPlan/document.ts'
import type { WeekPlanning } from '#lib/weekPlan/types.ts'
import { exists, readTextFile } from '#shared/fs/mod.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { hasDaySummary } from '#shared/nbfs/daySummary.ts'
import { dayFile, fetchNowSync, readDay, weekDir } from '#shared/nbfs/mod.ts'
import { PlainDate, Week, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { hold } from '../../activity.ts'
import isDay from '../day/isDay.ts'
import type { DayCommands } from '../day/mod.ts'
import { captureWeekGoal, WeekCaptureError } from './capture.ts'
import { type CheckinGoal, parseCheckins, statusesFor, type WeekCheckins } from './checkins.ts'
import { parseWeekPlan, type PlanGoal, type WeekPlan } from './plan.ts'
import { registerPlanRoutes } from './planning.ts'
import {
  addQueueItem,
  isQueueFile,
  isScheduleFile,
  promoteItem,
  readWeekQueue,
  removeItem,
  type WeekQueue,
} from './queue.ts'
import { type SummarizeWeek, WeekSummaries, WeekSummaryError } from './summary.ts'

/** The commands the pages can run; production runs them in-process, tests script them. */
export interface WeekCommands extends DayCommands {
  summarizeWeek?: SummarizeWeek
  /** Sky's part of planning a week from its page; without it the page plans nothing. */
  planning?: WeekPlanning
}

export interface WeekRoutesOptions {
  /** The notebook root that file paths are shown relative to */
  markdownBaseDir: string
  /** Notebook time root — the week directories and the standing files */
  timeDir: string
  /** The notebook clock — production reads the last started day; tests script it */
  now?: () => ZonedDateTime
  /** Without a host the start route is not served */
  commands?: WeekCommands
  /** Local retry receipts and locks for direct captures; outside the synced notebook by default. */
  captureStateDir?: string
  /** Shared CLI/day-page projection locks. */
  taskStateDir?: string
}

export type DayState =
  /** A summary has been saved. */
  | 'summarized'
  /** The notebook's current day, still going */
  | 'running'
  /** A past day waiting for its review and summary. */
  | 'open'
  /** The calendar day, waiting to be started */
  | 'due'
  /** A day that came and went without starting */
  | 'blank'
  /** Not yet */
  | 'upcoming'

export interface WeekDayRow {
  ymd: string
  /** Monday … Sunday */
  weekday: string
  exists: boolean
  /** `HH:MM` from the day file */
  started: string | null
  summarized: boolean
  /** The notebook's current day */
  today: boolean
  state: DayState
  /** The day file, relative to the notebook root; null when the day has none */
  dayRelativePath: string | null
}

export interface PlanGoalView extends PlanGoal {
  /** What the latest check-in said about this goal, when it named it */
  status: CheckinGoal | null
}

export interface WeekPlanView extends Omit<WeekPlan, 'goals'> {
  /** week.md, relative to the notebook root */
  path: string
  /** False while the file holds only quick additions: the week can still be planned */
  written: boolean
  goals: PlanGoalView[]
}

export interface WeekCheckinsView extends WeekCheckins {
  /** checkins.md, relative to the notebook root */
  path: string
}

export interface WeekView {
  /** `2026-W36` */
  id: string
  year: number
  number: number
  /** Monday and Sunday, `YYYY-MM-DD` */
  start: string
  end: string
  /** The week of the calendar day */
  current: boolean
  /** Entirely after the calendar day */
  future: boolean
  /** The week directory exists */
  exists: boolean
  thisWeek: string
  previous: string
  next: { id: string; exists: boolean; planned: boolean }
  /** The day waiting to be started, when the calendar has moved past the notebook's day */
  due: { ymd: string; weekday: string } | null
  days: WeekDayRow[]
  plan: WeekPlanView | null
  checkins: WeekCheckinsView | null
  /** What waits for a week that is still ahead; null on the current and past weeks */
  queue: WeekQueue | null
}

const WEEK_ID = /^\d{4}-W\d{2}$/

interface Clock {
  /** The notebook's day — the last started day */
  notebookDay: PlainDate
  /** The clock's calendar date in the started day's zone — the day after 24:00 */
  calendarDay: PlainDate
  thisWeek: Week
}

/** The notebook clock read once per request; a notebook with no started day falls back to the machine's date. */
function readClock(options: WeekRoutesOptions): Clock {
  let now: ZonedDateTime
  try {
    now = (options.now ?? fetchNowSync)()
  } catch {
    now = new ZonedDateTime()
  }
  const notebookDay = now.plainDateTime.plainDate
  const hours = Number(now.time.split(':')[0])
  const calendarDay = notebookDay.addDays(Math.floor(hours / 24))
  return { notebookDay, calendarDay, thisWeek: Week.of(calendarDay) }
}

async function dayRow(day: PlainDate, clock: Clock, options: WeekRoutesOptions): Promise<WeekDayRow> {
  const file = path.join(options.timeDir, dayFile(day))
  const fileExists = await exists(file)
  let started: string | null = null
  const summarized = await hasDaySummary(file)
  if (fileExists) {
    try {
      const doc = await readDay(day, options.timeDir)
      started = doc.started?.time ?? null
    } catch {
      // An unreadable day file is a day with nothing to say
    }
  }
  const cmp = PlainDate.compare(day, clock.calendarDay)
  const state: DayState = summarized
    ? 'summarized'
    : fileExists && cmp < 0
      ? 'open'
      : started
        ? 'running'
        : cmp === 0
          ? 'due'
          : cmp > 0
            ? 'upcoming'
            : 'blank'
  return {
    ymd: day.ymd,
    weekday: day.dayLong,
    exists: fileExists,
    started,
    summarized,
    today: day.ymd === clock.notebookDay.ymd,
    state,
    dayRelativePath: fileExists ? path.relative(options.markdownBaseDir, file) : null,
  }
}

/** The view of one week: the calendar day's week by default, or the week named by `id`. */
export async function buildWeekView(options: WeekRoutesOptions, id?: string): Promise<WeekView> {
  const clock = readClock(options)
  const week = id ? Week.parse(id) : clock.thisWeek
  const dir = path.join(options.timeDir, weekDir(week.startInYear))
  const nextWeek = week.next()
  const nextDir = path.join(options.timeDir, weekDir(nextWeek.startInYear))

  const days = await Promise.all(week.days.map((day) => dayRow(day, clock, options)))
  const dueRow = days.find((row) => row.state === 'due')
  const dueDay = clock.calendarDay
  const dueOutsideWeek =
    !dueRow && !days.some((row) => row.ymd === dueDay.ymd) && !(await startedOn(dueDay, options.timeDir))
  const due = dueRow || dueOutsideWeek ? { ymd: dueDay.ymd, weekday: dueDay.dayLong } : null

  const planPath = path.join(dir, 'week.md')
  const checkinsPath = path.join(dir, 'checkins.md')
  const checkins: WeekCheckinsView | null = (await exists(checkinsPath))
    ? { ...parseCheckins(await readTextFile(checkinsPath)), path: path.relative(options.markdownBaseDir, checkinsPath) }
    : null
  let plan: WeekPlanView | null = null
  if (await exists(planPath)) {
    const md = await readTextFile(planPath)
    const parsed = parseWeekPlan(md)
    const statuses = statusesFor(parsed.goals, checkins?.latest ?? null)
    plan = {
      ...parsed,
      path: path.relative(options.markdownBaseDir, planPath),
      written: isWrittenPlan(md),
      goals: parsed.goals.map((goal, i) => ({ ...goal, status: statuses[i] })),
    }
  }

  const future = PlainDate.compare(week.start, clock.calendarDay) > 0
  return {
    id: week.toString(),
    year: week.year,
    number: week.number,
    start: week.start.ymd,
    end: week.end.ymd,
    current: week.equals(clock.thisWeek),
    future,
    exists: await exists(dir),
    thisWeek: clock.thisWeek.toString(),
    previous: week.previous().toString(),
    next: {
      id: nextWeek.toString(),
      exists: await exists(nextDir),
      planned: await exists(path.join(nextDir, 'week.md')),
    },
    due,
    days,
    plan,
    checkins,
    queue: future ? await readWeekQueue(options.timeDir, week, clock.calendarDay) : null,
  }
}

/** Whether the day's file carries a started stamp. */
async function startedOn(day: PlainDate, timeDir: string): Promise<boolean> {
  try {
    return Boolean((await readDay(day, timeDir)).started)
  } catch {
    return false
  }
}

/** The body as an object, or null when it is not one. */
async function bodyOf(c: Context): Promise<Record<string, unknown> | null> {
  const body = (await c.req.json().catch(() => null)) as unknown
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : null
}

function isCategory(value: unknown): value is 'Professional' | 'Personal' {
  return value === 'Professional' || value === 'Personal'
}

export function createWeekRoutes(options: WeekRoutesOptions): Hono {
  const app = new Hono()
  const summaries = new WeekSummaries({
    ...options,
    today: () => readClock(options).calendarDay,
    summarize: options.commands?.summarizeWeek,
  })

  /** The week the request names, or the refusal to send instead. */
  const weekOf = (c: Context): Week | Response => {
    const id = c.req.param('id') ?? ''
    if (!WEEK_ID.test(id)) return c.json({ error: `not a week: ${id}` }, 404)
    try {
      return Week.parse(id)
    } catch {
      return c.json({ error: `not a week: ${id}` }, 404)
    }
  }

  /** A command run, answered with the fresh view — or with what went wrong. */
  const command = async (c: Context, week: Week, run: (commands: WeekCommands) => Promise<void>) => {
    if (!options.commands) return c.json({ error: 'the service runs no commands here' }, 501)
    try {
      await run(options.commands)
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 502)
    }
    return c.json(await buildWeekView(options, week.toString()))
  }

  app.get('/', async (c) => c.json(await buildWeekView(options)))

  // Planning the week from the page: Sky proposes, the person chooses, the plan is saved.
  registerPlanRoutes(app, {
    markdownBaseDir: options.markdownBaseDir,
    timeDir: options.timeDir,
    stateDir: options.captureStateDir,
    planning: options.commands?.planning,
    clock: () => readClock(options),
    view: (id) => buildWeekView(options, id),
  })

  app.post('/capture', async (c) => {
    c.header('Cache-Control', 'no-store')
    const origin = c.req.header('origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('sec-fetch-site') === 'cross-site')
      return c.json({ error: 'Open Sky to add this to your week.' }, 403)
    if (!c.req.header('content-type')?.startsWith('application/json'))
      return c.json({ error: 'Expected a JSON request.' }, 415)
    const release = hold('adding to the week plan')
    try {
      const clock = readClock(options)
      return c.json(
        await captureWeekGoal(
          { ...options, stateDir: options.captureStateDir },
          clock.thisWeek,
          clock.calendarDay,
          await bodyOf(c),
        ),
      )
    } catch (error) {
      if (error instanceof WeekCaptureError || error instanceof OutboxError)
        return c.json({ error: error.message }, error.status)
      throw error
    } finally {
      release()
    }
  })

  app.get('/:id', async (c) => {
    const week = weekOf(c)
    if (week instanceof Response) return week
    return c.json(await buildWeekView(options, week.toString()))
  })

  app.get('/:id/summary', async (c) => {
    c.header('Cache-Control', 'no-store')
    const week = weekOf(c)
    if (week instanceof Response) return week
    return c.json(await summaries.read(week))
  })

  app.post('/:id/summary', async (c) => {
    c.header('Cache-Control', 'no-store')
    const week = weekOf(c)
    if (week instanceof Response) return week
    const origin = c.req.header('origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('sec-fetch-site') === 'cross-site')
      return c.json({ error: 'Open Sky to generate this weekly summary.' }, 403)
    if (!c.req.header('content-type')?.startsWith('application/json'))
      return c.json({ error: 'Expected a JSON request.' }, 415)
    const body = await bodyOf(c)
    if (!body || Array.isArray(body) || (body.allowMissing !== undefined && typeof body.allowMissing !== 'boolean'))
      return c.json({ error: 'Expected {allowMissing?: boolean}.' }, 400)
    try {
      const { view, status } = await summaries.start(week, body.allowMissing === true)
      return c.json(view, status)
    } catch (error) {
      if (error instanceof WeekSummaryError) return c.json({ error: error.message }, error.status)
      return c.json({ error: `Could not start the summary for ${week}: ${(error as Error).message}` }, 500)
    }
  })

  // Starting remains explicit; summaries do not advance the notebook clock.
  app.post('/:id/day/:ymd/start', async (c) => {
    const week = weekOf(c)
    if (week instanceof Response) return week
    const ymd = c.req.param('ymd')
    if (!isDay(ymd)) return c.json({ error: `not a day: ${ymd}` }, 404)
    return command(c, week, (commands) => commands.startDay(new PlainDate(ymd)))
  })

  // Something for the week: into the queue, or under a day when one is picked.
  app.post('/:id/queue', async (c) => {
    const week = weekOf(c)
    if (week instanceof Response) return week
    const body = await bodyOf(c)
    const text = typeof body?.text === 'string' ? body.text.trim() : ''
    if (!text || !isCategory(body?.category)) return c.json({ error: 'expected {text, category, day?}' }, 400)
    const day = body.day
    if (day !== undefined) {
      if (typeof day !== 'string' || !isDay(day)) return c.json({ error: `not a day: ${String(day)}` }, 400)
      const date = new PlainDate(day)
      const list = `${body.category} ${DayDocument.itemStartsWithTime(text) ? 'Commitments' : 'Todos'}`
      const destination = taskDestination({ DIR_TIME: options.timeDir }, date, readClock(options).calendarDay, list)
      const lockDir = options.taskStateDir ?? path.join(tmpdir(), `sky-week-tasks-${hash(options.timeDir)}`)
      await withLock(
        path.join(lockDir, destination.filed === 'schedule' ? 'schedule.lock' : `day-${day}.lock`),
        async () => {
          const before = await readOptional(destination.file)
          if (destination.filed === 'day' && (await hasDaySummary(destination.file)))
            throw new Error('The destination day has a saved summary. Choose another date or remove its summary.')
          const content =
            before ??
            (destination.filed === 'day' ? DayDocument.createFutureDay(date).toMarkdown() : emptySchedule(list))
          const after = appendTaskBlock(content, date, list, `- ${text}`, destination.filed === 'schedule')
          await writePlanningChanges([{ file: destination.file, before, after }])
        },
      )
    } else {
      await addQueueItem(options.timeDir, body.category, text, readClock(options).thisWeek.toString())
    }
    return c.json(await buildWeekView(options, week.toString()))
  })

  // The × on a queued, scheduled or backlog line.
  app.post('/:id/queue/remove', async (c) => {
    const week = weekOf(c)
    if (week instanceof Response) return week
    const body = await bodyOf(c)
    if (
      !(isQueueFile(body?.file) || isScheduleFile(body?.file)) ||
      typeof body.list !== 'string' ||
      typeof body.raw !== 'string' ||
      (body.occurrence !== undefined &&
        (!Number.isSafeInteger(body.occurrence) || Number(body.occurrence) < 0 || typeof body.revision !== 'string'))
    )
      return c.json({ error: 'expected {file, list, raw}' }, 400)
    const lockDir = options.taskStateDir ?? path.join(tmpdir(), `sky-week-tasks-${hash(options.timeDir)}`)
    const { file, list, raw } = body
    const address =
      body.occurrence === undefined
        ? undefined
        : { occurrence: body.occurrence as number, revision: body.revision as string }
    const edit = await withLock(path.join(lockDir, 'schedule.lock'), () =>
      removeItem(options.timeDir, file, list, raw, address),
    )
    if (edit === 'missing') return c.json({ error: 'no such line — the file changed under the page' }, 404)
    return c.json(await buildWeekView(options, week.toString()))
  })

  // A backlog line moves into the queue.
  app.post('/:id/queue/promote', async (c) => {
    const week = weekOf(c)
    if (week instanceof Response) return week
    const body = await bodyOf(c)
    if (!isQueueFile(body?.file) || typeof body.list !== 'string' || typeof body.raw !== 'string')
      return c.json({ error: 'expected {file, list, raw}' }, 400)
    const edit = await promoteItem(
      options.timeDir,
      body.file,
      body.list,
      body.raw,
      readClock(options).thisWeek.toString(),
    )
    if (edit === 'missing') return c.json({ error: 'no such line — the file changed under the page' }, 404)
    return c.json(await buildWeekView(options, week.toString()))
  })

  return app
}
