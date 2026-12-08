import type { MadeEntry, MadeRecord } from './types.ts'

export function entryOfRecord(record: MadeRecord): MadeEntry {
  const { schema: _schema, tool: _tool, ...entry } = record
  return entry
}

/** Newest first: by the notebook's minute, then by the moment within it, then by name so the order never flickers. */
function newestFirst(a: MadeEntry, b: MadeEntry): number {
  if (a.created !== b.created) return a.created < b.created ? 1 : -1
  if ((a.at ?? 0) !== (b.at ?? 0)) return (b.at ?? 0) - (a.at ?? 0)
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

/**
 * What makes two makes the same thing. A Google file or a Notion page is its address: every mission
 * that touched it is one line with a history. A PDF or a podcast made again in the same chat under
 * the same title is a revision of the first, since the tool never replaces a file and numbers the
 * next one.
 */
function sameThing(entry: MadeEntry): string | null {
  if (entry.url) return `url ${entry.url}`
  if ((entry.kind === 'pdf' || entry.kind === 'podcast') && entry.thread)
    return `${entry.kind} ${entry.thread} ${entry.title.replace(/[ -]\d+$/, '').toLowerCase()}`
  return null
}

/**
 * The one list the page shows, from Sky's records and the day notes. A record that names its day
 * note stands for it, so the thing is listed once. Each thing is its latest make; the earlier ones
 * are its history.
 */
export function mergeMade(records: MadeRecord[], fromNotes: MadeEntry[]): MadeEntry[] {
  const recorded = new Set(records.flatMap((record) => record.note ?? []))
  const all = [...records.map(entryOfRecord), ...fromNotes.filter((entry) => !entry.note || !recorded.has(entry.note))]
  all.sort(newestFirst)
  const things: MadeEntry[] = []
  const latest = new Map<string, MadeEntry>()
  for (const entry of all) {
    const key = sameThing(entry)
    const newer = key ? latest.get(key) : undefined
    if (newer) {
      newer.history = [...(newer.history ?? []), entry]
      continue
    }
    const thing = { ...entry }
    if (key) latest.set(key, thing)
    things.push(thing)
  }
  return things
}
