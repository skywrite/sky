import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { readLinkedMostImportant, saveMostImportantRecord } from '#lib/mostImportant/store.ts'
import { copyDocumentMarkdown, moveItemMarkdown } from '#lib/nbfs/moveItemMarkdown.ts'
import { hash, readOptional } from '#lib/outbox/files.ts'
import { workstreamDayReference } from '#lib/workstreams/day.ts'
import DayDocument from '#shared/models/Day/document/mod.ts'
import { Document } from '#shared/models/Markdown/mod.ts'
import { miFrontmatter } from '#shared/models/MostImportant/frontmatter.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { DayRoutesOptions } from '../mod.ts'
import { checkedBlock } from '../organizingText.ts'
import { dayItemKey } from '../organizingTypes.ts'
import type { ReviewItem } from './types.ts'

/** A new day owns its own MI document so its checkbox can never complete yesterday's work. */
export async function copyReviewImportant(options: DayRoutesOptions, day: string, item: ReviewItem, today: string) {
  const address = item.address
  if (!address || !item.canCopy || day >= today)
    throw new Error('Choose an unfinished Most Important from a previous day.')
  const source = path.join(options.timeDir, dayFile(day))
  const storage = {
    timeDir: options.timeDir,
    stateDir: options.files
      ? path.join(options.files.userDataDir, 'day-planning')
      : path.join(tmpdir(), `sky-day-${hash(options.timeDir)}`),
    dayStateDir: options.workstreams?.stateDir,
    write: options.writePlanning,
  }
  // A later outcome changes the row revision, but the same priority still needs just one copy today.
  const requestId = `review:${day}:${dayItemKey({ ...address, raw: address.raw.split(/\r?\n/)[0] })}:${today}`
  return saveMostImportantRecord(storage, new PlainDate(today), requestId, async () => {
    const content = await readOptional(source)
    if (content === undefined) throw new Error('The reviewed day is missing. Open its day record to check it.')
    const row = checkedBlock(content, source, address)
    if (DayDocument.isItemDone(row.raw) || workstreamDayReference(row.raw))
      throw new Error('This priority changed. Refresh the review before copying it.')
    const linked = await readLinkedMostImportant(options.timeDir, source, row.raw, content)
    if (linked && linked.content === undefined)
      throw new Error(
        'The linked Most Important note is missing. Restore it or update the day’s link, then copy again.',
      )
    const doc = linked?.content !== undefined ? Document.fromMarkdown(linked.content) : null
    if (doc?.yamlError)
      throw new Error('The linked Most Important note has invalid frontmatter. Fix it and copy again.')
    const title = item.title
    return {
      summary: title,
      fingerprint: requestId,
      markdown(file, count) {
        const metadata = { ...doc?.yaml, summary: title, complete: null, dateStarted: null }
        if ('mi' in metadata) metadata.mi = count
        const notes = address.raw.split(/\r?\n/).slice(1).join('\n').trim()
        const body =
          linked && doc
            ? copyDocumentMarkdown(doc.markdown, linked.file, file)
            : moveItemMarkdown(row.raw, content, source, file)
        return (
          [
            miFrontmatter(title, metadata),
            body || `# ${title}`,
            notes && `## Notes from ${day}\n\n${moveItemMarkdown(notes, content, source, file)}`,
            `From [${day}](${path
              .relative(path.dirname(file), linked?.file ?? source)
              .split(path.sep)
              .map(encodeURIComponent)
              .join('/')})`,
          ]
            .filter(Boolean)
            .join('\n\n') + '\n'
        )
      },
    }
  })
}
