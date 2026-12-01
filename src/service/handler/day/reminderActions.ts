import { Hono } from 'hono'
import { keepReminder, restoreReminderMetadata, type ReminderMetadata } from '#lib/nbfs/reminderState.ts'
import { editableRow, ItemEditError } from './editingText.ts'
import { bodyOf, dayFileOf, type ItemRoutesOptions } from './itemContext.ts'
import { checkedBlock } from './organizingText.ts'

interface KeepOperation {
  day: string
  request: string
  block: string
  previous: ReminderMetadata | null
  message: string
  expires: number
  undone: boolean
}

const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value)

export function createReminderActionRoutes(options: ItemRoutesOptions): Hono {
  const app = new Hono()
  const operations = new Map<string, KeepOperation>()
  const cleanup = () => {
    for (const [id, operation] of operations) if (operation.expires < performance.now()) operations.delete(id)
    while (operations.size > 200) operations.delete(operations.keys().next().value!)
  }
  app.onError((error, c) => c.json({ error: error.message }, error instanceof ItemEditError ? error.status : 500))

  app.post('/:ymd/item/reminder/keep', async (c) => {
    if (!options.reminderState) {
      return c.json({ error: 'Reminder expiry tracking is not enabled.' }, 404)
    }
    const body = await bodyOf(c)
    if (
      !body ||
      typeof body.list !== 'string' ||
      !/^reminders$/i.test(body.list.trim()) ||
      typeof body.raw !== 'string' ||
      (body.occurrence !== undefined && (!Number.isSafeInteger(body.occurrence) || Number(body.occurrence) < 0)) ||
      (body.occurrence !== undefined && typeof body.revision !== 'string') ||
      !validId(body.requestId)
    ) {
      return c.json({ error: 'Expected a reminder and a request ID.' }, 400)
    }
    const day = await dayFileOf(c, options)
    if (day instanceof Response) return day
    const occurrence = body.occurrence as number | undefined
    const request = JSON.stringify({ list: body.list, raw: body.raw, occurrence, revision: body.revision })
    cleanup()
    const previous = operations.get(body.requestId)
    if (previous) {
      if (previous.day !== day.ymd || previous.request !== request || previous.undone) {
        throw new ItemEditError('This request has already been used. Try again.')
      }
      return c.json({
        view: await options.view(day.ymd),
        undo: body.requestId,
        undoRoute: 'reminder/keep/undo',
        message: previous.message,
      })
    }

    const row =
      typeof body.revision === 'string'
        ? checkedBlock(day.content, day.file, {
            list: body.list,
            raw: body.raw,
            occurrence,
            revision: body.revision,
          })
        : editableRow(day.content, body.list, body.raw, occurrence)

    const now = options.reminderState.now()
    const { previous: priorMeta } = await keepReminder(options.reminderState.stateDir, row.block, now)
    const days = options.reminderState.expireDays()
    const message = days > 0 ? `Kept for another ${days} ${days === 1 ? 'day' : 'days'}` : 'Reminder kept'

    operations.set(body.requestId, {
      day: day.ymd,
      request,
      block: row.block,
      previous: priorMeta,
      message,
      expires: performance.now() + 10 * 60_000,
      undone: false,
    })

    return c.json({
      view: await options.view(day.ymd),
      undo: body.requestId,
      undoRoute: 'reminder/keep/undo',
      message,
    })
  })

  app.post('/:ymd/item/reminder/keep/undo', async (c) => {
    if (!options.reminderState) {
      return c.json({ error: 'Reminder expiry tracking is not enabled.' }, 404)
    }
    const body = await bodyOf(c)
    cleanup()
    const operation = typeof body?.id === 'string' ? operations.get(body.id) : undefined
    if (!operation || operation.day !== c.req.param('ymd')) {
      throw new ItemEditError('This undo has expired.')
    }
    const day = await dayFileOf(c, options)
    if (day instanceof Response) return day
    if (!operation.undone) {
      await restoreReminderMetadata(
        options.reminderState.stateDir,
        operation.block,
        operation.previous,
        options.reminderState.now().timezone,
      )
      operation.undone = true
    }
    return c.json(await options.view(day.ymd))
  })

  return app
}
