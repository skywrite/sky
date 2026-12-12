import * as path from 'node:path'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { hold } from '../../../activity.ts'
import {
  isReminder,
  REVIEW_STEPS,
  reviewItemStep,
  type ReviewItem,
  type ReviewChat,
  type ReviewJob,
  type ReviewRecapJob,
  type ReviewRecapSource,
  type ReviewRuntime,
  type ReviewState,
  type ReviewStep,
  type ReviewView,
} from './types.ts'

export interface ReviewInventory {
  decisionsToConfirm?: number
  today: string
  items: ReviewItem[]
  completedMostImportant?: ReviewItem[]
  steps?: ReviewStep[]
  hasDay: boolean
  summarized: boolean
  summaryHref: string | null
  chats?: ReviewChat[]
  /** Number of unfiled meetings dropped because they are older than `dayReview.meetingExpireDays`. */
  expiredMeetingsCount?: number
}
export interface ReviewHost {
  inventory(day: string): Promise<ReviewInventory>
  apply(day: string, item: ReviewItem, values?: Record<string, string>): Promise<void>
  outcome?(day: string, item: ReviewItem, outcome: string): Promise<void>
  carry?(day: string, items: ReviewItem[], today: string, how: 'copy' | 'move'): Promise<void>
  runtime: ReviewRuntime
}

function recapView({ id, title, saved }: ReviewRecapSource, job?: ReviewRecapJob): ReviewJob {
  // A saved file can predate an explicit rerun, including one that failed.
  if (job?.status === 'waiting' || job?.status === 'running' || (job?.force && job.status === 'error'))
    return { id, title, status: job.status, message: job.message }
  if (saved) return { id, title, status: 'done' }
  if (job?.status === 'done')
    return { id, title, status: 'done', message: job.message ?? 'Nothing to recap for this day.' }
  if (job?.status === 'error' || job?.status === 'skipped')
    return { id, title, status: job.status, message: job.message }
  return { id, title, status: 'missing' }
}

function firstStep(steps: ReviewStep[], items: ReviewItem[], inventory: ReviewInventory): ReviewStep {
  return (
    steps.find(
      (step) =>
        (step === 'important' && !inventory.summarized && Boolean(inventory.completedMostImportant?.length)) ||
        items.some((item) => reviewItemStep(item) === step),
    ) ?? (inventory.chats?.length ? 'chat' : 'summary')
  )
}

/** The date is the natural key: one resumable review of one notebook day. */
export class DayReviewStore {
  private readonly workers = new Map<string, Promise<void>>()
  private readonly requested = new Set<string>()
  /** The running summary's Stop, by day. */
  private readonly summaries = new Map<string, AbortController>()
  constructor(
    private readonly dir: string,
    private readonly host: ReviewHost,
  ) {}

