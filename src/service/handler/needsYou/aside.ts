import { z } from 'zod'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { DayDocument } from '#shared/models/Day/mod.ts'
import { readDay } from '#shared/nbfs/mod.ts'
import type { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { holdsOnly, piecesOf } from './pieces.ts'
import { ASIDE_REASONS, type AsideReason, type Need, type OffPage } from './types.ts'

const Entry = z.object({
  how: z.enum(ASIDE_REASONS),
  /** What the row was about then. With anything new in it, it is back on the page. */
  pieces: z.array(z.object({ id: z.string(), version: z.string() })),
  /** The first day it may come back by itself; null keeps it away until it changes */
  until: z.string().nullable(),
  since: z.string(),
  time: z.object({ label: z.string(), at: z.string() }).optional(),
  line: z.object({ text: z.string(), names: z.array(z.object({ name: z.string(), href: z.string() })) }),
  /** The to-do it became, for `today` */
  todo: z.string().optional(),
})
type Entry = z.infer<typeof Entry>
const File = z.object({
  aside: z.record(z.string(), Entry),
  /** Requests Sky read as asking nothing, which the owner put back: id to version */
  wanted: z.record(z.string(), z.string()),
})
type File = z.infer<typeof File>

const KEEP_DAYS = 30
/** Finished rows say so where they stood. They are not a list to keep. */
const WHY: Record<Exclude<AsideReason, 'done'>, string> = {
  later: 'comes back tomorrow',
  today: 'on Today',
  'not-mine': 'you said it’s not for you',
  'not-promised': 'you said it wasn’t a promise',
}

/** What the owner took off the page, and what they put back on it. */
export function createAside({ file, timeDir, today }: { file: string; timeDir: string; today: () => PlainDate }) {
  const lock = `${file}.lock`
  const read = async (): Promise<File> => File.safeParse(await readJson(file)).data ?? { aside: {}, wanted: {} }
  // The page still opens when this file cannot be read. A change never writes over it then.
  const seen = () => read().catch((): File => ({ aside: {}, wanted: {} }))
  const change = (edit: (state: File) => void) =>
    withProcessLock(lock, async () => {
      const state = await read()
      edit(state)
      const oldest = today().addDays(-KEEP_DAYS).ymd
      for (const [id, entry] of Object.entries(state.aside)) if (entry.since < oldest) delete state.aside[id]
      await writeJson(file, state)
    })

  /** A to-do still open on today's list, or checked off since, keeps its promise off the page. */
  async function handledOnDay(entry: Entry): Promise<boolean> {
    const lists = await Promise.all(
      [...new Set([entry.since, today().ymd])].map(async (day) => {
        const doc = await readDay(day, timeDir).catch(() => null)
        return doc?.lists.flatMap(({ items }) => items) ?? []
      }),
    )
    const mine = (item: string) => item.includes(entry.todo!)
    return lists.flat().some((item) => mine(item) && DayDocument.isItemDone(item)) || lists.at(-1)!.some(mine)
  }

  async function isOff(entry: Entry | undefined, need: Need): Promise<boolean> {
    if (!entry || !holdsOnly(need, entry.pieces)) return false
    if (entry.until === null || entry.until > today().ymd) return true
    return entry.how === 'today' && entry.todo ? handledOnDay(entry) : false
  }

  return {
    /** The rows still on the page, and the ones set aside with a way back. */
    async split(needs: Need[]): Promise<{ needs: Need[]; aside: OffPage[] }> {
      const { aside } = await seen()
      const off = await Promise.all(needs.map((need) => isOff(aside[need.id], need)))
      const hidden = new Map(needs.filter((_, at) => off[at]).map((need) => [need.id, need]))
      const listed = new Set(needs.map(({ id }) => id))
      const recent = today().addDays(-7).ymd
      return {
        needs: needs.filter((_, at) => !off[at]),
        aside: Object.entries(aside).flatMap(([id, { how, line, since, time }]): OffPage[] => {
          // A message cleared from the page has also left the waiting list, so its own row is gone.
          const gone = how === 'not-mine' && since >= recent && !listed.has(id)
          const need = hidden.get(id)
          if (how === 'done' || (!need && !gone)) return []
          const scope =
            need && 'agent' in need && need.agent && need.registration
              ? { agent: need.agent, registration: need.registration }
              : {}
          return [{ id, line, why: WHY[how], time: need?.time ?? time ?? { label: 'Set aside', at: since }, ...scope }]
        }),
      }
    },
    set: (need: Need, how: AsideReason) =>
      change((state) => {
        state.aside[need.id] = {
          how,
          pieces: piecesOf(need),
          since: today().ymd,
          until: how === 'later' || how === 'today' ? today().addDays(1).ymd : null,
          line: need.line,
          time: need.time,
          ...(how === 'today' && need.type === 'promise' ? { todo: need.todo } : {}),
        }
        delete state.wanted[need.id]
      }),
    /** Puts it back on the page, and says what it was; null when it is back already. */
    async back(id: string): Promise<Pick<Entry, 'how' | 'pieces'> | null> {
      let entry: Entry | undefined
      await change((state) => {
        entry = state.aside[id]
        delete state.aside[id]
      })
      return entry ?? null
    },
    /** Requests the owner put back after Sky read them as asking nothing: id to version. */
    wanted: async () => (await seen()).wanted,
    want: (id: string, version: string) =>
      change((state) => {
        state.wanted[id] = version
      }),
  }
}
