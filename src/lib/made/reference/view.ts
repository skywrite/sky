import * as path from 'node:path'
import { isRelativeAttachmentPath } from '#shared/models/Markdown/Document/attachment.ts'
import { placeOf } from '../report.ts'
import { appOf } from './appOf.ts'
import type { PictureSet } from './pictures.ts'
import { filesOf, isPdf, isPicture, type ReferencePlaces } from './sources.ts'
import type { ReferenceRecord, ReferenceSource } from './types.ts'

/** Where the page asks for everything about reference files. */
export const REFERENCE_API = '/made/reference-files/_api'

/** One reference file as the page receives it. */
export interface ReferenceView {
  id: string
  title: string
  /** Empty for one that has none yet */
  subject: string
  /** What a person calls it: "Google Slides", "3 pictures" */
  kind: string
  /**
   * Its pages: where their pictures are, and each one's width over its height. A set of loose pictures
   * has a cover of its own. Null while there is nothing to show.
   */
  pictures: { at: string; shapes: number[]; cover: number | null } | null
  /** Its pictures are on their way */
  drawing: boolean
  /** How it is opened: at its own address, in this browser, or from a copy of the file */
  open: {
    how: 'app' | 'note' | 'page' | 'file'
    label: string
    href: string
    /** Every page is a file of its own, at `?n=` and its place in the set */
    each?: boolean
  }
  /** Where it is, as a sentence */
  place: string
  /** Where it still is once it has left this page; null for a file that goes to the Trash with it */
  stays: string | null
  /** What stands in the way of using it, or of showing it */
  problem: string | null
  /** Something new can be started from it */
  usable: boolean
  /** The address a chat message links to it by: its own, or its note's page. Null for files. */
  link: string | null
  /** The thing in Sky Made it was kept from */
  made: string | null
  /** When it was kept, in epoch milliseconds */
  kept: number
}

/** What the page cannot be told by a record alone. */
export interface ReferenceFacts {
  places: ReferencePlaces & { home: string; attachments: string; today: string }
  /** Whether a file is still where it was */
  present: (file: string) => boolean
  pictures: (id: string) => PictureSet | null
  drawing: (id: string) => boolean
  /** Why Sky could not draw it, when it tried and failed */
  failure: (id: string) => string | null
}

/** The page for a notebook file. Its brackets are written so that a link in a message can hold it. */
export function notePage(file: string): string {
  const parts = file.split(path.sep).map((part) => encodeURIComponent(part).replace(/[()]/g, bracket))
  return `/explorer/${parts.join('/')}`
}
const bracket = (each: string) => (each === '(' ? '%28' : '%29')

/** The address a chat message keeps for a reference file: its own, or its note's page. Null for files. */
export function linkOf(source: ReferenceSource): string | null {
  if (source.kind === 'url') return source.url.replace(/[()]/g, bracket)
  return source.kind === 'note' ? notePage(source.path) : null
}

/** What such an address points at; null when it is neither a note nor a page. */
export function sourceOfLink(url: string): ReferenceSource | null {
  if (url.startsWith('https://')) return { kind: 'url', url }
  if (!url.startsWith('/explorer/')) return null
  try {
    const file = url.slice('/explorer/'.length).split('/').map(decodeURIComponent).join('/')
    return isRelativeAttachmentPath(file) && /\.md$/i.test(file) ? { kind: 'note', path: file } : null
  } catch {
    return null
  }
}

const DOCUMENTS: Record<string, string> = {
  '.doc': 'Word document',
  '.docx': 'Word document',
  '.pages': 'Pages document',
  '.ppt': 'Presentation',
  '.pptx': 'Presentation',
  '.key': 'Presentation',
  '.xls': 'Spreadsheet',
  '.xlsx': 'Spreadsheet',
  '.numbers': 'Spreadsheet',
  '.csv': 'Spreadsheet',
}

function wordOf(files: string[]): string {
  const [first = ''] = files
  if (files.every(isPicture)) return files.length > 1 ? `${files.length} pictures` : 'Picture'
  if (files.length > 1) return `${files.length} files`
  if (isPdf(first)) return 'PDF'
  const ext = path.extname(first).toLowerCase()
  return DOCUMENTS[ext] ?? (ext ? `${ext.slice(1).toUpperCase()} file` : 'File')
}

/**
 * Where a file on this Mac is, after "It is": "on the Desktop", "on the Desktop, in Slides", "in today's
 * files", "on this Mac, in ~/Slides".
 */
function whereIs(file: string, { home, attachments, today }: ReferenceFacts['places']): string {
  const place = placeOf(file, { home, attachmentsRoot: attachments, today })
  if (place === 'the Desktop') return 'on the Desktop'
  if (place.startsWith('~/Desktop/')) return `on the Desktop, in ${place.slice('~/Desktop/'.length)}`
  return /^[~/]/.test(place) ? `on this Mac, in ${place}` : `in ${place}`
}

const sentence = (words: string) => `${words[0]!.toUpperCase()}${words.slice(1)}.`

export function referenceView(record: ReferenceRecord, facts: ReferenceFacts): ReferenceView {
  const { id, source } = record
  const set = facts.pictures(id)
  const files = filesOf(source, facts.places)
  const left = files.filter(facts.present)
  const gone = files.length > 0 && left.length === 0
  const failure = facts.failure(id)
  const about = ((): Pick<ReferenceView, 'kind' | 'open'> & { where: string } => {
    if (source.kind === 'url') {
      const { app, word } = appOf(source.url)
      return { kind: word, open: { how: 'app', label: `Open in ${app}`, href: source.url }, where: `in ${app}` }
    }
    if (source.kind === 'note') {
      const dir = path.dirname(source.path)
      const where = dir === '.' ? 'in your notebook' : `in your notebook, in ${dir}`
      return { kind: 'Note', open: { how: 'note', label: 'Open the note', href: notePage(source.path) }, where }
    }
    const file = left[0] ?? files[0]!
    const how = isPicture(file) || isPdf(file) ? 'page' : 'file'
    return {
      kind: wordOf(files),
      open: {
        how,
        label: how === 'page' ? 'Open' : 'Download',
        href: `${REFERENCE_API}/file/${encodeURIComponent(id)}`,
        ...(left.length > 1 && left.every(isPicture) ? { each: true } : {}),
      },
      // A copy is in Sky's own folder, whose path says nothing to a person; the Finder shows it.
      where: record.copied ? 'on this Mac' : whereIs(file, facts.places),
    }
  })()
  const { where, ...known } = about
  return {
    id,
    title: record.title,
    subject: record.subject,
    ...known,
    pictures:
      set && set.shapes.length > 0
        ? {
            at: `${REFERENCE_API}/pictures/${encodeURIComponent(id)}/${set.version}`,
            shapes: set.shapes,
            cover: set.cover ?? null,
          }
        : null,
    drawing: facts.drawing(id),
    place: sentence(where),
    stays: record.copied ? null : where,
    problem: gone
      ? `${source.kind === 'note' ? 'This note' : files.length > 1 ? 'These files' : 'This file'} ${
          files.length > 1 ? 'have' : 'has'
        } been moved or deleted, so Sky cannot start from ${files.length > 1 ? 'them' : 'it'}.`
      : failure && !set
        ? `Sky has no picture of it. ${failure}`
        : null,
    usable: !gone,
    link: linkOf(source),
    made: record.made ?? null,
    kept: record.kept,
  }
}
