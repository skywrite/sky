import { Hono } from 'hono'
import { z } from 'zod'
import { findOpenPastDays } from '#lib/dayRecovery/mod.ts'
import { hash } from '#lib/outbox/files.ts'
import type { TrackingStore } from '#lib/tracking/store.ts'
import type { DayReviewConfig } from '#shared/config/types.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { hold } from '../../../activity.ts'
import type { StreaksStore } from '../../streaks/store.ts'
import isDay from '../isDay.ts'
import type { DayRoutesOptions } from '../mod.ts'
import type { DayReviewStore, ReviewInventory } from './store.ts'
import type {
  CatchUpCloseDayStatus,
  CatchUpCloseStatus,
  CatchUpDay,
  CatchUpMeeting,
  CatchUpStreakRow,
  CatchUpTrackerRow,
  CatchUpView,
  ReviewRuntime,
} from './types.ts'

const CATCH_UP_WINDOW_DAYS = 14
const ItemId = z.string().regex(/^(carry|streak|tracking|meeting|check):[a-f0-9]{64}$/)
const DayString = z.string().refine(isDay, 'Use a real date in YYYY-MM-DD format.')

const operationId = (key: string) => {
  const h = hash(key)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

const scheduled = (date: PlainDate, rule: { start: string | null; end: string | null; schedule: string }) =>
  (!rule.start || rule.start <= date.ymd) &&
  (!rule.end || rule.end >= date.ymd) &&
  rule.schedule !== 'manual' &&
  (rule.schedule !== 'weekdays' || !['Saturday', 'Sunday'].includes(date.dayLong))

const dayShortLabel = (ymd: string) => {
  const date = new PlainDate(ymd)
  return `${date.dayShort} ${ymd.slice(5)}`
}

export interface CatchUpRoutesOptions {
  day: DayRoutesOptions
  store: DayReviewStore
  runtime: ReviewRuntime
  today: () => PlainDate
  dayReviewSettings: () => DayReviewConfig
  streaks?: StreaksStore
  tracking?: TrackingStore
  inventory: (ymd: string) => Promise<ReviewInventory>
}

export function createCatchUpRoutes(options: CatchUpRoutesOptions): Hono {
  let closeRun: {
    status: CatchUpCloseStatus
    abort: AbortController | null
    cancelled: boolean
  } | null = null

  const buildView = async (): Promise<CatchUpView> => {
    const settings = options.dayReviewSettings()
    const today = options.today()
    const base: CatchUpView = {
      enabled: settings.multiDayCatchUp,
      today: today.ymd,
      windowDays: CATCH_UP_WINDOW_DAYS,
      meetingExpireDays: settings.meetingExpireDays,
      expiredMeetingsCount: 0,
      days: [],
      streaks: [],
      trackers: [],
      meetings: [],
      closing: closeRun
        ? { running: closeRun.status.running, days: closeRun.status.days.map((d) => ({ ...d })) }
        : null,
    }
    if (!settings.multiDayCatchUp) return base

    const openYmds = await findOpenPastDays({
      timeDir: options.day.timeDir,
      today,
      maxDaysBack: CATCH_UP_WINDOW_DAYS,
    })

    if (openYmds.length === 0) return base

    // Per-day recap status and review views (which already respect skipped items + meeting expiry).
    const dayDetails = await Promise.all(
      openYmds.map(async (ymd) => {
        const [reviewView, recaps, inv] = await Promise.all([
          options.store.view(ymd),
          options.runtime.recaps(ymd),
          options.inventory(ymd),
        ])
        return { ymd, reviewView, recaps, expiredMeetingsCount: inv.expiredMeetingsCount ?? 0 }
      }),
    )

    const days: CatchUpDay[] = dayDetails.map(({ ymd, reviewView, recaps }) => {
      const date = new PlainDate(ymd)
      return {
        ymd,
        weekday: date.dayLong,
        label: dayShortLabel(ymd),
        summarized: reviewView.summarized,
        recapsReady: recaps.filter((r) => r.saved).length,
        recapsTotal: recaps.length,
      }
    })

    let expiredMeetingsCount = 0
    const meetings: CatchUpMeeting[] = []
    for (const detail of dayDetails) {
      expiredMeetingsCount += detail.expiredMeetingsCount
      const label = dayShortLabel(detail.ymd)
      for (const item of detail.reviewView.items) {
        if (item.kind !== 'meeting') continue
        meetings.push({
          id: item.id,
          ymd: detail.ymd,
          dayLabel: label,
          title: item.title,
          detail: item.detail,
          href: item.href,
          meeting: item.meeting,
        })
      }
    }

    // Multi-day Streaks grid.
    const streaks: CatchUpStreakRow[] = []
    if (options.streaks) {
      const byDay = await Promise.all(
        openYmds.map(async (ymd) => {
          try {
            const report = await options.streaks!.review(new PlainDate(ymd))
            return { ymd, items: report.streaks }
          } catch {
            return { ymd, items: [] }
          }
        }),
      )
      const meta = new Map<string, { title: string; rule: string }>()
      const doneByKey = new Map<string, boolean>()
      for (const { ymd, items } of byDay) {
        for (const s of items) {
          if (!meta.has(s.name)) meta.set(s.name, { title: s.title, rule: s.rule })
          doneByKey.set(`${s.name}:${ymd}`, s.done)
        }
      }
      for (const [name, info] of meta) {
        streaks.push({
          name,
          title: info.title,
          rule: info.rule,
          cells: openYmds.map((ymd) => {
            const key = `${name}:${ymd}`
            const tracked = doneByKey.has(key)
            return { ymd, tracked, done: doneByKey.get(key) ?? false }
          }),
        })
      }
    }

    // Multi-day Tracking grid.
    const trackers: CatchUpTrackerRow[] = []
    if (options.tracking && openYmds.length > 0) {
      try {
        const report = await options.tracking.report(openYmds[0], openYmds.at(-1)!)
        for (const metric of report.metrics) {
          if (metric.tracker.ask === 'anytime') continue
          const byDate = new Map<string, Record<string, string>>()
          for (const entry of metric.entries) {
            const vals: Record<string, string> = {}
            for (const [k, v] of Object.entries(entry.values)) vals[k] = String(v ?? '')
            byDate.set(entry.date, vals)
          }
          const cells = openYmds.map((ymd) => {
            const isScheduled = scheduled(new PlainDate(ymd), metric.tracker)
            const values = byDate.get(ymd)
            return {
              ymd,
              scheduled: isScheduled,
              answered: Boolean(values),
              values: values ?? {},
            }
          })
          if (cells.some((c) => c.scheduled)) {
            trackers.push({
              name: metric.tracker.name,
              title: metric.tracker.title,
              question: metric.tracker.question,
              revision: metric.tracker.revision,
              columns: metric.tracker.columns,
              cells,
            })
          }
        }
      } catch {
        // Leave trackers empty if tracking cannot be read cleanly.
      }
    }

    return {
      ...base,
      expiredMeetingsCount,
      days,
      streaks,
      trackers,
      meetings,
    }
  }

  const startCloseAll = async (requestedDays: string[] | undefined, runMissingRecaps: boolean) => {
    const settings = options.dayReviewSettings()
    if (!settings.multiDayCatchUp) {
      throw new Error('Enable Multi-day Catch-Up in Settings first.')
    }
    if (closeRun?.status.running) {
      throw new Error('Closing open days is already running.')
    }
    const openYmds = await findOpenPastDays({
      timeDir: options.day.timeDir,
      today: options.today(),
      maxDaysBack: CATCH_UP_WINDOW_DAYS,
    })
    const openSet = new Set(openYmds)
    const targets = requestedDays?.length ? requestedDays.filter((ymd) => openSet.has(ymd)) : openYmds
    if (targets.length === 0) return buildView()

    const statuses: CatchUpCloseDayStatus[] = targets.map((ymd) => ({
      ymd,
      label: dayShortLabel(ymd),
      status: 'waiting',
    }))
    const currentRun = {
      status: { running: true, days: statuses },
      abort: null as AbortController | null,
      cancelled: false,
    }
    closeRun = currentRun

    const release = hold('closing catch-up days')
    void (async () => {
      try {
        for (const item of statuses) {
          if (currentRun.cancelled) {
            item.status = 'stopped'
            item.message = 'Stopped before running.'
            continue
          }
          try {
            if (runMissingRecaps) {
              item.status = 'recaps'
              const recaps = await options.runtime.recaps(item.ymd)
              for (const recap of recaps) {
                if (recap.saved || currentRun.cancelled) continue
                try {
                  await options.runtime.recap(recap.id, item.ymd)
                } catch {
                  // Individual recap errors shouldn't block closing the rest of the day.
                }
              }
            }
            if (currentRun.cancelled) {
              item.status = 'stopped'
              item.message = 'Stopped before summary.'
              continue
            }
            item.status = 'summarizing'
            const abort = new AbortController()
            currentRun.abort = abort
            await options.runtime.summarize(item.ymd, abort.signal)
            currentRun.abort = null
            item.status = 'done'
          } catch (error) {
            currentRun.abort = null
            if (currentRun.cancelled) {
              item.status = 'stopped'
              item.message = 'Stopped. Nothing was written.'
            } else {
              item.status = 'error'
              item.message = error instanceof Error ? error.message : String(error)
            }
          }
        }
      } finally {
        currentRun.abort = null
        currentRun.status.running = false
        release()
      }
    })()

    return buildView()
  }

  const app = new Hono()

  app.get('/', async (c) => c.json(await buildView()))

  app.post('/streak', async (c) => {
    if (!options.dayReviewSettings().multiDayCatchUp) {
      return c.json({ message: 'Enable Multi-day Catch-Up in Settings first.' }, 409)
    }
    if (!options.streaks) return c.json({ message: 'Streaks are unavailable.' }, 409)
    const body = z
      .object({
        name: z.string().min(1).max(200),
        date: DayString,
        done: z.boolean(),
        expectedDone: z.boolean(),
      })
      .parse(await c.req.json())
    await options.streaks.completion(body.name, body)
    return c.json(await buildView())
  })

  app.post('/tracking', async (c) => {
    if (!options.dayReviewSettings().multiDayCatchUp) {
      return c.json({ message: 'Enable Multi-day Catch-Up in Settings first.' }, 409)
    }
    if (!options.tracking) return c.json({ message: 'Tracking is unavailable.' }, 409)
    const body = z
      .object({
        name: z.string().min(1).max(200),
        date: DayString,
        values: z.record(z.string().max(100), z.string().max(10_000)),
        revision: z.string().min(1).max(200),
      })
      .parse(await c.req.json())
    await options.tracking.saveEntry(body.name, {
      date: body.date,
      values: body.values,
      revision: body.revision,
      operationId: operationId(`catch-up:${body.date}:${body.name}:${JSON.stringify(body.values)}`),
    })
    return c.json(await buildView())
  })

  app.post('/meeting/skip', async (c) => {
    if (!options.dayReviewSettings().multiDayCatchUp) {
      return c.json({ message: 'Enable Multi-day Catch-Up in Settings first.' }, 409)
    }
    const body = z.object({ ymd: DayString, id: ItemId }).parse(await c.req.json())
    await options.store.answer(body.ymd, body.id, 'skip')
    return c.json(await buildView())
  })

  app.post('/close-all', async (c) => {
    const body = z
      .object({
        days: z.array(DayString).max(CATCH_UP_WINDOW_DAYS).optional(),
        runMissingRecaps: z.boolean().optional(),
      })
      .parse(await c.req.json())
    return c.json(await startCloseAll(body.days, body.runMissingRecaps ?? true))
  })

  app.post('/close-all/stop', async (c) => {
    if (closeRun?.status.running) {
      closeRun.cancelled = true
      closeRun.abort?.abort()
    }
    return c.json(await buildView())
  })

  return app
}
