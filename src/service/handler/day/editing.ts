import { Hono } from 'hono'
import { setPlanOrder } from '#lib/nbfs/planOrder.ts'
import {
  deleteReminderMetadata,
  normalizeReminderKey,
  readReminderState,
  recordReminderCreated,
  renameReminderMetadata,
  restoreReminderMetadata,
  type ReminderMetadata,
} from '#lib/nbfs/reminderState.ts'
import { atomicWrite, readOptional } from '#lib/outbox/files.ts'
import { workstreamDayReference } from '#lib/workstreams/day.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { editPlanItem, ItemEditError, replaceEditedBlock } from './editingText.ts'
import { editableRow } from './editingText.ts'
import { itemEditFields, type DayEditFields } from './editingTypes.ts'
import { bodyOf, dayFileOf, type ItemRoutesOptions } from './itemContext.ts'
import type { DayOrganizer } from './organizing.ts'
import { checkedBlock, rowRevision, savedRow } from './organizingText.ts'
import { normalizeDayTime } from './planningTypes.ts'

interface EditOperation {
  day: string
  request: string
  before: string
  result: ReturnType<typeof editPlanItem>
  priorReminderMeta?: ReminderMetadata | null
  expires: number
  undone: boolean
}

function fieldsOf(body: Record<string, unknown>, list: string, raw: string): DayEditFields {
  const original = itemEditFields({ list, raw })
  const fields = { ...original, ...body }
  if (typeof fields.text !== 'string' || !fields.text.trim() || fields.text.length > 4000)
    throw new ItemEditError('Enter text for the item (up to 4000 characters).', 400)
  if (!['todos', 'commitments', 'reminders', 'important'].includes(String(fields.kind)))
    throw new ItemEditError('Choose an item type.', 400)
  if (
    typeof fields.category !== 'string' ||
    !fields.category.trim() ||
    fields.category.length > 80 ||
    /[\r\n#]/.test(fields.category)
  )
    throw new ItemEditError('Choose a category.', 400)
  if (typeof fields.time !== 'string') throw new ItemEditError('Enter a time as HH:MM.', 400)
  const time = fields.time ? normalizeDayTime(fields.time) : ''
  const scheduling = body.kind !== undefined || body.time !== undefined
  if (
    time === null ||
    (scheduling && fields.kind === 'commitments' && !time) ||
    (scheduling && ['todos', 'reminders'].includes(fields.kind) && time)
  )
    throw new ItemEditError('Enter a time as HH:MM for a timed to-do, or remove its time. Reminders have no time.', 400)
  return { text: fields.text.trim().replace(/\s+/g, ' '), kind: fields.kind, category: fields.category.trim(), time }
}

export function createEditingRoutes(options: ItemRoutesOptions, organizer: DayOrganizer): Hono {
  const app = new Hono()
  const operations = new Map<string, EditOperation>()
  const cleanup = () => {
    for (const [id, operation] of operations) if (operation.expires < performance.now()) operations.delete(id)
    while (operations.size > 200) operations.delete(operations.keys().next().value!)
  }
  app.onError((error, c) => c.json({ error: error.message }, error instanceof ItemEditError ? error.status : 500))
  const write = async (file: string, before: string, after: string) => {
    if ((await readOptional(file)) !== before)
      throw new ItemEditError('The day changed while saving. Your draft is kept; try again.')
    if (after !== before) await (options.writePlanning ?? atomicWrite)(file, after)
  }

  app.post('/:ymd/item/edit', async (c) => {
    const body = await bodyOf(c)
    if (
      !body ||
      typeof body.list !== 'string' ||
      typeof body.raw !== 'string' ||
      (body.occurrence !== undefined && typeof body.revision !== 'string') ||
      (body.occurrence !== undefined && (!Number.isSafeInteger(body.occurrence) || Number(body.occurrence) < 0)) ||
      typeof body.text !== 'string' ||
      typeof body.requestId !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(body.requestId)
    )
      return c.json({ error: 'Expected an item, its text and a request ID.' }, 400)
    const day = await dayFileOf(c, options)
    if (day instanceof Response) return day
    if (workstreamDayReference(body.raw))
      throw new ItemEditError('Edit this activity in its workstream to keep its details in sync.')
    const occurrence = body.occurrence as number | undefined
    const fields = fieldsOf(body, body.list, body.raw)
    if (body.date !== undefined && typeof body.date !== 'string')
      throw new ItemEditError('Choose a destination date.', 400)
    if (typeof body.date === 'string' && body.date !== day.ymd) {
      return organizer.move(c, {
        items: [
          {
            list: body.list,
            raw: body.raw,
            occurrence,
            revision:
              typeof body.revision === 'string'
                ? body.revision
                : rowRevision(
                    day.content,
                    day.file,
                    body.list,
                    editableRow(day.content, body.list, body.raw, occurrence).block,
                    occurrence,
                  ),
          },
        ],
        date: body.date,
        requestId: body.requestId,
        edit: fields,
      })
    }
    const request = JSON.stringify({ list: body.list, raw: body.raw, occurrence, revision: body.revision, fields })
    cleanup()
    const previous = operations.get(body.requestId)
    if (previous) {
      if (previous.day !== day.ymd || previous.request !== request || previous.undone)
        throw new ItemEditError('This request has already been used. Start a new edit.')
      return c.json({
        view: await options.view(day.ymd),
        undo: body.requestId,
        message: 'Item updated',
        item: previous.result.after,
      })
    }
    const result = editPlanItem(day.content, body.list, body.raw, fields, occurrence)
    if (typeof body.revision === 'string')
      checkedBlock(day.content, day.file, { list: body.list, raw: body.raw, occurrence, revision: body.revision })
    if (workstreamDayReference(result.after.raw))
      throw new ItemEditError('Add linked activities from their workstream.', 400)
    if (DayDocument.isItemDone(result.after.raw) !== DayDocument.isItemDone(body.raw.split(/\r?\n/)[0]))
      throw new ItemEditError('Use the checkbox to change completion. Keep completion marks out of the text.', 400)
    const wasReminder = /^reminders$/i.test(body.list.trim())
    const isReminder = /^reminders$/i.test(result.after.list.trim())
    let priorReminderMeta: ReminderMetadata | null | undefined
    if (options.reminderState && (wasReminder || isReminder)) {
      const now = options.reminderState.now()
      const state = await readReminderState(options.reminderState.stateDir, now.timezone)
      priorReminderMeta = wasReminder ? (state.items[normalizeReminderKey(result.before.block)] ?? null) : undefined
    }
    await write(day.file, day.content, result.content)
    if (options.reminderState) {
      const now = options.reminderState.now()
      if (wasReminder && isReminder) {
        await renameReminderMetadata(options.reminderState.stateDir, result.before.block, result.after.block, now)
      } else if (!wasReminder && isReminder && day.ymd === options.today().ymd) {
        await recordReminderCreated(options.reminderState.stateDir, [result.after.block], now, { reset: true })
      } else if (wasReminder && !isReminder) {
        await deleteReminderMetadata(options.reminderState.stateDir, [result.before.block], now.timezone)
      }
    }
    operations.set(body.requestId, {
      day: day.ymd,
      request,
      before: day.content,
      result,
      priorReminderMeta,
      expires: performance.now() + 10 * 60_000,
      undone: false,
    })
    return c.json({
      view: await options.view(day.ymd),
      undo: body.requestId,
      message: 'Item updated',
      item: result.after,
    })
  })

  app.post('/:ymd/item/edit/undo', async (c) => {
    const body = await bodyOf(c)
    cleanup()
    const operation = typeof body?.id === 'string' ? operations.get(body.id) : undefined
    if (!operation || operation.day !== c.req.param('ymd')) throw new ItemEditError('This undo has expired.')
    const day = await dayFileOf(c, options)
    if (day instanceof Response) return day
    if (!operation.undone) {
      const row =
        day.content === operation.result.content
          ? undefined
          : savedRow(day.content, operation.result.content, day.file, operation.result.after)
      let after =
        day.content === operation.result.content
          ? operation.before
          : replaceEditedBlock(
              day.content,
              { ...operation.result.after, occurrence: row!.occurrence },
              operation.result.before,
            )
      if (day.content !== operation.result.content) {
        const original = DayDocument.fromMarkdown(operation.before).yaml
        const saved = DayDocument.fromMarkdown(operation.result.content).yaml
        const current = DayDocument.fromMarkdown(day.content).yaml
        for (const key of ['todo-order', 'reminder-order'] as const) {
          if (JSON.stringify(original[key]) === JSON.stringify(saved[key])) continue
          if (JSON.stringify(current[key]) !== JSON.stringify(saved[key]))
            throw new ItemEditError('Priority changed after this edit. Review the day before undoing.')
          after = setPlanOrder(after, key, original[key])
        }
      }
      await write(day.file, day.content, after)
      if (options.reminderState) {
        const now = options.reminderState.now()
        const wasReminder = /^reminders$/i.test(operation.result.before.list.trim())
        const isReminder = /^reminders$/i.test(operation.result.after.list.trim())
        if (wasReminder && isReminder) {
          await renameReminderMetadata(
            options.reminderState.stateDir,
            operation.result.after.block,
            operation.result.before.block,
            now,
          )
        } else if (wasReminder && !isReminder && operation.priorReminderMeta !== undefined) {
          await restoreReminderMetadata(
            options.reminderState.stateDir,
            operation.result.before.block,
            operation.priorReminderMeta,
            now.timezone,
          )
        } else if (!wasReminder && isReminder) {
          await deleteReminderMetadata(options.reminderState.stateDir, [operation.result.after.block], now.timezone)
        }
      }
      operation.undone = true
    }
    return c.json(await options.view(day.ymd))
  })
  return app
}