  private file(day: string) {
    return path.join(this.dir, `${day}.json`)
  }
  /** Saved recaps are the runs a person started here; whether a recap exists is its file's to say. */
  private async read(day: string): Promise<ReviewState> {
    return (
      (await readJson<ReviewState>(this.file(day))) ?? {
        day,
        paused: true,
        answers: {},
        drafts: {},
        recaps: [],
        summary: { id: 'summary', title: 'Daily summary', status: 'waiting' },
      }
    )
  }
  private async change<T>(day: string, action: (state: ReviewState) => T | Promise<T>): Promise<T> {
    return withProcessLock(path.join(this.dir, `${day}.lock`), async () => {
      const state = await this.read(day)
      const result = await action(state)
      await writeJson(this.file(day), state, 2)
      return result
    })
  }
  async view(day: string): Promise<ReviewView> {
    const [state, inventory, recaps, start] = await Promise.all([
      this.read(day),
      this.host.inventory(day),
      this.host.runtime.recaps(day),
      this.host.runtime.startStatus?.(day),
    ])
    const missingSummary = !inventory.summaryHref && state.summary.status === 'done'
    const items = inventory.items.filter((item) => !state.answers[item.id])
    const steps = inventory.steps ?? [...REVIEW_STEPS]
    const savedStep = state.step && steps.includes(state.step) ? state.step : undefined
    return {
      ...state,
      ...inventory,
      steps,
      start: start ?? null,
      recaps: recaps.map((source) =>
        recapView(
          source,
          state.recaps.find((job) => job.id === source.id),
        ),
      ),
      // Deleting a summary reopens editing; only explicitly reopening review regenerates it.
      paused: missingSummary || state.paused,
      items,
      chats: inventory.chats ?? [],
      step: savedStep ?? firstStep(steps, items, inventory),
      summary: inventory.summaryHref
        ? { ...state.summary, status: 'done' }
        : missingSummary
          ? { id: 'summary', title: 'Daily summary', status: 'waiting' }
          : state.summary,
    }
  }
  async refresh(day: string) {
    const view = await this.view(day)
    if (view.hasDay && !view.paused && !view.items.length && view.summary.status === 'waiting') this.kick(day)
    return view
  }
  /** A prompted open is the return prompt showing in a tab; the day stays offered until a person acts. */
  async open(day: string, { prompted = false }: { prompted?: boolean } = {}) {
    const inventory = await this.host.inventory(day)
    if (day >= inventory.today) throw new Error('Review a previous day. Today is still in progress.')
    if (!prompted) await this.host.runtime.acknowledge(day)
    await this.change(day, (state) => {
      state.paused = false
      if (inventory.summaryHref) {
        state.summary.status = 'done'
        delete state.summary.message
      } else if (state.summary.status === 'done') {
        state.summary.status = 'waiting'
        delete state.summary.message
      }
      const steps = inventory.steps ?? [...REVIEW_STEPS]
      if (!state.step || !steps.includes(state.step)) {
        state.step = firstStep(
          steps,
          inventory.items.filter((item) => !state.answers[item.id]),
          inventory,
        )
      }
      if (!this.workers.has(day)) {
        for (const job of [...state.recaps, state.summary]) {
          if (job.status === 'running') {
            job.status = 'error'
            job.message = 'Sky restarted before this finished. Retry to check the saved result and continue.'
          }
        }
      }
    })
    this.kick(day)
    return this.view(day)
  }
  async close(day: string) {
    await this.change(day, (state) => {
      state.paused = true
    })
  }
  /** Try the automatic start again using its original cutoff. */
  async startAgain(day: string) {
    if (!this.host.runtime.startAgain) throw new Error('Automatic day start is unavailable. Use Start on the day page.')
    await this.host.runtime.startAgain(day)
    return this.view(day)
  }
  async draft(day: string, id: string, values: Record<string, string>) {
    await this.change(day, (state) => {
      state.drafts[id] = values
    })
  }
  async goToStep(day: string, step: ReviewStep, skipIds: string[] = []) {
    await this.change(day, async (state) => {
      if (skipIds.length) {
        const inventory = await this.host.inventory(day)
        const items = skipIds
          .filter((id) => !state.answers[id])
          .map((id) => inventory.items.find((item) => item.id === id))
        if (items.some((item) => !item))
          throw new Error('Some items changed. Refresh the review before skipping this step.')
        for (const item of items as ReviewItem[]) {
          state.answers[item.id] = { item, result: 'skipped' }
          if (item.kind !== 'important') delete state.drafts[item.id]
        }
      }
      state.step = step
    })
    this.kick(day)
    return this.view(day)
  }
  /** An explicit outcome stays on the reviewed day's row, independently of its completion or copy. */
  async saveOutcome(day: string, id: string, outcome: string) {
    await this.change(day, async (state) => {
      const inventory = await this.host.inventory(day)
      const item = [...inventory.items, ...(inventory.completedMostImportant ?? [])].find((row) => row.id === id)
      if (!item || item.kind !== 'important' || state.answers[id])
        throw new Error('This Most Important changed. Refresh the review before adding an outcome.')
      if (item.blocked) throw new Error(`${item.title}: ${item.blocked}`)
      if (!this.host.outcome) throw new Error('Saving an outcome is unavailable.')
      try {
        await this.host.outcome(day, item, outcome)
      } catch (error) {
        throw new Error(`${item.title}: ${(error as Error).message}`)
      }
      delete state.drafts[id]
    })
    return this.view(day)
  }
  /** Most Importants and to-dos are copied. A reminder lives on one day at a time. */
  async carry(day: string, ids: string[], how: 'copy' | 'move') {
    const failure = await this.change(day, async (state) => {
      const pending = ids.filter((id) => !state.answers[id])
      if (!pending.length) return
      const inventory = await this.host.inventory(day)
      const items = pending.map((id) => inventory.items.find((item) => item.id === id))
      if (
        items.some(
          (item) =>
            !item || (item.kind !== 'carry' && item.kind !== 'important') || isReminder(item) !== (how === 'move'),
        )
      )
        throw new Error('The selected tasks changed. Refresh the review before bringing them to today.')
      const selected = items as ReviewItem[]
      const blocked = selected.filter((item) => item.blocked && !item.canCopy)
      if (blocked.length) throw new Error(blocked.map((item) => `${item.title}: ${item.blocked}`).join('\n'))
      if (!this.host.carry) throw new Error('Bringing tasks to today is unavailable.')
      const batches = selected.filter((item) => item.kind === 'important').map((item) => [item])
      const ordinary = selected.filter((item) => item.kind === 'carry')
      if (ordinary.length) batches.push(ordinary)
      const result = how === 'copy' ? 'copied' : 'moved'
      for (const batch of batches) {
        try {
          await this.host.carry(day, batch, inventory.today, how)
        } catch (error) {
          // Persist the earlier copies so a retry only needs to finish the remaining items.
          return error as Error
        }
        for (const item of batch) {
          state.answers[item.id] = { item, result, target: inventory.today }
          delete state.drafts[item.id]
        }
      }
    })
    this.kick(day)
    if (failure) throw failure
    return this.view(day)
  }
  async answer(day: string, id: string, action: 'skip' | 'apply' | 'restore', values?: Record<string, string>) {
    await this.change(day, async (state) => {
      if (action === 'restore') {
        delete state.answers[id]
        return
      }
      if (state.answers[id]) return
      const inventory = await this.host.inventory(day)
      const item = inventory.items.find((item) => item.id === id)
      if (!item) throw new Error('This item changed or was already handled elsewhere. Refresh the review.')
      if (action === 'apply') {
        if (item.blocked) throw new Error(`${item.title}: ${item.blocked}`)
        try {
          await this.host.apply(day, item, values)
        } catch (error) {
          throw new Error(`${item.title}: ${(error as Error).message}`)
        }
      }
      state.answers[id] = { item, result: action === 'skip' ? 'skipped' : 'done' }
      if (item.kind !== 'important' || action !== 'skip') delete state.drafts[id]
    })
    this.kick(day)
    return this.view(day)
  }
  async retry(day: string, id: string) {
    await this.change(day, (state) => {
      const job = [...state.recaps, state.summary].find((job) => job.id === id)
      if (!job || (job.status !== 'error' && job.status !== 'stopped'))
        throw new Error('Only a failed or stopped job can be retried.')
      job.status = 'waiting'
      delete job.message
    })
    this.kick(day)
    return this.view(day)
  }
  /** Ordinary runs fill missing recaps. Only an explicit rerun refreshes a completed one. */
  runRecaps(day: string, ids: string[], options?: { force?: boolean }) {
    return this.markRecaps(day, ids, options?.force ? 'rerun' : 'run')
  }
  /** Lets the summary go ahead without the listed missing or failed recaps. */
  skipRecaps(day: string, ids: string[]) {
    return this.markRecaps(day, ids, 'skip')
  }
  private async markRecaps(day: string, ids: string[], action: 'run' | 'rerun' | 'skip') {
    await this.change(day, async (state) => {
      const sources = await this.host.runtime.recaps(day)
      for (const source of sources.filter(({ id }) => ids.includes(id))) {
        const job = state.recaps.find((job) => job.id === source.id)
        const { status } = recapView(source, job)
        if (status === 'waiting' || status === 'running' || (status === 'done' && action !== 'rerun')) continue
        const force = action === 'rerun' || (action === 'run' && job?.force)
        const next: ReviewRecapJob = {
          id: source.id,
          title: source.title,
          status: action === 'skip' ? 'skipped' : 'waiting',
          ...(force && { force: true }),
        }
        state.recaps = [...state.recaps.filter((job) => job.id !== source.id), next]
      }
    })
    this.kick(day)
    return this.view(day)
  }
  /** Stop ends the running summary before it writes; it then waits for Start again, through closing and reopening. */
  async stop(day: string, id: string) {
    await this.change(day, (state) => {
      if (id !== state.summary.id) throw new Error('Only the summary can be stopped.')
      if (state.summary.status !== 'running') throw new Error('The summary is not running.')
      state.summary.status = 'stopped'
      state.summary.message = 'Stopped. Nothing was written.'
    })
    this.summaries.get(day)?.abort()
    return this.view(day)
  }
  private kick(day: string) {
    if (this.workers.has(day)) {
      this.requested.add(day)
      return
    }
    const release = hold('reviewing a day')
    const worker = this.run(day)
      .catch(async (error: unknown) => {
        await this.change(day, (state) => {
          state.summary.status = 'error'
          state.summary.message = (error as Error).message
        })
      })
      .finally(() => {
        this.workers.delete(day)
        release()
        if (this.requested.delete(day)) this.kick(day)
      })
    this.workers.set(day, worker)
  }
  async settled(day: string) {
    while (this.workers.has(day)) await this.workers.get(day)
  }

