import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { PlanStep } from '#commands/lib/output/OutputHandler.ts'
import type { PromptRequest } from '#commands/lib/prompt/Prompter.ts'
import { instantNow } from '#universal/dates/nbdt/mod.ts'
import { type ImportKind, type ReadBack, VIDEO_KINDS } from './readback.ts'
import type { LocatedSourceFile, SourceTrashState } from './sourceFiles.ts'

export type ImportState = 'new' | 'running' | 'needs-you' | 'done' | 'failed' | 'cancelled'

export interface StagedFile {
  /** The name the file arrived with */
  name: string
  size: number
  /** The file's own modified time from the browser, ms since the epoch; null when it sent none */
  lastModified: number | null
  /** A CAF clip's opening words, heard at upload so the clips in a group can be told apart; absent until heard */
  opening?: string
  /** Original filename from the browser before staging sanitization (when different from `name`) */
  originalName?: string
  /** SHA-256 of the uploaded bytes, used to match the source on disk and the copied attachment */
  sha256?: string
  /** Unambiguous original located on this Mac outside Sky's storage and Trash */
  source?: LocatedSourceFile
  /** Identical originals found in competing folders when no single likely folder won */
  ambiguousSources?: LocatedSourceFile[]
}

/** Decision-model category judgment and calibrated confidence for an import preview. */
export interface CategoryGuess {
  /** Leaning category, or null on an exact 50/50 tie. */
  category: StartFields['category'] | null
  /** Calibrated probability of the leaning category (0.5–1.0). */
  confidence: number
}

/** The first minute of a recording, heard: the opening words and suggested kind and category. */
export interface Listen {
  kind: ImportKind
  opening: string
  /** "Sounds like a meeting recap." */
  guess: string
  /** Absent on older jobs or when the opening gives no usable category judgment. */
  category?: StartFields['category']
  /** Calibrated probability of the suggested category when available. */
  categoryConfidence?: number
}

/** A calendar event near the file's time. */
export interface CalendarMatch {
  title: string
  /** HH:MM */
  start: string
  end: string | null
  who: string[]
  /** "matches" a transcript's start, or "just after" a memo's recording time */
  relation: 'matches' | 'just-after'
}

/** The selected occurrence, distinct from a match inferred from the file's clock. */
export interface MeetingSlot {
  when: string
  title: string
  key?: string
}

/** What a run of the file would pick up at: the pipeline's record from an earlier run. */
export interface Resume {
  /** The step, in the ladder's words: "Writing it up" */
  step: string
  /** Notebook time the earlier run began, YYYY-MM-DD HH:MM */
  started: string
}

export interface StartFields {
  kind: ImportKind
  /** Notebook time, YYYY-MM-DD HH:MM — the date decides the day folder */
  when: string
  /** Explicitly chosen, including a drop on a calendar slot whose time matches the proposal */
  whenStated?: boolean
  /** Only the date was chosen by dropping on the Meetings section; the clock time remains a proposal */
  dayStated?: boolean
  /** Scheduled calendar length in minutes, used as a fallback when a meeting import states no duration. */
  calendarDurationMinutes?: number
  category: 'Professional' | 'Personal'
  /** False while the dialog's category is only a suggestion; absent on older jobs with a settled choice. */
  categoryStated?: boolean
  journalType: string | null
  /** Start over: forget the earlier run's record */
  fresh: boolean
  summary?: string
  body?: string
  tags?: string
  /** Speaker names keyed by staged filename, so reordering cannot swap identities. */
  audioSpeakers?: Record<string, string>
  /** Who one audio message is to; a conversation's other speakers say it themselves */
  to?: string
  /** Existing conversation chosen for a CAF addition; absent when creating a conversation. */
  appendTo?: string
  /** Source identity for create-or-complete video imports. */
  videoUrl?: string
  recordedAt?: string
  /** Scoped to this selected import; persisted for retries. */
  acceptAllReviews?: boolean
  /** Move located source file(s) to the OS Trash after copying to the day's attachments. */
  trashSource?: boolean
  /** Explicit original path per staged filename when identical copies existed in competing folders. */
  trashSourcePaths?: Record<string, string>
}

/** The step a command says it is on, in its own words. */
export interface Stage {
  id: string
  label: string
  detail: string | null
}

