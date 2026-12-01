import * as path from 'node:path'
import { Hono, type Context } from 'hono'
import { appendTaskBlock } from '#lib/nbfs/fileTaskItems.ts'
import { listRow } from '#lib/nbfs/listBlocks.ts'
import { writePlanningChanges as writeChanges } from '#lib/nbfs/planningChanges.ts'
import {
  priorityGroupOf,
  priorityOrderKey,
  rebasePriorityOrder,
  priorityAddressKey,
  priorityOrderRows,
  priorityOrderRevision,
} from '#lib/nbfs/priorityOrder.ts'
import {
  deleteReminderMetadata,
  normalizeReminderKey,
  readReminderState,
  recordReminderCreated,
  restoreReminderMetadata,
  type ReminderMetadata,
} from '#lib/nbfs/reminderState.ts'
import { emptySchedule, scheduledBlock } from '#lib/nbfs/scheduledItems.ts'
import { taskDestination, taskFiling, type TaskFiling } from '#lib/nbfs/taskDestination.ts'
import { readOptional, withLock } from '#lib/outbox/files.ts'
import { workstreamDayReference } from '#lib/workstreams/day.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { hasDaySummary } from '#shared/nbfs/daySummary.ts'
import { PlainDate, Week } from '#universal/dates/nbdt/mod.ts'
import { editPlanItem, ItemEditError, planSection, planSections } from './editingText.ts'
import type { DayEditFields } from './editingTypes.ts'
import isDay from './isDay.ts'
import { bodyOf, dayFileOf, type ItemRoutesOptions } from './itemContext.ts'
import { orderPlanList, planOrder, setPlanOrder } from './order.ts'
import {
  arrangeBlocks,
  blockRaw,
  blockRevision,
  checkedBlock,
  insertBlock,
  removeBlock,
  savedRow,
} from './organizingText.ts'
import { dayItemKey, type DayItemAddress } from './organizingTypes.ts'
import { moveItemMarkdown } from './planningText.ts'

interface Change {
  file: string
  before: string | undefined
  after: string | undefined
}
interface MovedBlock {
  before: { list: string; raw: string; block: string; index: number; occurrence?: number }
  after: { file: string; list: string; raw: string; block: string; occurrence: number }
}
interface Operation {
  day: string
  request: string
  changes: Change[]
  message: string
  expires: number
  undone: boolean
  target?: string
  filed?: TaskFiling
  moved?: MovedBlock[]
  priorReminderMeta?: Array<{ block: string; meta: ReminderMetadata | null }>
  lists?: string[]
}

const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value)
function addresses(value: unknown, limit = 100): DayItemAddress[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > limit ||
    !value.every(
      (item) =>
        item &&
        typeof item.list === 'string' &&
        typeof item.raw === 'string' &&
        (item.occurrence === undefined || (Number.isSafeInteger(item.occurrence) && item.occurrence >= 0)) &&
        typeof item.revision === 'string' &&
        /^[a-f0-9]{64}$/.test(item.revision),
    )
  )
    throw new ItemEditError(`Select up to ${limit} items from the current day.`, 400)
  if (new Set(value.map((item) => dayItemKey({ ...item, raw: item.raw.split(/\r?\n/)[0] }))).size !== value.length)
    throw new ItemEditError('Select each item only once.', 400)
  return value as DayItemAddress[]
}

function orderAddedItems(before: string, after: string, lists: Iterable<string>): string {
  for (const list of lists) {
    const existing = new Set(planSection(before, list)?.rows.map((row) => row.raw))
    // Preserve restored order unless newer items need the restored sorting preference.
    if (planSection(after, list)?.rows.some((row) => row.raw && !existing.has(row.raw)))
      after = orderPlanList(after, list)
  }
  return after
}

/** Whether a list already holds this block, whichever bullet, indent or line endings its file uses. */
function listHasBlock(content: string | undefined, list: string, block: string): boolean {
  const words = (text: string) =>
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .join('\n')
      .replace(/^[-*+]\s+/, '')
  return Boolean(content && planSection(content, list)?.rows.some((row) => words(row.block) === words(block)))
}

