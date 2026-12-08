/** The kinds of thing Sky makes. `file` is a Google file whose kind is not known. */
export type MadeKind = 'document' | 'spreadsheet' | 'slides' | 'pdf' | 'image' | 'podcast' | 'page' | 'file'

/** Something a thing was made from: a file Sky read, a reference image. */
export interface MadeSource {
  label: string
  url?: string
}

/** A named stretch of something that plays, and the second it starts at. */
export interface MadePart {
  title: string
  start: number
}

/** What a finished tool run says it made, before Sky adds when, where and who asked. */
export interface MadeDraft {
  kind: MadeKind
  title: string
  /** Whether this make created the thing or changed one that existed */
  action: 'created' | 'updated'
  /** Files on this Mac, the first being the thing itself */
  paths?: string[]
  /** Where it lives outside this Mac */
  url?: string
  /** The day note that also records it, as an absolute path */
  note?: string
  from?: MadeSource[]
  /** What else is known: "3 images", "table" */
  detail?: string
  /** How long it plays, in seconds */
  seconds?: number
  /** The parts of something that plays, in order */
  parts?: MadePart[]
}

/**
 * One made thing as Sky's state keeps it: a small record written when a chat's tool finishes.
 * It is Sky's own bookkeeping, so it lives under the state directory and never in the notebook.
 */
export interface MadeRecord extends Omit<MadeDraft, 'note'> {
  schema: 1
  /** `YYYY-MM-DD_HHMMSS_Case-Preserved-Summary`, the record's file name */
  id: string
  /** Notebook date and time, `YYYY-MM-DD HH:MM`; the hour runs past 24 while a day stays open */
  created: string
  /** Epoch milliseconds, ordering things made within one minute */
  at: number
  /** The person's message the making turn answered */
  ask?: string
  /** The chat thread that made it */
  thread?: string
  /** The tool call that made it: the chat's own run points here by it */
  call?: string
  /** The day note that also records it, relative to the notebook root */
  note?: string
  /** The tool that made it, as the model calls it */
  tool: string
}

/** A made thing on its way to the page, whether a state record or a day note told of it. */
export interface MadeEntry {
  id: string
  kind: MadeKind
  title: string
  action: 'created' | 'updated'
  created: string
  at?: number
  ask?: string
  /** What Sky was told to make, when the person's own words are not known: an image's prompt, a mission */
  brief?: string
  thread?: string
  call?: string
  paths?: string[]
  url?: string
  note?: string
  from?: MadeSource[]
  detail?: string
  seconds?: number
  parts?: MadePart[]
  /** Earlier makes of the same thing, newest first */
  history?: MadeEntry[]
}

/** A tool run as the chat service records it: the fields making reads. */
export interface MadeRun {
  tool: string
  callId?: string
  input?: unknown
  output?: unknown
  error?: string
  status: 'success' | 'fail' | 'error' | null
}