/** A real count inside the current step. */
export interface Tick {
  done: number
  total: number | null
  unit: string | null
}

export interface ImportJob {
  meetingSlot?: MeetingSlot
  id: string
  file: StagedFile
  /** All screenshots or ordered audio turns in one conversation; older jobs have only `file`. */
  files?: StagedFile[]
  readback: ReadBack
  listen: Listen | null
  /** Decision-model category judgment when evaluated (null when unavailable/failed, undefined when not applicable). */
  categorySuggestion?: CategoryGuess | null
  /** True while sky is still judging the category: from the words, or for a recording once its first minute is heard. */
  categoryPending?: boolean
  calendar: CalendarMatch | null
  /** The when sky proposes, from the file's time and length */
  suggestedWhen: string
  /** Notebook time at upload, independent of the attachment's modified time. */
  captureWhen?: string
  /** The viewed day at upload, also used when reopening the conversation picker. */
  day?: string
  /** The pipeline's record key for the file, from its bytes at upload; null when the host keeps none */
  runKey: string | null
  /** The earlier run to pick up, when there is one */
  resume: Resume | null
  fields: StartFields | null
  /** Explicit links selected in the browser; independent of transcript analysis. */
  links?: string[]
  /** Selections already written to the result, for retrying a failed link save. */
  linked?: string[]
  linkError?: string | null
  state: ImportState
  /** The steps the command announced for this run, in the words a person reads */
  plan: PlanStep[] | null
  /** The step running now */
  stage: Stage | null
  tick: Tick | null
  /** The row's second line: the step and its count, or what it is waiting for, or how it ended */
  line: string | null
  title: string
  /** What was filed, relative to the notebook root */
  result: { file: string; files?: string[] } | null
  /** Successful opening prevents automatic requests from reopening this import. */
  journalsOpened?: boolean
  audioAdded?: number
  canUndo?: boolean
  undone?: boolean
  /** Outcome of moving the original source file(s) to the OS Trash after copying to attachments. */
  sourceTrash?: SourceTrashState
  error: string | null
  /** ISO, when the file arrived */
  created: string
  /** ISO, when the job last settled — filed, failed, or cancelled; a refused file settles on arrival */
  settled?: string
}

export type PromptOnWire = { id: string } & PromptRequest

export type ImportEventBody =
  | { type: 'links'; links: string[]; error: string | null }
  | { type: 'source-trash'; sourceTrash: SourceTrashState }
  | { type: 'listen'; listen: Listen }
  | { type: 'category'; suggestion: CategoryGuess | null }
  | { type: 'opening'; file: string; opening: string }
  | { type: 'calendar'; calendar: CalendarMatch }
  | { type: 'plan'; steps: PlanStep[] }
  | { type: 'stage'; stage: Stage }
  | { type: 'tick'; tick: Tick }
  | { type: 'line'; text: string; level: 'log' | 'error' }
  | { type: 'text'; text: string }
  | { type: 'prompt'; prompt: PromptOnWire }
  | { type: 'answered'; id: string; answer: unknown }
  | {
      type: 'state'
      state: ImportState
      title?: string
      line: string | null
      result: { file: string; files?: string[] } | null
      error: string | null
      audioAdded?: number
      canUndo?: boolean
      undone?: boolean
      sourceTrash?: SourceTrashState
    }

export type ImportEvent = ImportEventBody & { seq: number }

const SETTLED: ReadonlySet<ImportState> = new Set(['done', 'failed', 'cancelled'])

export function isSettled(state: ImportState): boolean {
  return SETTLED.has(state)
}

/** How long a filed import or a refused file stays after it settles: long enough for the dialog that watched it to show what was filed, or why the file was refused. */
export const SETTLED_RETENTION_MS = 10 * 60 * 1000

/** Whether a job has nothing left to offer: it was filed (with no active Source Trash undo window), or its file was refused. A failed or cancelled run stays — a Start can pick it up. */
export function isDisposable(job: ImportJob, now = Date.now()): boolean {
  const hasPendingSourceUndo = Boolean(
    job.sourceTrash &&
    job.sourceTrash.trashed.length > 0 &&
    !job.sourceTrash.restored &&
    now - Date.parse(job.settled ?? job.created) < SETTLED_RETENTION_MS,
  )
  return (
    (job.state === 'done' && !job.linkError && !hasPendingSourceUndo) ||
    (job.readback.refusal !== null && isSettled(job.state))
  )
}

