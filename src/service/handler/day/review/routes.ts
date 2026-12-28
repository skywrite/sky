import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { isMeetingExpired } from '#lib/dayRecovery/mod.ts'
import { hash } from '#lib/outbox/files.ts'
import type { TrackingStore } from '#lib/tracking/store.ts'
import { DAY_REVIEW_DEFAULTS } from '#shared/config/loader.ts'
import type { DayReviewConfig } from '#shared/config/types.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { hold } from '../../../activity.ts'
import type { ThreadSummary } from '../../chat/mod.ts'
import { calendarDurationMinutes } from '../../import/calendarDuration.ts'
import type { StreaksStore } from '../../streaks/store.ts'
import isDay from '../isDay.ts'
import { buildDayView, type DayRoutesOptions } from '../mod.ts'
import { dayItemKey } from '../organizingTypes.ts'
import type { ScheduleHost } from '../schedule.ts'
import { daySourceHref } from '../summary.ts'
import { createCatchUpRoutes } from './catchUp.ts'
import { copyReviewImportant } from './important.ts'
import { DayReviewStore } from './store.ts'
import { isReminder, REVIEW_STEPS, reviewSteps, type ReviewItem, type ReviewRuntime } from './types.ts'

interface Options {
  day: DayRoutesOptions
  decisions?: Pick<import('../../future/decisionReview.ts').DecisionReview, 'check' | 'view'>
  dayRoutes: Hono
  stateDir: string
  runtime: ReviewRuntime
  /** When true, reminders roll over automatically on day:start and stay out of Day Review. Defaults to true. */
  reminderRollover?: () => boolean
  /** Recovery settings (refreshable summaries, meeting expiry, multi-day catch-up). All off by default. */
  dayReviewSettings?: () => DayReviewConfig
  tracking?: TrackingStore
  streaks?: StreaksStore
  imports?: () => Promise<import('../../import/jobs.ts').ImportJob[]>
  schedule?: ScheduleHost
  chats?: { list: () => Promise<ThreadSummary[]>; close: (id: string) => Promise<void> }
}
const fingerprint = (kind: string, value: unknown) => `${kind}:${hash(JSON.stringify(value))}`
const reviewDay = (c: Context) =>
  z.string().refine(isDay, 'Use a real date in YYYY-MM-DD format.').parse(c.req.param('day'))
const ItemId = z.string().regex(/^(important|carry|streak|tracking|meeting|check):[a-f0-9]{64}$/)
const scheduled = (date: PlainDate, rule: { start: string | null; end: string | null; schedule: string }) =>
  (!rule.start || rule.start <= date.ymd) &&
  (!rule.end || rule.end >= date.ymd) &&
  rule.schedule !== 'manual' &&
  (rule.schedule !== 'weekdays' || !['Saturday', 'Sunday'].includes(date.dayLong))