  private async run(day: string) {
    let view = await this.view(day)
    if (!view.hasDay) return
    const recaps = await this.change(day, (state) => {
      const waiting = state.recaps.filter((job) => job.status === 'waiting')
      for (const job of waiting) job.status = 'running'
      return waiting
    })
    await Promise.all(
      recaps.map(async (recap) => {
        try {
          const message = await this.host.runtime.recap(recap.id, day, { force: recap.force })
          await this.change(day, (state) => {
            Object.assign(
              state.recaps.find((job) => job.id === recap.id)!,
              { status: 'done', message },
            )
          })
        } catch (error) {
          await this.change(day, (state) => {
            Object.assign(
              state.recaps.find((job) => job.id === recap.id)!,
              { status: 'error', message: (error as Error).message },
            )
          })
        }
      }),
    )
    // Re-read after all recaps finish, including any intervening choices or pause.
    // Every recap is ready, ran with nothing to recap, or was skipped by the person before the summary starts.
    view = await this.view(day)
    if (
      view.paused ||
      view.items.length ||
      view.recaps.some((job) => job.status !== 'done' && job.status !== 'skipped') ||
      view.summary.status !== 'waiting'
    )
      return
    const start = await this.change(day, async (state) => {
      if (state.paused || state.summary.status !== 'waiting') return false
      if (state.recaps.some((job) => job.status === 'waiting' || job.status === 'running')) return false
      const inventory = await this.host.inventory(day)
      // Give the person looking at completed priorities a chance to record their outcomes before closing the day.
      if (state.step === 'important' && inventory.completedMostImportant?.length) return false
      if (inventory.items.some((item) => !state.answers[item.id]) || inventory.summaryHref) return false
      state.summary.status = 'running'
      return true
    })
    if (!start) return
    const abort = new AbortController()
    this.summaries.set(day, abort)
    try {
      await this.host.runtime.summarize(day, abort.signal)
      await this.change(day, (state) => {
        state.summary.status = 'done'
        delete state.summary.message
      })
    } catch (error) {
      // A stopped run's outcome is the stop's; the state already says so.
      if (abort.signal.aborted) return
      await this.change(day, (state) => {
        state.summary.status = 'error'
        state.summary.message = (error as Error).message
      })
    } finally {
      this.summaries.delete(day)
    }
  }
}