/** The job as a list row and as the dialog's data. */
export function summarize(job: ImportJob): Omit<ImportJob, 'file'> & { file: StagedFile; when: string } {
  const at = new Date(job.created)
  const when = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
  return { ...job, when }
}

/** "Checking names · 3 to check", "Filing · 2 of 5 action items" */
export function progressLine(stage: Stage | null, tick: Tick | null): string | null {
  if (!stage) return null
  const count = tick
    ? `${tick.done}${tick.total !== null ? ` of ${tick.total}` : ''}${tick.unit ? ` ${tick.unit}` : ''}`
    : null
  return [stage.label, stage.detail, count].filter((p): p is string => Boolean(p)).join(' · ')
}

// -----------------------------------------------------------------------------
// The store: memory first, a job.json beside each upload
// -----------------------------------------------------------------------------

const JOB_FILE = 'job.json'

export interface JobRecord {
  job: ImportJob
  events: ImportEvent[]
  /** The latest state save and notification; reads must wait before reporting that state. */
  stateSaved: Promise<void>
  /** The answer to the question the command is waiting on, when it is waiting */
  reply: ((answer: unknown) => void) | null
  /** The running command's cancel */
  abort: AbortController | null
  /** Settles with the category judgment, for a Start pressed before it */
  categorized?: Promise<void>
  listeners: Set<(event: ImportEvent) => void>
  seq: number
  /** Monotonic ordering for the list */
  order: number
}

export class JobStore {
  private readonly records = new Map<string, JobRecord>()
  /** One write at a time per job, in order — two states racing for job.json would tear it. */
  private readonly writes = new Map<string, Promise<void>>()
  private tick = 0

  constructor(readonly dir: string) {}

