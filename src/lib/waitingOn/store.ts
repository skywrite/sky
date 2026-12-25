import { z } from 'zod'
import { ownerAlive, ownerToken, readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { Unread, WaitingItem } from './types.ts'

const Running = z.object({
  /** The process that reads. When it is gone, so is the check. */
  token: z.string(),
  since: z.string(),
  /** The first day it reads, and the time of the last message it is through with */
  from: z.string(),
  through: z.string().nullable(),
})

const ListFile = z.object({
  items: z.array(WaitingItem),
  /** The messages already read, by conversation, with the last day each was seen */
  read: z.record(z.string(), z.object({ day: z.string(), keys: z.array(z.string()) })),
  /** The mail threads already read, by the mark Gmail changes with every new message */
  mail: z.record(z.string(), z.string()),
  /** The owner's rules the list was last kept by */
  rules: z.string(),
  /** When a check last got through everything; null before the first one has */
  checked: z.string().nullable(),
  /** When one last started, whatever came of it */
  tried: z.string().nullable(),
  /** Why the last one stopped before the end */
  problem: z.string().nullable(),
  /** What it could not read */
  failed: z.array(Unread),
  running: Running.nullable(),
})
export type WaitingFile = z.infer<typeof ListFile>

const EMPTY: WaitingFile = {
  items: [],
  read: {},
  mail: {},
  rules: '',
  checked: null,
  tried: null,
  problem: null,
  failed: [],
  running: null,
}

/** The list on disk. The command and the app both change it, so every change reads it again under a lock. */
export function createWaitingStore(file: string) {
  async function read(): Promise<WaitingFile> {
    const saved = await readJson(file)
    if (saved === null) return EMPTY
    const list = ListFile.safeParse(saved)
    // It holds what the owner decided, so an unreadable one is left alone and never written over.
    if (!list.success) throw new Error('Sky couldn’t read the Waiting On list it saved.')
    const { running } = list.data
    return running && !ownerAlive(running.token) ? { ...list.data, running: null } : list.data
  }
  const change = (edit: (list: WaitingFile) => WaitingFile): Promise<WaitingFile> =>
    withProcessLock(`${file}.lock`, async () => {
      const list = await read()
      const next = edit(list)
      if (next !== list) await writeJson(file, next)
      return next
    })
  return {
    read,
    change,
    /** Take the check, or learn that another one is under way. */
    async start(since: string, from: string): Promise<string | null> {
      const token = ownerToken()
      const { running } = await change((list) =>
        list.running ? list : { ...list, tried: since, problem: null, running: { token, since, from, through: null } },
      )
      return running?.token === token ? token : null
    },
  }
}
export type WaitingStore = ReturnType<typeof createWaitingStore>
