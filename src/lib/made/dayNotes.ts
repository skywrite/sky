import * as path from 'node:path'
import { googleKind, headline } from './makers.ts'
import type { MadeEntry, MadeSource } from './types.ts'

/**
 * A note a maker left in a day: `actions/images/…` for an image run, `actions/google-docs/…` for a
 * Google mission. These notes are how Sky Made knows what was made before it kept records of its
 * own, and what the command line makes still.
 */
export interface DayNote {
  kind: 'image' | 'googleDoc'
  /** The note's path relative to the notebook root */
  rel: string
  /** The day it is filed in, `YYYY-MM-DD` */
  day: string
  /** The note's `created` field, as its frontmatter gave it */
  created: unknown
  /** The note without its frontmatter */
  markdown: string
}

const IMAGE_FILE = /^- (\/.+\.(?:png|jpe?g|webp|gif|svg))\s*$/i
const GOOGLE_FILE = /^- (created|updated|read): \[(.*)\]\(([^)\s]+)\)\s*$/

/** `YYYY-MM-DD HH:MM` from the note's own stamp, else from the time its file name opens with. */
export function noteCreated(note: Pick<DayNote, 'created' | 'day' | 'rel'>): string {
  const stamp = typeof note.created === 'string' ? /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})/.exec(note.created) : null
  if (stamp) return `${stamp[1]} ${stamp[2]!.padStart(2, '0')}:${stamp[3]}`
  const named = /^(\d{2})-(\d{2})_/.exec(path.basename(note.rel))
  return `${note.day} ${named ? `${named[1]}:${named[2]}` : '00:00'}`
}

/** The text after a bold label such as `**Prompt:**`, up to the next blank line. */
function labelled(markdown: string, label: string): string | undefined {
  const lines = markdown.split('\n')
  const start = lines.findIndex((line) => line.startsWith(`**${label}:**`))
  if (start < 0) return undefined
  const found: string[] = [lines[start]!.slice(label.length + 5)]
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) break
    found.push(line)
  }
  return found.join('\n').trim() || undefined
}

function heading(markdown: string): string | undefined {
  return markdown
    .split('\n')
    .find((line) => line.startsWith('# '))
    ?.slice(2)
    .trim()
}

/** The made things a day note tells of: an image run is one, a mission one per file it made or changed. */
export function entriesOfNote(note: DayNote): MadeEntry[] {
  const id = `${note.day}_${path.basename(note.rel, path.extname(note.rel))}`
  const created = noteCreated(note)
  // What follows the report is the tool's own account, where a path or a link is only being talked about.
  const record = note.markdown.split('\n## Report')[0]!
  const lines = record.split('\n')

  if (note.kind === 'image') {
    const paths = lines.flatMap((line) => IMAGE_FILE.exec(line)?.[1] ?? [])
    if (paths.length === 0) return []
    const prompt = labelled(record, 'Prompt')
    const refs = labelled(record, 'Reference images')
      ?.split(',')
      .map((ref) => ref.trim())
      .filter(Boolean)
    return [
      {
        id,
        kind: 'image',
        title: heading(record) || (prompt ? headline(prompt) : path.basename(paths[0]!)),
        action: 'created',
        created,
        paths,
        note: note.rel,
        ...(prompt ? { brief: prompt } : {}),
        ...(refs?.length ? { from: refs.map((label) => ({ label })) } : {}),
        ...(paths.length > 1 ? { detail: `${paths.length} images` } : {}),
      },
    ]
  }

  const files = lines.flatMap((line) => {
    const found = GOOGLE_FILE.exec(line)
    return found ? [{ action: found[1]!, title: found[2]!, target: found[3]! }] : []
  })
  const linked = (target: string) => (/^https?:\/\//.test(target) ? target : undefined)
  const read: MadeSource[] = files
    .filter((file) => file.action === 'read')
    .map((file) => ({ label: file.title, ...(linked(file.target) ? { url: linked(file.target) } : {}) }))
  const mission = labelled(record, 'Mission')
  return files
    .filter((file) => file.action !== 'read' && file.title)
    .map((file, index) => {
      const url = linked(file.target)
      return {
        id: `${id}~${index + 1}`,
        kind: googleKind(undefined, url),
        title: file.title,
        action: file.action as 'created' | 'updated',
        created,
        note: note.rel,
        ...(url ? { url } : {}),
        ...(mission ? { brief: mission } : {}),
        ...(read.length > 0 ? { from: read } : {}),
      }
    })
}