export function createDayOrganizer(options: ItemRoutesOptions) {
  const routes = new Hono()
  const operations = new Map<string, Operation>()
  const cleanup = () => {
    for (const [id, operation] of operations) if (operation.expires < performance.now()) operations.delete(id)
    while (operations.size > 200) operations.delete(operations.keys().next().value!)
  }
  const remember = (id: string, operation: Omit<Operation, 'expires' | 'undone'>) => {
    operations.set(id, { ...operation, expires: performance.now() + 10 * 60_000, undone: false })
  }
  const previous = (id: string, day: string, request: string) => {
    cleanup()
    const operation = operations.get(id)
    if (operation && (operation.day !== day || operation.request !== request || operation.undone))
      throw new ItemEditError('This request has already been used. Start a new action.')
    return operation
  }
  const response = async (c: Context, id: string) => {
    const operation = operations.get(id)!
    return c.json({
      view: await options.view(operation.day),
      undo: id,
      undoRoute: 'organize/undo',
      message: operation.message,
      date: operation.target,
      href: operation.target
        ? operation.filed === 'schedule'
          ? `/week/${Week.of(operation.target)}`
          : `/${operation.target}`
        : undefined,
      item: operation.moved?.[0]?.after,
    })
  }
  const lockedTarget = <T>(ymd: string, filed: TaskFiling, run: () => Promise<T>): Promise<T> =>
    options.workstreams
      ? withLock(
          path.join(options.workstreams.stateDir, filed === 'schedule' ? 'schedule.lock' : `day-${ymd}.lock`),
          run,
        )
      : run()
  routes.onError((error, c) => c.json({ error: error.message }, error instanceof ItemEditError ? error.status : 500))

  /** `copy` adds the items to the destination and leaves the source day as it was. */
  const move = async (
    c: Context,
    input: { items: DayItemAddress[]; date: string; requestId: string; edit?: DayEditFields; copy?: boolean },
  ) => {
    const selected = addresses(input.items)
    if (!validId(input.requestId) || !isDay(input.date)) throw new ItemEditError('Choose a date for these items.', 400)
    const today = options.today().ymd
    if (input.date < today || input.date === c.req.param('ymd'))
      throw new ItemEditError('Choose today or a future date different from this day.', 400)
    const day = await dayFileOf(c, options)
    if (day instanceof Response) return day
    const request = JSON.stringify(input)
    if (previous(input.requestId, day.ymd, request)) return response(c, input.requestId)
    const date = new PlainDate(input.date)
    const filed = taskFiling(date, new PlainDate(today))
    return lockedTarget(input.date, filed, async () => {
      const destinations = new Map<string, Change>()
      // Sort by source position, so selection order never changes the order of moved tasks.
      const rows = selected
        .map((address) => {
          if (workstreamDayReference(address.raw))
            throw new ItemEditError('Schedule linked activities from their workstream.')
          return { address, row: checkedBlock(day.content, day.file, address) }
        })
        .sort((a, b) => a.row.from - b.row.from)
      const moved: MovedBlock[] = []
      for (const { address, row } of rows) {
        const edited = input.edit
          ? editPlanItem(day.content, address.list, address.raw, input.edit, address.occurrence).after
          : null
        if (
          edited &&
          (workstreamDayReference(edited.raw) || DayDocument.isItemDone(edited.raw) !== DayDocument.isItemDone(row.raw))
        )
          throw new ItemEditError(
            'Use the checkbox for completion and add linked activities from their workstream.',
            400,
          )
        const list = edited?.list ?? address.list
        const destination = taskDestination({ DIR_TIME: options.timeDir }, date, new PlainDate(today), list)
        const file = destination.file
        let change = destinations.get(file)
        if (!change) {
          const before = await readOptional(file)
          const after =
            before ?? (filed === 'day' ? DayDocument.createFutureDay(date).toMarkdown() : emptySchedule(list))
          if (filed === 'day' && !options.allowSummarizedEdits?.() && (await hasDaySummary(file)))
            throw new ItemEditError(
              'The destination day has a saved summary. Choose another date or remove its summary.',
            )
          change = { file, before, after }
          destinations.set(file, change)
        }
        const block = moveItemMarkdown(edited?.block ?? row.block, day.content, day.file, file)
        // The source row stays, so nothing else stops a repeated copy, or a recurring task, from stacking up here.
        if (input.copy && listHasBlock(change.before, destination.list, block)) continue
        const raw = blockRaw(filed === 'schedule' ? scheduledBlock(block, list) : block)
        const occurrence =
          planSection(change.after!, destination.list)?.rows.filter((row) => row.raw === raw).length ?? 0
        change.after = appendTaskBlock(change.after!, date, list, block, filed === 'schedule')
        moved.push({
          before: {
            list: address.list,
            raw: row.raw,
            block: row.block,
            index: row.index,
            occurrence: address.occurrence,
          },
          after: {
            file,
            list: destination.list,
            raw,
            occurrence,
            block: listRow(change.after, destination.list, raw, occurrence).block,
          },
        })
      }
      const changes = [...destinations.values()]
      if (!input.copy) {
        let source = day.content
        // Remove later occurrences first so earlier duplicates retain their validated addresses.
        for (const { address } of [...rows].reverse())
          source = removeBlock(source, address.list, address.raw, address.occurrence)
        source = rebasePriorityOrder(
          day.content,
          source,
          rows.map(({ address }) => ({ before: address })),
        )
        changes.push({ file: day.file, before: day.content, after: source })
      }
      // Keep a destination copy before removing anything from the source.
      let priorReminderMeta: Array<{ block: string; meta: ReminderMetadata | null }> | undefined
      const reminderMoves = moved.filter(
        (item) => /^reminders$/i.test(item.before.list.trim()) || /^reminders$/i.test(item.after.list.trim()),
      )
      if (options.reminderState && reminderMoves.length > 0) {
        const now = options.reminderState.now()
        const state = await readReminderState(options.reminderState.stateDir, now.timezone)
        priorReminderMeta = reminderMoves.map((item) => ({
          block: item.before.block,
          meta: state.items[normalizeReminderKey(item.before.block)] ?? null,
        }))
      }
      await writeChanges(changes, options.writePlanning)
      if (options.reminderState && reminderMoves.length > 0) {
        const now = options.reminderState.now()
        // Rescheduling a reminder to a future date resets its clock (clears prior age so it starts fresh later).
        if (!input.copy && input.date > today) {
          const toClear = reminderMoves.flatMap((item) => [item.before.block, item.after.block])
          await deleteReminderMetadata(options.reminderState.stateDir, toClear, now.timezone)
        } else if (input.date === today) {
          const toReset = reminderMoves
            .filter((item) => /^reminders$/i.test(item.after.list.trim()))
            .map((item) => item.after.block)
          if (toReset.length > 0) {
            await recordReminderCreated(options.reminderState.stateDir, toReset, now, { reset: true })
          }
        }
      }
      const when = input.date === new PlainDate(today).addDays(1).ymd ? 'tomorrow' : input.date
      remember(input.requestId, {
        day: day.ymd,
        request,
        changes,
        moved,
        priorReminderMeta,
        target: input.date,
        filed,
        message: `${moved.length} ${moved.length === 1 ? 'item' : 'items'} ${filed === 'schedule' ? 'scheduled for' : input.copy ? 'copied to' : 'moved to'} ${when}`,
      })
      return response(c, input.requestId)
    })
  }

  routes.post('/:ymd/item/organize/move', async (c) => {
    const body = await bodyOf(c)
    if (!body || typeof body.date !== 'string' || !validId(body.requestId))
      throw new ItemEditError('Select items and choose their destination date.', 400)
    return move(c, {
      items: addresses(body.items),
      date: body.date,
      requestId: body.requestId,
      copy: body.copy === true,
    })
  })

  routes.post('/:ymd/item/organize/reorder', async (c) => {
    const body = await bodyOf(c)
    if (!body || typeof body.list !== 'string' || !validId(body.requestId))
      throw new ItemEditError('Choose a list to reorder.', 400)
    const requested = addresses(body.items)
    if (requested.some((item) => item.list !== body.list))
      throw new ItemEditError('Reorder items within the same list and category.', 400)
    const day = await dayFileOf(c, options)
    if (day instanceof Response) return day
    const request = JSON.stringify({ list: body.list, items: requested })
    if (previous(body.requestId, day.ymd, request)) return response(c, body.requestId)
    const rows = planSection(day.content, body.list)?.rows.filter((row) => row.raw) ?? []
    if (rows.length !== requested.length) throw new ItemEditError('The list changed. Review it before reordering.')
    const ordered = requested.map((item) => checkedBlock(day.content, day.file, item))
    let after = arrangeBlocks(day.content, rows, ordered)
    if (/commitments$/i.test(body.list)) {
      if (planOrder(day.content).commitmentsOrder !== 'manual')
        throw new ItemEditError('Choose Manual order before dragging commitments.')
    } else if (!/^reminders$/i.test(body.list))
      after = setPlanOrder(after, 'manual-order', [...new Set([...planOrder(after).manualOrder, body.list])])
    const changes = [{ file: day.file, before: day.content, after }]
    await writeChanges(changes, options.writePlanning)
    remember(body.requestId, { day: day.ymd, request, changes, lists: [body.list], message: 'Order updated' })
    return response(c, body.requestId)
  })

  routes.post('/:ymd/item/organize/order', async (c) => {
    const body = await bodyOf(c)
    if (!body || !['time', 'manual'].includes(String(body.order)) || !validId(body.requestId))
      throw new ItemEditError('Choose Time or Manual order.', 400)
    const day = await dayFileOf(c, options)
    if (day instanceof Response) return day
    const request = JSON.stringify({ order: body.order })
    if (previous(body.requestId, day.ymd, request)) return response(c, body.requestId)
    let after = setPlanOrder(day.content, 'commitments-order', body.order)
    const lists = planSections(day.content)
      .map((section) => section.title)
      .filter((list) => /commitments$/i.test(list))
    for (const list of lists) after = orderPlanList(after, list)
    const changes = [{ file: day.file, before: day.content, after }]
    await writeChanges(changes, options.writePlanning)
    remember(body.requestId, {
      day: day.ymd,
      request,
      changes,
      lists,
      message: body.order === 'manual' ? 'Commitments use manual order' : 'Commitments sorted by time',
    })
    return response(c, body.requestId)
  })

  routes.post('/:ymd/item/organize/priority', async (c) => {
    const body = await bodyOf(c)
    if (
      !body ||
      !validId(body.requestId) ||
      typeof body.revision !== 'string' ||
      (body.group !== undefined && !['todos', 'reminders'].includes(String(body.group)))
    )
      throw new ItemEditError('Refresh the list before changing its priority.', 400)
    const group = body.group === 'reminders' ? 'reminders' : 'todos'
    const label = group === 'reminders' ? 'Reminders' : 'To-dos'
    const requested = addresses(body.items, 2000)
    if (requested.some((item) => priorityGroupOf(item.list) !== group))
      throw new ItemEditError(`Reorder ${label} within their own list. Most Important stays separate.`, 400)
    const day = await dayFileOf(c, options)
    if (day instanceof Response) return day
    const request = JSON.stringify({
      group,
      items: requested,
      revision: body.revision,
      moved: body.moved,
      reset: body.reset,
    })
    if (previous(body.requestId, day.ymd, request)) return response(c, body.requestId)
    const rows = priorityOrderRows(day.content, group)
    if (rows.length !== requested.length || body.revision !== priorityOrderRevision(day.content, group))
      throw new ItemEditError(`The ${label} list or its priority changed. Refresh it before reordering.`)
    const byAddress = new Map(rows.map((row) => [priorityAddressKey(row), row]))
    if (body.moved !== undefined && (typeof body.moved !== 'string' || !byAddress.has(body.moved)))
      throw new ItemEditError(`Choose a current item from ${label} to change its priority.`, 400)
    const entries = requested.map((item) => {
      checkedBlock(day.content, day.file, item)
      const row = byAddress.get(priorityAddressKey(item))
      if (!row) throw new ItemEditError(`An item in ${label} changed. Refresh the list before reordering.`)
      return { ...row.entry, manual: body.moved === undefined || body.moved === priorityAddressKey(row) || row.manual }
    })
    const after = setPlanOrder(day.content, priorityOrderKey(group), body.reset === true ? undefined : entries)
    const changes = [{ file: day.file, before: day.content, after }]
    await writeChanges(changes, options.writePlanning)
    remember(body.requestId, { day: day.ymd, request, changes, message: `${label} priority updated` })
    return response(c, body.requestId)
  })

  routes.post('/:ymd/item/organize/undo', async (c) => {
    const body = await bodyOf(c)
    cleanup()
    const operation = typeof body?.id === 'string' ? operations.get(body.id) : undefined
    if (!operation || operation.day !== c.req.param('ymd')) throw new ItemEditError('This undo has expired.')
    const day = await dayFileOf(c, options)
    if (day instanceof Response) return day
    if (operation.undone) return c.json(await options.view(day.ymd))
    const undo = async () => {
      const changes: Change[] = []
      for (const change of operation.changes) {
        const current = await readOptional(change.file)
        if (current === undefined)
          throw new ItemEditError('A day file was removed. The change cannot be undone automatically.')
        if (!options.allowSummarizedEdits?.() && (await hasDaySummary(change.file)))
          throw new ItemEditError('A day has a saved summary. Remove its summary before undoing this change.')
        let after = change.before
        if (current !== change.after) {
          after = current
          if (operation.moved) {
            if (change.file === day.file) {
              for (const item of [...operation.moved].sort((a, b) => a.before.index - b.before.index)) {
                if (
                  blockRevision(item.before.block, current, change.file) !==
                  blockRevision(item.before.block, change.before!, change.file)
                )
                  throw new ItemEditError('A source link changed. Review the day before undoing.')
                after = insertBlock(after, item.before.list, item.before.block, item.before.index)
              }
              after = orderAddedItems(change.before!, after, new Set(operation.moved.map((item) => item.before.list)))
              for (const key of ['todo-order', 'reminder-order'] as const) {
                const oldOrder = DayDocument.fromMarkdown(change.before!).yaml[key]
                const savedOrder = DayDocument.fromMarkdown(change.after!).yaml[key]
                if (JSON.stringify(oldOrder) !== JSON.stringify(savedOrder)) {
                  if (JSON.stringify(DayDocument.fromMarkdown(current).yaml[key]) !== JSON.stringify(savedOrder))
                    throw new ItemEditError('Priority changed after this move. Review the day before undoing.')
                  after = setPlanOrder(after, key, oldOrder)
                }
              }
            } else {
              const rows = operation.moved
                .filter((item) => item.after.file === change.file)
                .map((item) => ({ item, row: savedRow(current, change.after!, change.file, item.after) }))
                .sort((a, b) => b.row.from - a.row.from)
              for (const { item, row } of rows)
                after = removeBlock(after, item.after.list, item.after.raw, row.occurrence)
            }
          } else {
            for (const list of operation.lists ?? []) {
              const original = planSection(change.before!, list)?.rows.filter((row) => row.raw) ?? []
              const saved = planSection(change.after!, list)?.rows.filter((row) => row.raw) ?? []
              const names = new Set(saved.map((row) => row.raw))
              const slots = planSection(after, list)?.rows.filter((row) => names.has(row.raw)) ?? []
              if (
                slots.length !== saved.length ||
                slots.some(
                  (row, i) =>
                    blockRevision(row.block, after!, change.file) !==
                    blockRevision(saved[i].block, change.after!, change.file),
                )
              )
                throw new ItemEditError('This list changed again. Its order cannot be undone automatically.')
              after = arrangeBlocks(after, slots, original)
            }
            for (const key of ['manual-order', 'commitments-order', 'todo-order', 'reminder-order'] as const) {
              const oldValue = DayDocument.fromMarkdown(change.before!).yaml[key]
              const savedValue = DayDocument.fromMarkdown(change.after!).yaml[key]
              const currentValue = DayDocument.fromMarkdown(current).yaml[key]
              if (JSON.stringify(oldValue) === JSON.stringify(savedValue)) continue
              if (JSON.stringify(savedValue) !== JSON.stringify(currentValue))
                throw new ItemEditError('The ordering preference changed again. It cannot be undone automatically.')
              after = setPlanOrder(after, key, oldValue)
            }
            after = orderAddedItems(change.before!, after, operation.lists ?? [])
          }
        }
        changes.push({ file: change.file, before: current, after })
      }
      // Restore the original day before deleting its destination copies.
      await writeChanges(changes.reverse(), options.writePlanning)
      if (options.reminderState && operation.priorReminderMeta?.length) {
        const tz = options.reminderState.now().timezone
        for (const entry of operation.priorReminderMeta) {
          await restoreReminderMetadata(options.reminderState.stateDir, entry.block, entry.meta, tz)
        }
      }
      operation.undone = true
      return c.json(await options.view(day.ymd))
    }
    return operation.target ? lockedTarget(operation.target, operation.filed ?? 'day', undo) : undo()
  })
  return { routes, move }
}

export type DayOrganizer = ReturnType<typeof createDayOrganizer>
