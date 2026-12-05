/**
 * Planning a week from its page. Sky proposes the week, writes the plan from what the person
 * chose, and applies a change they ask for; each of those is one stateless model step, and
 * nothing is kept between them — the page holds the choices. Saving is the only step that
 * writes: it creates week.md, and never replaces a plan that is already written.
 */

import * as path from 'node:path'
import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
import { atomicWrite, readOptional, withLock } from '#lib/outbox/files.ts'
import { cleanPlanBody, hasMarkup, isWrittenPlan, renderPlanFile } from '#lib/weekPlan/document.ts'
import { type ComposedPlan, type PlanProgressReporter, WeekPlanError, type WeekPlanning } from '#lib/weekPlan/types.ts'
import { PlainDate, Week } from '#universal/dates/nbdt/mod.ts'
import { hold } from '../../activity.ts'
import { safePlanFile, weekWriteLock } from './capture.ts'

export interface PlanRouteDeps {
  /** The notebook root that file paths are shown relative to. */
  markdownBaseDir: string
  timeDir: string
  /** Where the week's write lock lives; shared with quick additions, which write the same file. */
  stateDir?: string
  /** Absent when the service has no model to plan with. */
  planning?: WeekPlanning
  /** The notebook's day, and the calendar's. */
  clock: () => { notebookDay: PlainDate; calendarDay: PlainDate }
  /** The week's view, read fresh. */
  view: (id: string) => Promise<unknown>
}

const WEEK_ID = /^\d{4}-W\d{2}$/

const oneLine = z
  .string()
  .trim()
  .min(1)
  .max(400)
  .refine((value) => !/[\r\n]/.test(value))
const why = z.string().trim().max(600).default('')
const priority = z.object({ text: oneLine, why })
const goal = z.object({
  category: z.enum(['Professional', 'Personal']),
  text: oneLine,
  why,
  own: z.boolean().default(false),
})
const direction = z.string().max(4000).optional()
const plan = z.object({ summaryLine: z.string().trim().max(300), body: z.string().trim().min(1).max(100_000) })
const Propose = z.object({ direction, priorities: z.array(priority).max(20).optional() })
const Compose = z.object({ priorities: z.array(priority).max(20), goals: z.array(goal).min(1).max(60), direction })
const Revise = z.object({ plan, feedback: z.string().trim().min(1).max(4000) })
const Save = z.object({ plan })

/** The first line that carries markup, so the refusal can name it. */
function marked(lines: Array<{ text: string; why: string }>): string | undefined {
  return lines.flatMap((line) => [line.text, line.why]).find(hasMarkup)
}

const plainTextOnly = (line: string) =>
  `Use plain text, without HTML tags or comments, in “${line.length > 80 ? `${line.slice(0, 80)}…` : line}”.`

