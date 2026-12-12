/**
 * Changes made while the Mac is out of reach, kept on this device until it answers.
 *
 * The Mac stays the only writer of the notebook. A tick or a new to-do made with no connection is
 * kept here as what the person did, shown on the day at once (day/waitingDay.ts), and sent through
 * the day's own routes once the Mac answers (replay.ts). The list is one file in the browser's
 * private file system for this site, so it is still there when the app is opened again.
 */

import type { DayPlanInput } from '../../../service/handler/day/planningTypes.ts'

/** A row as the Mac addresses it, with its words for a message about it. */
export interface WaitingRow {
  list: string
  raw: string
  occurrence?: number
  revision?: string
  text: string
}

/** Why the Mac refused a change. A refused change is no longer shown as made. */
export interface WaitingProblem {
  why: 'changed' | 'summarized' | 'refused'
  /** The Mac's own words, when it gave any */
  message?: string
}

interface Kept {
  id: string
  /** The day the change was made on; it is sent to that day */
  ymd: string
  problem?: WaitingProblem
}

export type WaitingChange =
  /** A box ticked, or unticked */
  | (Kept & { op: 'tick'; row: WaitingRow; done: boolean })
  /** A reminder ticked, which clears it from the day */
  | (Kept & { op: 'clear'; row: WaitingRow })
  /** A new row, its id the request id the Mac knows a repeat by; `done` when it was ticked before it could be sent */
  | (Kept & { op: 'add'; input: DayPlanInput; done?: boolean })

/** Where the list is kept. A test keeps it in memory. */
export interface WaitingFile {
  /** The saved text; null when nothing was ever saved */
  read(): Promise<string | null>
  write(text: string): Promise<void>
}

export interface Waiting {
  subscribe(listener: () => void): () => void
  /** The list as last read or changed here; the same array until it changes */
  snapshot(): readonly WaitingChange[]
  /** Read the saved list afresh: at start, and when another tab says it changed */
  load(): Promise<void>
  /** Add a change at the end of the list */
  put(change: WaitingChange): Promise<void>
  /** Change one that is still waiting, where it stands. One already sent or taken back stays gone. */
  amend(id: string, edit: (change: WaitingChange) => WaitingChange): Promise<void>
  drop(id: string): Promise<void>
  /**
   * For a change the Mac has just answered: it leaves the list, or becomes `next`, a change that
   * follows from it. The page sees this at once, in the same moment as the Mac's answer, and the
   * device's copy follows. Everything else is written first, so what the page shows as kept is kept.
   */
  settle(id: string, next?: WaitingChange): Promise<void>
}

function parse(text: string | null): WaitingChange[] {
  if (!text) return []
  try {
    const list = JSON.parse(text) as unknown
    return Array.isArray(list) ? (list as WaitingChange[]) : []
  } catch {
    // A file cut short by a crash holds nothing that can be sent.
    return []
  }
}

export function createWaiting(
  file: WaitingFile,
  options: {
    /** One writer at a time, across this site's tabs */
    lock?: <T>(work: () => Promise<T>) => Promise<T>
    /** Tell this site's other tabs the list changed */
    announce?: () => void
  } = {},
): Waiting {
  let list: readonly WaitingChange[] = []
  const listeners = new Set<() => void>()
  const lock = options.lock ?? (<T>(work: () => Promise<T>) => work())
  const show = (next: readonly WaitingChange[]): void => {
    list = next
    for (const listener of listeners) listener()
  }
  /** Read under the lock, change, write: another tab may have written since this one last looked. */
  const change = (edit: (all: WaitingChange[]) => WaitingChange[]): Promise<void> =>
    lock(async () => {
      const next = edit(parse(await file.read()))
      await file.write(JSON.stringify(next))
      show(next)
      options.announce?.()
    })
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    snapshot: () => list,
    load: () => lock(async () => show(parse(await file.read()))),
    put: (kept) => change((all) => [...all.filter((other) => other.id !== kept.id), kept]),
    amend: (id, edit) => change((all) => all.map((other) => (other.id === id ? edit(other) : other))),
    drop: (id) => change((all) => all.filter((other) => other.id !== id)),
    settle: (id, next) => {
      const edit = (all: readonly WaitingChange[]) =>
        all.flatMap((other) => (other.id !== id ? [other] : next ? [next] : []))
      show(edit(list))
      return change(edit)
    },
  }
}

const FOLDER = 'changes'
const FILE = 'waiting.json'
const NAME = 'sky-waiting-changes'

/**
 * Whether this browser can keep the list: writing a file from a page needs Safari 26 or later on an
 * iPhone. Without it the day stays read-only while the Mac is out of reach.
 */
export function canKeepChanges(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function' &&
    typeof FileSystemFileHandle !== 'undefined' &&
    'createWritable' in FileSystemFileHandle.prototype
  )
}

const handle = async (create: boolean): Promise<FileSystemFileHandle> => {
  const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(FOLDER, { create })
  return folder.getFileHandle(FILE, { create })
}

let channel: BroadcastChannel | null = null

/** The list on this device: `changes/waiting.json` in the browser's private file system for this site. */
export const waiting = createWaiting(
  {
    read: async () => {
      try {
        return await (await (await handle(false)).getFile()).text()
      } catch {
        // No change was ever kept on this device.
        return null
      }
    },
    write: async (text) => {
      const writable = await (await handle(true)).createWritable()
      await writable.write(text)
      await writable.close()
    },
  },
  {
    lock: (work) =>
      typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request(NAME, work) : work(),
    announce: () => channel?.postMessage('changed'),
  },
)

let started = false

/** Reads the saved list and follows this site's other tabs. A page calls it once, when it starts. */
export function startWaiting(): void {
  if (started || !canKeepChanges()) return
  started = true
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(NAME)
    channel.onmessage = () => void waiting.load().catch(() => {})
  }
  void waiting.load().catch(() => {})
}