const href = (file: string) => `/explorer/${file.split('/').map(encodeURIComponent).join('/')}`
const operationId = (key: string) => {
  const h = hash(key)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export function createReviewRoutes(options: Options) {
  // Calendar reads can be remote; reuse a short-lived snapshot while the dialog polls jobs.
  const calendars = new Map<string, { at: number; value: ReturnType<ScheduleHost> }>()
  const inventory = async (ymd: string) => {
    const date = new PlainDate(ymd)
    const view = await buildDayView(options.day, ymd)
    const items: ReviewItem[] = []
    const completedMostImportant: ReviewItem[] = []
    const hasDay = Boolean(view.day.dayRelativePath)
    const summarized = view.record.summarized
    const autoRollover = options.reminderRollover?.() ?? true
    const reviewSettings = options.dayReviewSettings?.() ?? DAY_REVIEW_DEFAULTS
    const summaryBlocksEdits = summarized && !reviewSettings.autoRefreshSummaries
    const todayYmd = view.planningToday ?? PlainDate.today().ymd
    const meetingsExpired = isMeetingExpired(ymd, todayYmd, reviewSettings.meetingExpireDays)
    let expiredMeetingsCount = 0
    if (hasDay) {
      const carryItems = autoRollover ? view.record.todos : [...view.record.todos, ...view.record.reminders]
      for (const item of [...view.record.mostImportant, ...carryItems.filter((item) => !item.done)]) {
        if (!item.revision) continue
        const important = /^most important$/i.test(item.list)
        const kind = important ? 'important' : 'carry'
        const source =
          important && item.link && view.day.dayRelativePath
            ? daySourceHref(item.link.path, view.day.dayRelativePath)
            : null
        const assignment = item.link?.path.startsWith('/agents/_self/work/') ? item.link.path : undefined
        const reviewItem: ReviewItem = {
          id: fingerprint(kind, [dayItemKey(item), item.revision]),
          kind,
          title: item.text,
          detail: important ? item.raw.split(/\r?\n/).slice(1).join('\n').trim() : item.list,
          address: { list: item.list, raw: item.raw, occurrence: item.occurrence, revision: item.revision },
          href:
            assignment ??
            (item.workstream
              ? `/projects/${encodeURIComponent(item.workstream.id)}`
              : source?.startsWith('/')
                ? source
                : `/${ymd}?view=record`),
          ...(important && { canCopy: !item.done && !item.workstream }),
          blocked:
            important && summaryBlocksEdits
              ? 'This day has a saved summary. Its recorded outcome is read-only.'
              : summaryBlocksEdits
                ? 'This day has a saved summary. Remove its summary to finish or bring tasks forward again.'
                : item.workstream
                  ? assignment
                    ? 'Open Work to check this assignment.'
                    : 'Finish or schedule this activity from its project.'
                  : undefined,
        }
        if (important && item.done) completedMostImportant.push(reviewItem)
        else items.push(reviewItem)
      }
      const warning = (title: string, message: string, link: string) =>
        items.push({
          id: fingerprint('check', [title, message]),
          kind: 'check',
          title,
          detail: message,
          href: link,
        })
      if (options.streaks) {
        try {
          const report = await options.streaks.review(date)
          for (const streak of report.streaks.filter((s) => !s.done))
            items.push({
              id: fingerprint('streak', [streak.name, streak.revision]),
              kind: 'streak',
              name: streak.name,
              title: streak.title,
              detail: streak.rule,
              href: `/streaks/${encodeURIComponent(streak.name)}`,
              blocked: summaryBlocksEdits
                ? 'This day has a saved summary. Remove its summary to edit streaks again.'
                : undefined,
            })
          for (const message of report.warnings) warning('Check streaks', message, '/streaks')
        } catch (error) {
          warning('Could not read streaks', (error as Error).message, '/streaks')
        }
      }
      if (options.tracking) {
        try {
          const report = await options.tracking.report(ymd, ymd)
          for (const metric of report.metrics.filter(
            (m) => scheduled(date, m.tracker) && m.tracker.ask !== 'anytime' && !m.entries.length,
          ))
            items.push({
              id: fingerprint('tracking', [metric.tracker.name, metric.tracker.revision]),
              kind: 'tracking',
              title: metric.tracker.title,
              detail: metric.tracker.question,
              name: metric.tracker.name,
              tracker: metric.tracker,
              href: `/tracking/${encodeURIComponent(metric.tracker.name)}`,
              blocked: summaryBlocksEdits
                ? 'This day has a saved summary; open Tracking to make a historical correction.'
                : undefined,
            })
          for (const error of report.errors) warning(`Could not read ${error.name}`, error.message, '/tracking')
          for (const metric of report.metrics)
            for (const message of metric.warnings) warning(metric.tracker.title, message, '/tracking')
        } catch (error) {
          warning('Could not read tracking', (error as Error).message, '/tracking')
        }
      }
      const pushMeeting = (meetingItem: ReviewItem) => {
        if (meetingsExpired) expiredMeetingsCount++
        else items.push(meetingItem)
      }
      if (options.imports) {
        for (const job of await options.imports()) {
          const kind = job.fields?.kind ?? (job.calendar ? 'meeting' : null)
          const date = (job.fields?.when ?? job.suggestedWhen).slice(0, 10)
          if (kind === 'meeting' && date === ymd && job.state !== 'done')
            pushMeeting({
              id: fingerprint('meeting', job.id),
              kind: 'meeting',
              title: job.title,
              detail: job.error ?? job.line ?? 'Finish filing these meeting notes.',
              href: `/import/${job.id}`,
            })
        }
      }
      // Inline meeting notes are not filed meeting records yet.
      for (const item of view.record.meetings.filter((m) => m.inline))
        pushMeeting({
          id: fingerprint('meeting', [item.path, item.title, item.when]),
          kind: 'meeting',
          title: item.title,
          detail: 'Inline notes are still on the day. Open them to review or import a transcript to file the meeting.',
          href: href(item.path),
          meeting: item.when ? { title: item.title, when: `${ymd} ${item.when.split(' ')[0]}` } : undefined,
        })
      if (options.schedule) {
        let cached = calendars.get(ymd)
        if (!cached || performance.now() - cached.at > 30_000) {
          cached = { at: performance.now(), value: options.schedule(date) }
          calendars.set(ymd, cached)
          if (calendars.size > 20) calendars.delete(calendars.keys().next().value!)
        }
        const schedule = await cached.value
        for (const meeting of schedule.meetings.filter((m) => !m.allDay && !m.record)) {
          const durationMinutes = calendarDurationMinutes(meeting.start, meeting.end)
          pushMeeting({
            id: fingerprint('meeting', [meeting.classification?.key, meeting.title, meeting.start]),
            kind: 'meeting',
            title: meeting.title,
            detail: `${meeting.start}–${meeting.end} · No filed notes`,
            href: `/${ymd}?view=record`,
            meeting: {
              title: meeting.title,
              when: `${ymd} ${meeting.start}`,
              ...(meeting.classification?.key ? { key: meeting.classification.key } : {}),
              ...(durationMinutes ? { durationMinutes } : {}),
            },
          })
        }
        for (const message of schedule.errors) warning('Check meeting notes', message, `/${ymd}?view=record`)
      }
    }
    return {
      items,
      steps: reviewSteps(!autoRollover, view.record.mostImportant.length > 0),
      completedMostImportant,
      hasDay,
      decisionsToConfirm: (await options.decisions?.view().catch(() => null))?.suggestions.length,
      summarized,
      expiredMeetingsCount,
      today: todayYmd,
      summaryHref: view.summary ? `/${ymd}?view=summary` : null,
      chats: ((await options.chats?.list()) ?? [])
        .filter((thread) => !thread.id.startsWith('day-') && thread.day <= ymd)
        .map((thread) => ({
          id: thread.id,
          title: thread.title ?? 'Untitled chat',
          started: thread.day,
          lastActive:
            Object.keys(thread.activity ?? {})
              .sort()
              .at(-1) ?? null,
          saves: thread.saves,
          busy: thread.busy,
        })),
    }
  }
  const itemRequest = (ymd: string, route: string, body: unknown) =>
    options.dayRoutes.request(`/${ymd}/item${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const store = new DayReviewStore(options.stateDir, {
    inventory,
    runtime: options.runtime,
    carry: async (ymd, items, date, how) => {
      if (items[0]?.kind === 'important') {
        const item = items[0]
        try {
          await copyReviewImportant(options.day, ymd, item, date)
        } catch (error) {
          throw new Error(`${item.title}: ${(error as Error).message}`)
        }
        return
      }
      const response = await itemRequest(ymd, '/organize/move', {
        items: items.map((item) => item.address),
        date,
        copy: how === 'copy',
        requestId: operationId(`${ymd}:${items.map((item) => item.id).join(':')}:${date}`),
      })
      if (!response.ok) {
        const body = (await response.json()) as { error?: string }
        throw new Error(
          `${items.map((item) => item.title).join(', ')}: ${body.error ?? `Could not ${how} these items. Refresh and try again.`}`,
        )
      }
    },
    apply: async (ymd, item, values) => {
      if ((item.kind === 'carry' || item.kind === 'important') && item.address) {
        // What the day page's checkbox does: a to-do is struck, a reminder leaves the list.
        const response = isReminder(item)
          ? await itemRequest(ymd, '/delete', item.address)
          : await itemRequest(ymd, '', { ...item.address, done: true })
        if (!response.ok) {
          const body = (await response.json()) as { error?: string }
          throw new Error(body.error ?? 'Could not mark this done. Refresh and try again.')
        }
      } else if (item.kind === 'streak' && item.name && options.streaks) {
        await options.streaks.completion(item.name, { date: ymd, done: true, expectedDone: false })
      } else if (item.kind === 'tracking' && item.tracker && options.tracking) {
        await options.tracking.saveEntry(item.tracker.name, {
          date: ymd,
          values: values ?? {},
          revision: item.tracker.revision,
          operationId: operationId(`${ymd}:${item.id}:${JSON.stringify(values)}`),
        })
      } else throw new Error('Open this item to finish it, or skip it for this review.')
    },
    outcome: async (ymd, item, outcome) => {
      const response = await itemRequest(ymd, '/outcome', { ...item.address, outcome })
      if (!response.ok) throw new Error(((await response.json()) as { error: string }).error)
    },
  })
  const app = new Hono()
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    if (c.req.method === 'POST') {
      const origin = c.req.header('origin')
      if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('sec-fetch-site') === 'cross-site')
        return c.json({ message: 'Open the review in Sky to make this change.' }, 403)
      if (!c.req.header('content-type')?.includes('application/json')) return c.json({ message: 'Expected JSON.' }, 415)
      const release = hold('saving day review')
      try {
        await next()
      } finally {
        release()
      }
      return
    }
    await next()
  })
  app.onError((error, c) => c.json({ message: error.message }, error instanceof z.ZodError ? 400 : 409))
  app.get('/status', async (c) => c.json(await options.runtime.status()))
  app.route(
    '/catch-up',
    createCatchUpRoutes({
      day: options.day,
      store,
      runtime: options.runtime,
      today: () => options.day.planningToday?.() ?? options.day.today?.() ?? PlainDate.today(),
      dayReviewSettings: () => options.dayReviewSettings?.() ?? DAY_REVIEW_DEFAULTS,
      streaks: options.streaks,
      tracking: options.tracking,
      inventory,
    }),
  )
  app.post('/:day/acknowledge', async (c) => {
    await options.runtime.acknowledge(reviewDay(c))
    return c.json({ ok: true })
  })
  app.get('/:day', async (c) => c.json(await store.refresh(reviewDay(c))))
  app.post('/:day/open', async (c) => {
    const body = z.object({ prompted: z.boolean().optional() }).parse(await c.req.json())
    const view = await store.open(reviewDay(c), body)
    // A background check never delays or blocks the rest of the morning review.
    if (view.hasDay) void options.decisions?.check().catch(() => {})
    return c.json(view)
  })
  app.post('/:day/close', async (c) => {
    await store.close(reviewDay(c))
    return c.json({ ok: true })
  })
  app.post('/:day/start', async (c) => c.json(await store.startAgain(reviewDay(c))))
  app.post('/:day/refresh', async (c) => {
    calendars.delete(reviewDay(c))
    return c.json(await store.open(reviewDay(c)))
  })
  app.post('/:day/step', async (c) => {
    const body = z
      .object({ step: z.enum(REVIEW_STEPS), skipIds: z.array(ItemId).max(1000).optional() })
      .parse(await c.req.json())
    return c.json(await store.goToStep(reviewDay(c), body.step, body.skipIds))
  })
  app.post('/:day/chat/close', async (c) => {
    const day = reviewDay(c)
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(await c.req.json())
    const chat = (await store.view(day)).chats.find((chat) => chat.id === id)
    if (!options.chats || !chat) throw new Error('This chat is no longer open. Refresh the review.')
    if (!chat.saves) throw new Error('Open this temporary chat to decide whether to keep it.')
    try {
      await options.chats.close(id)
    } catch (error) {
      throw new Error(`Could not save and close “${chat.title}”: ${(error as Error).message}`)
    }
    return c.json(await store.refresh(day))
  })
  const carryRoute = (how: 'copy' | 'move') => async (c: Context) => {
    const body = z
      .object({
        ids: z
          .array(ItemId)
          .min(1)
          .max(100)
          .refine((ids) => new Set(ids).size === ids.length),
      })
      .parse(await c.req.json())
    return c.json(await store.carry(reviewDay(c), body.ids, how))
  }
  app.post('/:day/copy', carryRoute('copy'))
  app.post('/:day/move', carryRoute('move'))
  app.post('/:day/outcome', async (c) => {
    const body = z
      .object({
        id: ItemId,
        outcome: z
          .string()
          .trim()
          .min(1)
          .max(4000)
          .regex(/^[^\r\n]+$/),
      })
      .parse(await c.req.json())
    return c.json(await store.saveOutcome(reviewDay(c), body.id, body.outcome))
  })
  app.post('/:day/answer', async (c) => {
    const body = z
      .object({
        id: ItemId,
        action: z.enum(['skip', 'apply', 'restore']),
        values: z.record(z.string().max(100), z.string().max(10_000)).optional(),
      })
      .parse(await c.req.json())
    return c.json(await store.answer(reviewDay(c), body.id, body.action, body.values))
  })
  app.post('/:day/draft', async (c) => {
    const body = z
      .object({ id: ItemId, values: z.record(z.string().max(100), z.string().max(10_000)) })
      .parse(await c.req.json())
    await store.draft(reviewDay(c), body.id, body.values)
    return c.json({ ok: true })
  })
  app.post('/:day/retry', async (c) => {
    const body = z.object({ id: z.string().max(100) }).parse(await c.req.json())
    return c.json(await store.retry(reviewDay(c), body.id))
  })
  app.post('/:day/recaps', async (c) => {
    const body = z
      .object({ action: z.enum(['run', 'rerun', 'skip']), ids: z.array(z.string().max(100)).min(1).max(50) })
      .parse(await c.req.json())
    const day = reviewDay(c)
    return c.json(
      await (body.action === 'skip'
        ? store.skipRecaps(day, body.ids)
        : store.runRecaps(day, body.ids, { force: body.action === 'rerun' })),
    )
  })
  app.post('/:day/stop', async (c) => {
    const body = z.object({ id: z.string().max(100) }).parse(await c.req.json())
    return c.json(await store.stop(reviewDay(c), body.id))
  })
  return app
}
