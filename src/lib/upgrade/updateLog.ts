/**
 * Every update this installation finished, each with what it brought. An agent shows the list in Settings → Updates.
 *
 * The updater only writes its history, so nothing here can fail or delay an update. This reads that history afterwards
 * and keeps its own longer list. A model describes what is new once per update, while the service runs.
 */

import * as path from 'node:path'
import type { CodingHarness } from '#lib/coding/desktop.ts'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { paused } from './gate.ts'
import { isCommit } from './git.ts'
import { readPlan } from './plan.ts'
import type { Assessment } from './review.ts'
import { nowMs, type Installation } from './state.ts'
import { history, type UpdateEvent } from './status.ts'
import { changedFiles, type UpdateAbility, type UpdateSummary, whatsNew } from './whatsNew.ts'

export type { UpdateAbility, UpdateSummary }

type NotebookChange = Pick<Assessment['changes'][number], 'kind' | 'from' | 'to'>

export interface FinishedUpdate {
  id: string
  at: number
  /** The build it replaced and the one it installed. */
  from: string
  to: string
  files: number
  /** 'off' when it wasn't allowed to change the notebook. Null when its plan can no longer be read. */
  migration: 'off' | { notes: number; changes: NotebookChange[]; inspector?: CodingHarness } | null
  /** Structured summary (abilities + improvements). Present once described in the current format. */
  summary?: UpdateSummary
  /** Legacy flat headlines from earlier versions; kept visible until re-described into `summary`. */
  news?: string[]
  /** How often reading the difference has failed, and when to try again. */
  failures?: number
  retryAt?: number
  /** The owner went back to the build before it. */
  undone?: boolean
}

const minute = 60_000
/** An installation that already has a history starts with its latest updates. Each one costs a model call. */
const FIRST_UPDATES = 10
const MAX_UPDATES = 200

const logFile = (install: Installation) => path.join(install.state, 'updates.json')
const locked = <T>(install: Installation, run: () => Promise<T>) =>
  withProcessLock(path.join(install.state, 'updates-lock'), run)

/** The events that say which build was left installed. */
const installed = (event: UpdateEvent) => (event.phase === 'updated' || event.phase === 'restored') && !!event.target

/** The next build after this update was the one before it. */
function wasUndone(update: FinishedUpdate, events: UpdateEvent[]) {
  const next = events.filter((event) => event.at > update.at && installed(event)).at(-1)
  return next?.phase === 'restored' && next.target === update.from
}

async function finished(
  install: Installation,
  event: UpdateEvent,
  earlier: UpdateEvent[],
): Promise<FinishedUpdate | null> {
  const to = event.target
  if (!to || !isCommit(to)) return null
  const plan = event.plan ? await readPlan(install, event.plan).catch(() => null) : null
  // Older histories don't name the build an update replaced. It is the one the entry before it left installed.
  const before = earlier.find(installed)?.target
  const from = event.from ?? plan?.range.buildHead ?? before
  if (!from || !isCommit(from)) return null
  const files = await changedFiles(install.code, from, to).catch(() => null)
  if (files === null) return null
  const changes = plan?.assessment.changes.map(({ kind, from, to }) => ({ kind, from, to })) ?? []
  const migration = event.migratePending
    ? null
    : !event.plan
      ? 'off'
      : plan
        ? { notes: plan.edits.length, changes, ...(plan.inspector && { inspector: plan.inspector }) }
        : null
  return { id: event.id, at: event.at, from, to, files, migration }
}

