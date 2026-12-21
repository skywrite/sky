import { readdir } from 'node:fs/promises'
import * as path from 'node:path'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { FILE_DAY, type NbfsLayout } from './layout/mod.ts'

/** Stop at day directories instead of descending into their chats, meetings, and attachments. */
async function* dayFiles(dir: string, depth: number): AsyncGenerator<string> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  for (const entry of entries) {
    const file = path.join(dir, entry.name)
    if (depth === 0 && entry.isFile() && entry.name === FILE_DAY) yield file
    else if (depth > 0 && entry.isDirectory()) yield* dayFiles(file, depth - 1)
  }
}

export async function* notebookDays(dir: string, layout: NbfsLayout) {
  const depth = layout.dayFile(PlainDate.today()).split(path.sep).length - 1
  for await (const file of dayFiles(dir, depth)) {
    // Parse relative to a synthetic time root, even when DIR_TIME has a custom name.
    const info = layout.parseTimePath(path.join('time', path.relative(dir, file)))
    if (info?.kind === 'day') yield { file, date: info.date }
  }
}