  /** Every job.json under the imports directory; a job that was mid-way when the service died is failed now. */
  async load(): Promise<void> {
    let entries: string[]
    try {
      entries = (await readdir(this.dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name)
    } catch {
      return
    }
    for (const id of entries) {
      let job: ImportJob
      try {
        job = JSON.parse(await readFile(path.join(this.dir, id, JOB_FILE), 'utf8')) as ImportJob
      } catch {
        // A directory without a readable job.json is not a job.
        continue
      }
      // A filed import, or a refused file, had its moment before the restart;
      // it leaves now, upload and all, rather than staying on disk for good.
      if (isDisposable(job)) {
        await rm(path.join(this.dir, id), { recursive: true, force: true }).catch(() => {})
        continue
      }
      if (job.readback.source === 'video' && !job.readback.refusal && !job.readback.kinds.includes('video')) {
        // Jobs staged before standalone video import only offered Journal. Keep any choice already made.
        job.readback.kinds = [...VIDEO_KINDS]
        job.title = path.parse(job.file.name).name
      }
      // Whatever was judging the category stopped with the service, so nothing will settle it.
      delete job.categoryPending
      if (job.state === 'running' || job.state === 'needs-you') {
        // A question the pipeline asked is answered through a resolver held in
        // memory, so a restart ends the run either way. The file stays, and the
        // dialog offers to pick the run up where it was.
        const waited = job.state === 'needs-you'
        job.state = 'failed'
        job.error = waited
          ? 'Sky restarted while this waited for you. The file is still here.'
          : 'Sky restarted while this was running. The file is still here.'
        job.line = job.error
        // The job is known either way; the write only records what a restart already knows.
        await this.persist(job).catch(() => {})
      }
      this.records.set(id, {
        job,
        events: [],
        stateSaved: Promise.resolve(),
        reply: null,
        abort: null,
        listeners: new Set(),
        seq: 0,
        order: ++this.tick,
      })
    }
  }

  jobDir(id: string): string {
    return path.join(this.dir, id)
  }

  /** Where the upload itself lives. */
  filePath(job: ImportJob): string {
    return path.join(this.jobDir(job.id), job.file.name)
  }

  filePaths(job: ImportJob): string[] {
    return (job.files ?? [job.file]).map((file) => path.join(this.jobDir(job.id), file.name))
  }

  async add(job: ImportJob): Promise<JobRecord> {
    // A job that arrives settled — a refused file — is settled from its arrival.
    if (isSettled(job.state) && !job.settled) job.settled = job.created
    const record: JobRecord = {
      job,
      events: [],
      stateSaved: this.persist(job),
      reply: null,
      abort: null,
      listeners: new Set(),
      seq: 0,
      order: ++this.tick,
    }
    this.records.set(job.id, record)
    await record.stateSaved
    return record
  }

  get(id: string): JobRecord | undefined {
    return this.records.get(id)
  }

  /** The import running a file or waiting on the person about it, by the file's run key. */
  live(runKey: string): ImportJob | undefined {
    for (const { job } of this.records.values()) {
      if (job.runKey === runKey && (job.state === 'running' || job.state === 'needs-you')) return job
    }
    return undefined
  }

  /** Newest activity first. */
  async list(): Promise<ImportJob[]> {
    await Promise.all([...this.records.values()].map((record) => this.waitForState(record)))
    return [...this.records.values()].sort((a, b) => b.order - a.order).map((r) => r.job)
  }

  async remove(id: string): Promise<void> {
    const record = this.records.get(id)
    if (record) await this.waitForState(record)
    this.records.delete(id)
    // A save still under way would write the folder again after it is gone.
    await this.writes.get(id)?.catch(() => {})
    await rm(this.jobDir(id), { recursive: true, force: true })
  }

  /**
   * Filed imports and refused files leave once their moment has passed —
   * the row was gone from the rail already, and the dialog has shown what
   * was filed or why the file was refused. Failed and cancelled runs stay:
   * a Start picks them up. Returns the ids that left.
   */
  async sweep(now = Date.now()): Promise<string[]> {
    const gone: string[] = []
    for (const { job } of [...this.records.values()]) {
      if (!isDisposable(job, now)) continue
      if (now - Date.parse(job.settled ?? job.created) < SETTLED_RETENTION_MS) continue
      await this.remove(job.id)
      gone.push(job.id)
    }
    return gone
  }

  emit(record: JobRecord, event: ImportEventBody): ImportEvent {
    const full: ImportEvent = { ...event, seq: ++record.seq }
    record.events.push(full)
    record.order = ++this.tick
    for (const listener of record.listeners) listener(full)
    return full
  }

  /** Update immediately for run/cancel guards, but save before telling listeners or readers. */
  async setState(record: JobRecord, state: ImportState, patch: Partial<ImportJob> = {}): Promise<void> {
    Object.assign(record.job, patch, { state })
    if (isSettled(state)) record.job.settled = instantNow()
    const event: ImportEventBody = {
      type: 'state',
      state,
      title: record.job.title,
      line: record.job.line,
      result: record.job.result,
      error: record.job.error,
      ...(record.job.fields?.appendTo
        ? { audioAdded: record.job.audioAdded, canUndo: record.job.canUndo, undone: record.job.undone }
        : {}),
      ...(record.job.sourceTrash ? { sourceTrash: record.job.sourceTrash } : {}),
    }
    record.stateSaved = this.persist(record.job).then(() => {
      this.emit(record, event)
    })
    await record.stateSaved
  }

  async waitForState(record: JobRecord): Promise<void> {
    // Answering a prompt can queue another state while the previous one saves.
    // A reconnect must wait for the latest state and its event before closing.
    for (;;) {
      const saved = record.stateSaved
      await saved
      if (saved === record.stateSaved) return
    }
  }

  subscribe(record: JobRecord, listener: (event: ImportEvent) => void): () => void {
    record.listeners.add(listener)
    return () => record.listeners.delete(listener)
  }

  persist(job: ImportJob): Promise<void> {
    const snapshot = JSON.stringify(job, null, 2)
    const previous = this.writes.get(job.id) ?? Promise.resolve()
    const next = previous
      .catch(() => {})
      .then(async () => {
        const dir = this.jobDir(job.id)
        await mkdir(dir, { recursive: true })
        // A name of its own per write: a stale writer must never rename this one away.
        const temp = path.join(dir, `${JOB_FILE}.${Math.random().toString(36).slice(2, 8)}.tmp`)
        await writeFile(temp, snapshot)
        await rename(temp, path.join(dir, JOB_FILE))
      })
    this.writes.set(job.id, next)
    return next
  }
}
