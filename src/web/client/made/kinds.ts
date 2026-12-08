/** The kinds of thing Sky makes, as the service names them. `file` is a Google file whose kind is not known yet. */
export type MadeKind = 'document' | 'spreadsheet' | 'slides' | 'pdf' | 'image' | 'podcast' | 'page' | 'file'

export type MadeTint = 'blue' | 'green' | 'yellow' | 'red' | 'mint' | 'violet' | 'quiet'

/** The filters above the list. A Notion page reads as a document. */
export type MadeFilter = 'all' | 'documents' | 'spreadsheets' | 'slides' | 'pdfs' | 'podcasts' | 'images'

interface KindFacts {
  /** What a person calls one of these */
  word: string
  tint: MadeTint
  filter: Exclude<MadeFilter, 'all'>
  /** The button that opens it where it lives; a thing kept on this Mac opens in the browser instead, and a podcast plays */
  open: string
  /** Where a thing kept outside this Mac lives */
  home?: string
}

export const KINDS: Record<MadeKind, KindFacts> = {
  document: { word: 'Google Doc', tint: 'blue', filter: 'documents', open: 'Open in Google Docs', home: 'Google Docs' },
  spreadsheet: {
    word: 'Google Sheet',
    tint: 'green',
    filter: 'spreadsheets',
    open: 'Open in Google Sheets',
    home: 'Google Sheets',
  },
  slides: {
    word: 'Google Slides',
    tint: 'yellow',
    filter: 'slides',
    open: 'Open in Google Slides',
    home: 'Google Slides',
  },
  pdf: { word: 'PDF', tint: 'red', filter: 'pdfs', open: 'Open' },
  image: { word: 'Image', tint: 'mint', filter: 'images', open: 'Open' },
  podcast: { word: 'Podcast', tint: 'violet', filter: 'podcasts', open: 'Play' },
  page: { word: 'Notion page', tint: 'quiet', filter: 'documents', open: 'Open in Notion', home: 'Notion' },
  file: { word: 'Google file', tint: 'blue', filter: 'documents', open: 'Open in Google Drive', home: 'Google Drive' },
}

export const FILTER_LABELS: Record<MadeFilter, string> = {
  all: 'All',
  documents: 'Documents',
  spreadsheets: 'Spreadsheets',
  slides: 'Slides',
  pdfs: 'PDFs',
  podcasts: 'Podcasts',
  images: 'Images',
}

/** A kind the service names before this page knows it: it still shows, as a plain file. */
const OTHER: KindFacts = { word: 'File', tint: 'quiet', filter: 'documents', open: 'Open' }

export function kindFacts(kind: string): KindFacts {
  return Object.hasOwn(KINDS, kind) ? KINDS[kind as MadeKind] : OTHER
}

/**
 * "Notion page, table": the kind's word, then what else is known about the thing. A count of
 * images already says what they are, so it stands alone.
 */
export function kindLine(kind: string, detail?: string | null): string {
  const { word } = kindFacts(kind)
  if (!detail) return word
  return kind === 'image' ? detail : `${word}, ${detail}`
}