export function registerPlanRoutes(app: Hono, deps: PlanRouteDeps): void {
  app.use('/:id/plan/*', bodyLimit({ maxSize: 256_000 }))
  app.use('/:id/plan/*', async (c, next) => {
    const origin = c.req.header('Origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('Sec-Fetch-Site') === 'cross-site')
      return c.json({ error: 'Open Sky to plan this week.' }, 403)
    if (c.req.method !== 'POST' || !c.req.header('Content-Type')?.startsWith('application/json'))
      return c.json({ error: 'Expected a JSON request.' }, 400)
    await next()
  })

  /** Progress as it happens when the page asks for a stream; one answer otherwise. */
  const respond = <T extends object>(
    c: Context,
    label: string,
    run: (progress: PlanProgressReporter) => Promise<T>,
  ) => {
    const release = hold('planning the week')
    const message = (error: unknown) =>
      error instanceof WeekPlanError
        ? error.message
        : `${label}: ${error instanceof Error ? error.message : 'the model did not answer.'}`
    if (!c.req.header('Accept')?.includes('text/event-stream'))
      return run(() => {})
        .then(
          (result) => c.json(result),
          (error: unknown) => c.json({ error: message(error) }, error instanceof WeekPlanError ? error.status : 502),
        )
        .finally(release)
    return streamSSE(c, async (stream) => {
      let chain = Promise.resolve()
      const send = (event: string, data: unknown) => {
        const json = JSON.stringify(data)
        chain = chain.then(() => stream.writeSSE({ event, data: json }))
      }
      send('started', {})
      // A quiet model is still working. A heartbeat lets the page detect a lost connection.
      const heartbeat = setInterval(() => send('heartbeat', {}), 10_000)
      try {
        send('result', await run((progress) => send('progress', progress)))
      } catch (error) {
        send('error', { error: message(error) })
      } finally {
        clearInterval(heartbeat)
        try {
          await chain
        } finally {
          release()
        }
      }
    })
  }

  app.post('/:id/plan/:action', async (c) => {
    c.header('Cache-Control', 'no-store')
    const id = c.req.param('id')
    let week: Week
    try {
      if (!WEEK_ID.test(id)) throw new Error(id)
      week = Week.parse(id)
    } catch {
      return c.json({ error: `not a week: ${id}` }, 404)
    }
    const name = `Week ${week.number}`
    const { notebookDay, calendarDay } = deps.clock()
    if (PlainDate.compare(week.end, calendarDay) < 0)
      return c.json({ error: `${name} is over, so it can no longer be planned.` }, 409)
    const file = await safePlanFile(deps.timeDir, week)
    const relative = path.relative(deps.markdownBaseDir, file)
    const written = { error: `${name} already has a plan. Open it to change it.`, path: relative }
    const action = c.req.param('action')
    const body: unknown = await c.req.json().catch(() => null)

    if (action === 'save') {
      const input = Save.safeParse(body)
      if (!input.success) return c.json({ error: 'The plan is empty or too long to save.' }, 400)
      const reviewed: ComposedPlan = { ...input.data.plan, body: cleanPlanBody(input.data.plan.body) }
      if (hasMarkup(reviewed.body) || hasMarkup(reviewed.summaryLine))
        return c.json({ error: 'Use plain text in the plan, without HTML tags or comments.' }, 400)
      const release = hold('saving the week plan')
      try {
        const saved = await withLock(weekWriteLock(deps), async () => {
          const before = await readOptional(file)
          const content = renderPlanFile(week, notebookDay.ymd, reviewed, before)
          // The same plan sent twice is one save; any other written plan is the person's, and stays.
          if (before === content) return true
          if (before !== undefined && isWrittenPlan(before)) return false
          await atomicWrite(file, content)
          return true
        })
        if (!saved) return c.json(written, 409)
        return c.json({ view: await deps.view(week.toString()), path: relative })
      } finally {
        release()
      }
    }

    if (!['propose', 'compose', 'revise'].includes(action)) return c.json({ error: 'Unknown planning step.' }, 404)
    const existing = await readOptional(file)
    if (existing !== undefined && isWrittenPlan(existing)) return c.json(written, 409)
    const planning = deps.planning
    if (!planning) return c.json({ error: 'Planning with Sky is not available on this service.' }, 501)

    if (action === 'propose') {
      const input = Propose.safeParse(body)
      if (!input.success) return c.json({ error: 'The planning request is invalid.' }, 400)
      const bad = marked(input.data.priorities ?? [])
      if (bad) return c.json({ error: plainTextOnly(bad) }, 400)
      return respond(c, `Sky could not propose ${name}`, (progress) =>
        planning.propose(week, notebookDay, input.data, progress),
      )
    }
    if (action === 'compose') {
      const input = Compose.safeParse(body)
      if (!input.success) return c.json({ error: 'Pick at least one goal, then try again.' }, 400)
      const bad = marked([...input.data.priorities, ...input.data.goals])
      if (bad) return c.json({ error: plainTextOnly(bad) }, 400)
      return respond(c, `Sky could not write the plan for ${name}`, async (progress) => ({
        plan: await planning.compose(week, notebookDay, input.data, progress),
      }))
    }
    const input = Revise.safeParse(body)
    if (!input.success) return c.json({ error: 'Say what should change, then try again.' }, 400)
    return respond(c, `Sky could not change the plan for ${name}`, async (progress) => ({
      plan: await planning.revise(week, notebookDay, input.data, progress),
    }))
  })
}
