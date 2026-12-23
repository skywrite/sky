/** Where a reference file really is. Sky remembers the place and leaves the thing there. */
export type ReferenceSource =
  /** Outside this Mac: a Google file, a Notion page */
  | { kind: 'url'; url: string }
  /** A note, by its path under the notebook root */
  | { kind: 'note'; path: string }
  /** Files on this Mac: a path under the media folder when they are in it, else an absolute one */
  | { kind: 'files'; paths: string[] }

/**
 * One reference file as Sky's state keeps it: a deck, a document or a picture worth starting from
 * again. It is Sky's own bookkeeping, so it lives beside Sky Made's records and never in the notebook.
 */
export interface ReferenceRecord {
  schema: 1
  /** `YYYY-MM-DD_HHMMSS_Case-Preserved-Summary`, the record's file name */
  id: string
  title: string
  /** What it is about, in the person's own words; empty until it has one */
  subject: string
  source: ReferenceSource
  /** The files are copies Sky put in the media folder for this, so they go to the Trash with it */
  copied?: boolean
  /** The thing in Sky Made it was kept from */
  made?: string
  /** When it was kept, in epoch milliseconds */
  kept: number
  /** When it last went out with a message, in epoch milliseconds */
  used?: number
}