/** The finished updates, newest first, with any that finished since the last look. */
export async function updateLog(install: Installation): Promise<FinishedUpdate[]> {
  const events = await history(install)
  if (!events.length) return (await readJson<FinishedUpdate[]>(logFile(install))) ?? []
  return locked(install, async () => {
    const saved = await readJson<FinishedUpdate[]>(logFile(install))
    const updates = saved ? saved.map((entry) => ({ ...entry })) : []
    const latest = updates[0]?.at ?? 0
    const fresh: FinishedUpdate[] = []
    for (const [index, event] of events.entries()) {
      if (event.at <= latest || (!saved && fresh.length === FIRST_UPDATES)) break
      if (event.phase !== 'updated') continue
      const update = await finished(install, event, events.slice(index + 1))
      if (update) fresh.push(update)
    }
    let merged = false
    const kept: FinishedUpdate[] = []
    const pool = [...fresh, ...updates]
    // Merge a Stage 2 post-boot migration (from === to) onto the Stage 1 code update that landed on `to`.
    const consumed = new Set<string>()
    for (const [i, entry] of fresh.entries()) {
      if (entry.from !== entry.to || !entry.migration || entry.migration === 'off') continue
      const target = pool
        .slice(i + 1)
        .find((older) => older.to === entry.to && older.from !== entry.to && older.migration === null)
      if (!target) continue
      target.migration = entry.migration
      consumed.add(entry.id)
      merged = true
    }
    for (const entry of fresh) {
      if (!consumed.has(entry.id)) kept.push(entry)
    }
    const list = [...kept, ...updates].slice(0, MAX_UPDATES)
    const undone = list.slice(0, kept.length + 1).filter((update) => !update.undone && wasUndone(update, events))
    for (const update of undone) update.undone = true
    if (fresh.length || undone.length || merged) await writeJson(logFile(install), list)
    return list
  })
}

const change = (install: Installation, id: string, next: Partial<FinishedUpdate>) =>
  locked(install, async () => {
    const list = (await readJson<FinishedUpdate[]>(logFile(install))) ?? []
    await writeJson(
      logFile(install),
      list.map((update) => (update.id === id ? { ...update, ...next } : update)),
    )
  })

/** Whether a structured summary carries at least one ability or improvement note. */
export const hasSummary = (summary?: UpdateSummary | null): summary is UpdateSummary =>
  !!summary && (summary.abilities.length > 0 || !!summary.improved)

/**
 * Needs a description in the current structured format. Legacy `news`-only entries re-describe in the background while
 * keeping their existing headlines visible until replaced.
 */
const needsSummary = ({ files, summary, undone }: FinishedUpdate) => files > 0 && !hasSummary(summary) && !undone

export type ReadDifference = (code: string, from: string, to: string) => Promise<UpdateSummary | null>

/** Read the newest update that has no structured summary yet. False when there is none to read now. */
export async function describeNext(
  install: Installation,
  read: ReadDifference,
  onError: (error: unknown) => void,
): Promise<boolean> {
  const next = (await updateLog(install)).find((update) => needsSummary(update) && (update.retryAt ?? 0) <= nowMs())
  if (!next) return false
  try {
    const summary = await read(install.code, next.from, next.to)
    if (!hasSummary(summary)) throw new Error('The update has no description.')
    await change(install, next.id, { summary, news: undefined, failures: undefined, retryAt: undefined })
  } catch (error) {
    const failures = (next.failures ?? 0) + 1
    const wait = Math.min(10 * minute * 2 ** (failures - 1), 60 * minute)
    await change(install, next.id, { failures, retryAt: nowMs() + wait })
    onError(error)
  }
  return true
}

/** The updater restarts the service before it records the result, so look every minute, not only at the start. */
export function describeUpdates(
  install: Installation,
  options: {
    /** Only an agent shows this list. Its identity can arrive after the service starts. */
    wanted: () => boolean
    /** Keep the next update and a restart waiting while a model reads this one. */
    hold: () => () => void
    onError: (error: unknown) => void
    read?: ReadDifference
  },
): () => void {
  const read: ReadDifference = async (...args) => {
    const release = options.hold()
    try {
      return await (options.read ?? whatsNew)(...args)
    } finally {
      release()
    }
  }
  let running = false
  let stopped = false
  const run = async () => {
    if (running || !options.wanted()) return
    running = true
    try {
      while (!stopped && !paused(install.root) && (await describeNext(install, read, options.onError)));
    } catch (error) {
      options.onError(error)
    } finally {
      running = false
    }
  }
  const timer = setInterval(run, minute)
  void run()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}
