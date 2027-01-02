/**
 * The write half of the chat store: turning a finished session into the
 * transcript it lives in, and the log file that lets it continue
 * (logFile.ts).
 *
 * Everything a saved chat *is* gets decided here — where it files, what
 * titles it, which tags and rel it carries, and, on a resume, whether the
 * original may be overwritten at all. That last question is why this is a
 * gate and not just a writer: a resumed session rewrites a file that
 * already holds history, so the candidate has to prove it still contains
 * that history before it replaces anything.
 *
 * Host-neutral, like the rest of the store. The CLI renders the report
 * this returns and a web session serializes it; neither decides any of the
 * above for itself, which is the point — two hosts filing chats by
 * different rules would fracture the archive the corpus reads back.
 */

import { mkdir, rename } from 'node:fs/promises'
import * as path from 'node:path'
import { chatDayCategory, type ChatDayCategory } from '#lib/chatDayCategory.ts'
import { atomicWrite, readOptional } from '#lib/jobs/files.ts'
import { ensureDay } from '#lib/nbfs/ensureDay.ts'
import withDayWrite from '#lib/nbfs/withDayWrite.ts'
import { autoRelMessage, mergeRel } from '#lib/notebook/enrich/autoRel.ts'
import { autoTagMessage } from '#lib/notebook/enrich/autoTag.ts'
import { distillMemories } from '#lib/notebook/enrich/distillMemories.ts'
import { distillPersonFactsFromText } from '#lib/notebook/enrich/distillPersonFacts.ts'
import {
  type DocumentRelInput,
  documentTimeRef,
  mergeDocumentRel,
  resolveDocumentRel,
} from '#lib/notebook/enrich/documentRel.ts'
import { partyNames } from '#lib/notebook/enrich/parties.ts'
import { summarizeTranscript } from '#lib/notebook/enrich/summarize.ts'
import { conversationKeys, isMessagePath, joinsDays } from '#lib/notebook/messagePage.ts'
import { notebookLocations } from '#lib/places/notebookLocations.ts'
import { serviceDocumentIO } from '#lib/service/documents.ts'
import { AI_ERROR_LOG_PATH, logAIError } from '#shared/ai/errorLog.ts'
import type { ModelChoice } from '#shared/ai/models.ts'
import { exists, readTextFile, writeTextFile } from '#shared/fs/mod.ts'
import { activeGoalsDir, goalNameFromPath } from '#shared/models/Goal/paths.ts'
import { unclosedFence } from '#shared/models/Markdown/Document/_stripHtmlComments.ts'
import { type Attachment, mergeAttachments } from '#shared/models/Markdown/Document/attachment.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { relWithReasons } from '#shared/models/Markdown/Document/relationships.ts'
import { availableToLegacyReaders, loadMemories, type MemoryEntry } from '#shared/models/Memory/mod.ts'
import { applyMemoryOps, memoryRevisions, type MemoryOp, type MemoryOpOutcome } from '#shared/models/Memory/write.ts'
import { parseSlackConversation } from '#shared/models/Message/slack/parse.ts'
import {
  applyPersonFacts,
  type ApplyPersonFactsInput,
  type DocumentIO,
  type PersonFacts,
  type PersonOpOutcome,
  type PersonPriorities,
  type PersonSubjectRef,
  type UnlistedPerson,
} from '#shared/models/Person/write.ts'
import { dayAIChatsDir, dayFile, readDay, resolveTimeRef, writeDay } from '#shared/nbfs/mod.ts'
import type { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { artifactRelEntries } from '../artifactRel.ts'
import { type ContextTurnLog, serializeContextLog } from '../document/ContextLog/mod.ts'
import { branchDir, replyThreadsDir } from '../document/lineage.ts'
import ChatDocument, { type ChatParent, firstWordsSummary, userSpeakerLabel } from '../document/mod.ts'
import { universeOf, verifyResumeCandidate } from '../document/resume.ts'
import { atxHeading, markdownLines } from '../document/shape.ts'
import { chatStatistics } from '../document/statistics.ts'
import {
  buildChatTranscript,
  buildPersonTranscript,
  CHAT_ENRICH,
  MEMORY_TRANSCRIPT_CHARS,
  visibleTurnText,
} from '../enrich.ts'
import { type ChatEnrichmentState, reconcileFinalEnrichment } from '../enrichment.ts'
import { type ChatRecap, writeChatSummary } from '../summarySection.ts'
import type { ConversationMessage } from '../type.d.ts'
import { chatLogPath, writeChatLog } from './logFile.ts'
import type { ResumeSession } from './mod.ts'
import type { ChatRecovery } from './recovery.ts'

// -----------------------------------------------------------------------------
// Enrichment — the AI-backed choices a save makes
// -----------------------------------------------------------------------------

/** What the tag and rel choosers read: who wrote it, what it's called, what it says. */
export interface EnrichSubject {
  from: string
  summary: string
  body: string
  existingRel?: string[]
  /** The people on the records the session read — a bare name resolves among them first */
  contextNames?: string[]
}

/**
 * The choices that need a model. Injectable so tests run offline — the
 * default is the real corpus-backed implementation, so a host that passes
 * nothing gets the same filing behavior as every other host.
 */
export interface SaveEnricher {
  summarize(transcript: string): Promise<string | undefined>
  chooseTags(subject: EnrichSubject): Promise<string | undefined>
  chooseRel(subject: EnrichSubject): Promise<string[] | undefined>
  /** Ground overt conversational references to notebook files, including on resume. */
  chooseDocumentRel?(input: DocumentRelInput): Promise<string[] | undefined>
  /**
   * Distill cross-session memories (ai/memory/ ops) from the finished
   * conversation. Optional: a host that passes no memoryDir never invokes
   * it, and undefined means abstain — the save proceeds without memory ops.
   */
  distillMemories?(transcript: string, memories: MemoryEntry[]): Promise<MemoryOp[] | undefined>
  /**
   * Discover who the conversation discussed and distill durable person
   * facts (people/ profile ops) for them. Owns its subject discovery so the
   * save needs no people transport of its own. `contextNames` are the people
   * on the records the session read: a bare name settles among them before
   * the interaction score. Optional: a host that does not opt into `people`
   * never invokes it, and undefined means abstain — the save proceeds
   * without profile ops.
   */
  distillPersonFacts?(
    transcript: string,
    today: string,
    contextNames?: string[],
    priorityEvidence?: string[],
  ): Promise<PersonSaveDistill | undefined>
  /**
   * Choose the closing title and summary together. A branch's inherited
   * opening provides context only. Either part may be unavailable.
   */
  writeSummary?(input: { turns: ConversationMessage[]; earlier: ConversationMessage[] }): Promise<ChatRecap | undefined>
  /**
   * The day section a new chat's entry goes under, from what the chat was
   * about. Undefined means abstain: the host's category stands.
   */
  chooseDayCategory?(subject: EnrichSubject): Promise<ChatDayCategory | undefined>
}

/** What a person distillation hands the save: who was seen, what was learned. */
export interface PersonSaveDistill {
  subjects: PersonSubjectRef[]
  facts: PersonFacts[]
  priorities?: Promise<PersonPriorities[]>
  unlisted: UnlistedPerson[]
}

const FINAL_CHAT_ENRICH_MODEL: ModelChoice = { task: 'chat-enrichment-final' }

export const corpusEnricher: SaveEnricher = {
  summarize: (transcript) => summarizeTranscript(transcript, { kind: CHAT_ENRICH.kind }),
  chooseTags: (subject) => autoTagMessage(subject, { ...CHAT_ENRICH, model: FINAL_CHAT_ENRICH_MODEL }),
  chooseRel: (subject) => autoRelMessage(subject, { ...CHAT_ENRICH, model: FINAL_CHAT_ENRICH_MODEL }),
  chooseDocumentRel: (input) => resolveDocumentRel({ ...input, model: input.model ?? FINAL_CHAT_ENRICH_MODEL }),
  distillMemories: (transcript, memories) => distillMemories({ transcript, memories, kind: CHAT_ENRICH.kind }),
  // Discovery + distill live in the lib (shared with meeting:new): subjects
  // resolve through the service's people index, so people/ vs people-old/
  // never reaches this side, and the user is never their own subject.
  distillPersonFacts: (transcript, today, contextNames, priorityEvidence) =>
    distillPersonFactsFromText({
      text: transcript,
      priorityEvidence,
      today,
      userLabel: userSpeakerLabel(),
      kind: CHAT_ENRICH.kind,
      contextNames,
    }),
  writeSummary: (input) => writeChatSummary({ ...input, userLabel: userSpeakerLabel() }),
  chooseDayCategory: (subject) => chatDayCategory({ summary: subject.summary, transcript: subject.body }),
}

/** A goal's reference stays the same when it moves out of the active folder. */
export function createdRefs(paths: readonly string[] | undefined, baseDir: string): string[] | undefined {
  const refs = (paths ?? [])
    .map((p) => {
      const file = notebookMarkdown(baseDir, p)
      if (file && path.dirname(file.relative) === activeGoalsDir('goals'))
        return `goals/${goalNameFromPath(file.relative)}`
      return documentTimeRef(p, baseDir)?.replace(/\.md$/, '')
    })
    .filter((ref): ref is string => Boolean(ref))
  return refs.length ? [...new Set(refs)] : undefined
}

/** Explicit reads link the original record, including records outside the time tree. */
export function readRefs(paths: readonly string[] | undefined, baseDir: string, self: string): string[] {
  return (paths ?? []).flatMap((file) => {
    const absolute = path.resolve(baseDir, file)
    const relative = path.relative(baseDir, absolute)
    if (
      absolute === self ||
      !relative ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative) ||
      !/\.md$/i.test(relative)
    )
      return []
    return [(documentTimeRef(relative, baseDir) ?? relative).replace(/\.md$/i, '')]
  })
}

function firstYamlName(raw: unknown): string | undefined {
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  if (Array.isArray(raw)) {
    const first = raw.find((item): item is string => typeof item === 'string' && item.trim().length > 0)
    return first?.trim()
  }
  return undefined
}

const NESTED_PERSON_PATH_RE = /^(?:people|people-old)\/\d{4}\/[^/]+\/([^/]+)\.md$/i
const PROJECT_OVERVIEW_RE =
  /^projects\/(?:open|closed|completed|archived|paused|backlog)(?:\/\d{4})?\/([^/]+)\/_project\/overview\.md$/i

function notebookMarkdown(baseDir: string, file: string) {
  if (typeof file !== 'string') return
  const absolute = path.resolve(baseDir, file)
  const relative = path.relative(baseDir, absolute).replaceAll('\\', '/')
  if (relative.startsWith('../') || path.isAbsolute(relative) || !/\.md$/i.test(relative)) return
  return { absolute, relative }
}

/**
 * Canonicalize explicit notebook reads into Sky's standard `rel` spellings:
 * - dated records -> `YYYY-MM-DD/...`
 * - people / orgs profiles -> canonical `name:` from YAML (e.g. `Jane Doe`, `Northwind Labs`)
 * - project overviews -> `projects/<Name>`
 * Falls back cleanly to the extensionless relative path when a file is absent on disk.
 */
export async function canonicalReadRefs(
  paths: readonly string[] | undefined,
  baseDir: string,
  self: string,
): Promise<string[]> {
  const out: string[] = []
  const seen = new Set<string>()
  for (const file of paths ?? []) {
    const record = notebookMarkdown(baseDir, file)
    if (!record || record.absolute === self) continue
    const { absolute, relative } = record

    let ref: string | undefined
    const timeRef = documentTimeRef(relative, baseDir)
    if (timeRef) {
      ref = timeRef.replace(/\.md$/i, '')
    } else if (/^(?:people|people-old|orgs)\//i.test(relative)) {
      const content = await readTextFile(absolute).catch(() => null)
      if (content !== null) {
        const name = firstYamlName(Document.fromMarkdown(content).yaml['name'])
        if (name) ref = name
      }
      if (!ref) {
        const nested = NESTED_PERSON_PATH_RE.exec(relative)
        ref = nested ? nested[1]!.replace(/[-_]+/g, ' ').trim() : relative.replace(/\.md$/i, '')
      }
    } else {
      const projectMatch = PROJECT_OVERVIEW_RE.exec(relative)
      if (projectMatch) {
        const content = await readTextFile(absolute).catch(() => null)
        const name = content !== null ? firstYamlName(Document.fromMarkdown(content).yaml['name']) : undefined
        ref = `projects/${name ?? projectMatch[1]!}`
      } else {
        ref = relative.replace(/\.md$/i, '')
      }
    }

    const key = ref.toLowerCase()
    if (!ref || seen.has(key)) continue
    seen.add(key)
    out.push(ref)
  }
  return out
}

/**
 * Collapse multiple daily message files belonging to the same multi-day Slack or email
 * thread (`joinsDays(medium)` + shared `follow`/`threadId`/`chat` key) down to the newest
 * day's file, which opens the entire joined conversation page. Protected refs (e.g. manually
 * added or previously saved links) are never dropped.
 */
export async function collapseMessageThreadRefs(
  refs: readonly string[],
  baseDir: string,
  protectedKeys: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  type MsgMeta = { index: number; ref: string; keys: string[]; protected: boolean }
  const messages: MsgMeta[] = []
  await Promise.all(
    refs.map(async (ref, index) => {
      if (!ref.includes('/actions/messages/')) return
      const candidate = resolveTimeRef(`${ref}.md`) ?? (ref.endsWith('.md') ? ref : `${ref}.md`)
      if (!isMessagePath(candidate)) return
      const abs = path.resolve(baseDir, candidate)
      const content = await readTextFile(abs).catch(() => null)
      if (content === null) return
      const doc = Document.fromMarkdown(content)
      if (!joinsDays(doc.yaml['medium'])) return
      const keys = conversationKeys(doc.yaml)
      if (keys.length === 0) return
      messages.push({
        index,
        ref,
        keys,
        protected: protectedKeys.has(ref.trim().toLowerCase()),
      })
    }),
  )
  if (messages.length < 2) return [...refs]

  // Union-find across shared conversation keys.
  const parent = messages.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)))
  const byKey = new Map<string, number>()
  messages.forEach((msg, i) => {
    for (const key of msg.keys) {
      const prev = byKey.get(key)
      if (prev === undefined) byKey.set(key, i)
      else parent[find(i)] = find(prev)
    }
  })

  const groups = new Map<number, MsgMeta[]>()
  messages.forEach((msg, i) => {
    const root = find(i)
    const group = groups.get(root)
    if (group) group.push(msg)
    else groups.set(root, [msg])
  })

  const drop = new Set<number>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const hasProtected = group.some((m) => m.protected)
    if (hasProtected) {
      for (const m of group) if (!m.protected) drop.add(m.index)
    } else {
      // Keep the newest day's ref (lexical `YYYY-MM-DD/...` puts newest last).
      let newest = group[0]!
      for (const m of group) {
        if (m.ref.localeCompare(newest.ref) > 0) newest = m
      }
      for (const m of group) if (m.index !== newest.index) drop.add(m.index)
    }
  }
  if (drop.size === 0) return [...refs]
  return refs.filter((_, index) => !drop.has(index))
}

export interface ChatPartySources {
  /** Original notebook paths explicitly read by tools. These also join rel on their own. */
  readPaths?: readonly string[]
  /** Full names from messages the chat read in Slack or screenshots. */
  senderNames?: readonly string[]
}

/**
 * Full names from retrieved records and explicit reads can settle a bare name
 * in the chat. A profile lookup can return several namesakes, so ignore profile
 * names. Cut records count only if the chat also opened them explicitly.
 */
export async function readParties(
  contextLog: ContextTurnLog[],
  baseDir: string,
  { readPaths = [], senderNames = [] }: ChatPartySources = {},
): Promise<string[]> {
  const read = new Set<string>()
  const add = (file: string) => {
    const record = notebookMarkdown(baseDir, file)
    if (record) read.add(record.absolute)
  }
  for (const entry of contextLog) {
    for (const record of [...(entry.universe ?? []), ...(entry.diff ?? []), ...(entry.added ?? [])]) {
      if (record && !record.cut) add(record.path)
    }
  }
  for (const file of readPaths) add(file)
  const parties = await Promise.all(
    [...read].map(async (file) => {
      const names: string[] = []
      try {
        const { yaml, markdown } = Document.fromMarkdown(await readTextFile(file))
        // Most records join names with commas; some list them in YAML
        names.push(
          ...partyNames([yaml.who, yaml.from, yaml.to].flat().filter((v): v is string => typeof v === 'string')),
        )
        if (yaml.medium === 'Slack') {
          for (const message of parseSlackConversation(markdown).messages) names.push(message.author)
        }
      } catch {
        // Keep any frontmatter names even if a saved Slack conversation could not be parsed.
      }
      return names
    }),
  )
  return [...new Set([...parties.flat(), ...senderNames])].filter((name) => /\S\s+\S/.test(name))
}

// -----------------------------------------------------------------------------
// Filenames
// -----------------------------------------------------------------------------

const SLUG_MAX_WORDS = 7

function slugify(text: string, maxWords = SLUG_MAX_WORDS): string {
  // First N words, case preserved, everything non-alphanumeric becoming dashes
  const words = text.trim().split(/\s+/).slice(0, maxWords).join(' ')

  return words
    .replace(/[^a-zA-Z0-9\s]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}

/**
 * `HH-MM_Slugified-Summary.md`. The time key leads so a day's chats sort
 * chronologically by name, which is what listDayChats relies on.
 */
export function chatFilename(startTime: PlainDateTime, summary: string): string {
  return `${startTime.time.replace(':', '-')}_${slugify(summary)}.md`
}

/**
 * Where a new chat files: in its day's chats folder, or — for a branch —
 * in the folder beside its parent, carrying the parent's name. The
 * notebook root is the time directory's parent, the footing parent keys
 * are written on.
 */
export function chatFilePath(input: {
  timeDir: string
  day: PlainDate
  startTime: PlainDateTime
  summary: string
  parent?: ChatParent | null
}): string {
  const name = chatFilename(input.startTime, input.summary)
  if (input.parent) {
    const parentPath = path.join(path.dirname(input.timeDir), input.parent.chat)
    if (input.parent.kind === 'thread') {
      // Two different responses can start identically named threads in the same minute.
      const key = input.parent.key?.slice(0, 12) ?? String(input.parent.turn)
      return path.join(replyThreadsDir(parentPath), name.replace(/\.md$/, `_${key}.md`))
    }
    return path.join(branchDir(parentPath), name)
  }
  return path.join(input.timeDir, dayAIChatsDir(input.day), name)
}

// -----------------------------------------------------------------------------
// Save
// -----------------------------------------------------------------------------

export interface SaveChatInput extends ChatPartySources {
  /** Continuation and tool activity live in the chat's log, alongside its statistics. */
  continuation?: ChatRecovery
  /**
   * Where saved chats keep their logs, under Sky's state (logFile.ts). The
   * transcript in the notebook holds the conversation alone.
   */
  chatLogDir: string
  /** The full conversation, oldest first — a branch's parent turns included */
  turns: ConversationMessage[]
  /** Per-turn context log, including entries a resume carried forward */
  contextLog: ContextTurnLog[]
  /** The session being written back, or null for a chat that has no file yet */
  resume: ResumeSession | null
  /**
   * For a new branch: the chat it left and the turn it left after. The
   * file holds only what follows — the shared turns stay in the parent's
   * file — and it lands in the folder beside the parent. A resumed branch
   * carries this on its resume instead.
   */
  parent?: ChatParent | null
  /** Messages at the head of `turns` that are the parent's; left out of the file. A resume carries its own count. */
  inherited?: number
  /**
   * A branch pins the parent's filename before either chat is filed.
   * The saved heading can still change independently of that path.
   */
  title?: string
  /** Notebook time root — a new chat files under its day directory */
  timeDir: string
  /** The day the chat files under (--when can shift this off the start stamp) */
  day: PlainDate
  /** Session start: names the file and keys the day-file entry */
  startTime: PlainDateTime
  /** Session end: stamps updated: and any recovery copy */
  endTime: PlainDateTime
  /** url → title for external artifacts the session's tools touched */
  externalFiles?: ReadonlyMap<string, string>
  /** Files the session's tools copied into the day's attachments */
  attachments?: readonly Attachment[]
  /** Durable approval keys the session holds (already seeded from any resume) */
  approvals?: readonly string[]
  /**
   * Notebook documents this session's tools created — the chat's own
   * products. They join rel as facts, without a model's say; a chat that
   * wrote a note is about that note.
   */
  createdPaths?: readonly string[]
  /**
   * Records the host knows this chat is about, as rel references (`decisions/<Name>`). A chat opened on a
   * record is about that record, whatever it read: they join rel as facts on every save.
   */
  aboutRefs?: readonly string[]
  /** Live progressive tags/rel plus manual edits to reconcile at Save & close. */
  enrichment?: ChatEnrichmentState
  /** Choose tags from the archived-chat corpus when the chat has none */
  autoTag?: boolean
  /** Suggest entities, including new projects and places on resume, and resolve referenced notebook records. */
  autoRel?: boolean
  /**
   * Refresh the title and `## Summary` together on new turns or when
   * completing a light save. Keep existing values if the writer abstains.
   */
  writeSummary?: boolean
  /**
   * Log a new chat or update the label on its original day link.
   * `stateDir` selects the same day write lock used by the day page.
   */
  logToDay?: { category: string; stated?: boolean; stateDir?: string } | null
  /**
   * The AI-owned memory store (ai/memory/) — the one notebook space with a
   * standing write license. When set, the save distills the conversation
   * into memory ops and applies them; absent, no memory work happens.
   */
  memoryDir?: string | null
  /**
   * Distill durable person facts and curate the people/ profiles of
   * whoever the conversation discussed — resolved and written through the
   * notebook service, never deleting (see models/Person/write.ts). Off by
   * default; no profile work happens unless set.
   */
  people?: boolean
  /** Test seam: the document transport profile writes go through */
  personIO?: DocumentIO
  /** Test seam: the saved places a profile's location is chosen from; the notebook's by default */
  resolveLocation?: ApplyPersonFactsInput['resolveLocation']
  /** Where a refused write-back parks its transcript; defaults beside the AI error log */
  recoveryDir?: string
  onProgress?: (event: SaveProgress) => void
  /** Test seam — see SaveEnricher */
  enricher?: SaveEnricher
}

/** Emitted before the model calls, which are the slow part of a save. */
export type SaveProgress = { type: 'enriching'; choosing: Array<'tags' | 'rel'>; summary: boolean }

export type DayLogOutcome =
  | { logged: true; category: string }
  | { logged: false; reason: 'resume' }
  | { logged: false; reason: 'error'; message: string }

export interface SaveChatReport {
  /** Where the transcript landed — the recovery copy when `aborted` is set */
  path: string
  exchanges: number
  resumed: boolean
  /** The title the chat was saved under */
  summary: string
  /** Set when a write-back was refused: the original is untouched */
  aborted?: { originalPath: string; reason: string }
  /** What the corpus chose, when it was asked and answered */
  autoTags?: string
  autoRel?: string[]
  /** Memory distillation outcomes, applied and skipped alike — the host's 🧠 lines */
  memoryOps?: MemoryOpOutcome[]
  /** Person-profile distillation outcomes, applied and skipped alike — the host's 👤 lines */
  personOps?: PersonOpOutcome[]
  /** Present only when logToDay was requested */
  dayLog?: DayLogOutcome
}

/** A light save may have kept the summary from an earlier close. */
export function needsSummary(resume: ResumeSession): boolean {
  return !resume.summarySection || resume.recovery?.pendingSummary === true
}

export async function saveChat(input: SaveChatInput): Promise<SaveChatReport> {
  const { resume, timeDir, day, startTime, endTime } = input
  const enricher = input.enricher ?? corpusEnricher

  // A branch writes only its own turns and its own log entries: the turns
  // it inherited are its parent's, in the parent's file. A chat that began
  // on its own writes everything — and so does a new branch whose parent
  // never got a file (discarded before the branch saved): the shared turns
  // have nowhere else to live, so the branch becomes a chat of its own,
  // whole, filed under its day, with no parent to point at.
  let parent = resume ? resume.parent : (input.parent ?? null)
  if (parent && !resume && !(await exists(path.join(path.dirname(timeDir), parent.chat)))) parent = null
  const inherited = parent ? (resume ? resume.inherited : (input.inherited ?? 0)) : 0
  const turns = input.turns.slice(inherited)
  const contextLog = parent ? input.contextLog.filter((entry) => entry.turn > parent.turn) : input.contextLog
  const exchanges = Math.floor(turns.length / 2)

  const pinnedTitle = input.title?.trim() || undefined
  const priorSummary = resume?.summary || pinnedTitle
  const firstWords = firstWordsSummary(turns)

  // Existing tags and entity relationships win. Referenced notebook records
  // are additive on every save, including when an earlier session had rel.
  // When live progressive enrichment ran during this session, the reasoning
  // final pass reconciles untouched live picks while preserving saved items
  // and every manual addition or removal.
  const enrichment = input.enrichment
  const priorTags = resume && resume.tags.length > 0 ? resume.tags : undefined
  const priorRel = resume && resume.rel.length > 0 ? resume.rel : undefined
  const previousTurns = resume?.own.conversation.length ?? 0
  const addedTurns = turns.length > previousTurns
  const reconcileLive = Boolean(enrichment && enrichment.enrichedTurn > 0 && (!resume || addedTurns))
  const wantTags = input.autoTag === true && (!priorTags || reconcileLive)
  const appendRel = Boolean(priorRel && !reconcileLive)
  const wantRel = input.autoRel === true && (!priorRel || addedTurns)
  const wantDocumentRel = input.autoRel === true && Boolean(enricher.chooseDocumentRel)
  const summaryDue = addedTurns || (resume !== null && needsSummary(resume))
  const wantSummary = input.writeSummary === true && Boolean(enricher.writeSummary) && summaryDue
  // Asked once, for the entry a new chat's first save writes; a stated category is the person's own.
  const wantDayCategory = Boolean(
    input.logToDay && !input.logToDay.stated && !resume && parent?.kind !== 'thread' && enricher.chooseDayCategory,
  )
  const baseDir = path.dirname(timeDir)

  if (wantTags || wantRel || wantDocumentRel || wantSummary) {
    const choosing: Array<'tags' | 'rel'> = []
    if (wantTags) choosing.push('tags')
    if (wantRel || wantDocumentRel) choosing.push('rel')
    input.onProgress?.({ type: 'enriching', choosing, summary: wantSummary })
  }

  const transcript = buildChatTranscript(turns)
  const subject: EnrichSubject = { from: userSpeakerLabel(), summary: priorSummary ?? firstWords, body: transcript }
  // Rel reads the whole conversation. The classifier's packed transcript
  // clips an assistant turn to 1,200 characters; an organization named nine
  // times in one 8k reply never reached the chooser that way (2026-10-06).
  const relSubject: EnrichSubject = { ...subject, body: buildPersonTranscript(turns) }
  const wantMemory = Boolean(input.memoryDir && enricher.distillMemories)
  const wantPeople = Boolean(input.people && enricher.distillPersonFacts)
  const memoryTranscript = wantMemory ? buildChatTranscript(turns, { maxChars: MEMORY_TRANSCRIPT_CHARS }) : ''
  const personTranscript = wantPeople ? buildPersonTranscript(turns) : ''
  // The people on the records the session read settle a bare name for rel
  // and profile facts alike. The whole log, as for document refs below: a
  // branch's bare name can mean someone on a record its parent read.
  const contextNames: Promise<string[]> =
    (wantRel && !appendRel) || wantPeople ? readParties(input.contextLog, baseDir, input) : Promise.resolve([])
  const chooseRel = async () => {
    if (!wantRel) return undefined
    if (!appendRel) return enricher.chooseRel({ ...relSubject, contextNames: await contextNames })
    // Preserve a filed chat's curation. Include the preceding exchange for
    // context, but only append places and projects from the continuation.
    const refs = await enricher
      .chooseRel({
        ...subject,
        summary: firstWordsSummary(turns.slice(previousTurns)),
        body: buildPersonTranscript(turns.slice(Math.max(0, previousTurns - 2))),
        existingRel: priorRel,
      })
      .catch(() => undefined)
    const additions = refs?.filter((ref) => ref.startsWith('places/') || ref.startsWith('projects/'))
    return additions?.length ? additions : undefined
  }
  // Beside the choices below; only the day entry reads it.
  const dayCategory: Promise<ChatDayCategory | undefined> = wantDayCategory
    ? enricher.chooseDayCategory!(relSubject).catch(async (err) => {
        await logAIError({ source: 'ai:chat', stage: 'day-category', message: (err as Error).message })
        return undefined
      })
    : Promise.resolve(undefined)
  const [autoTags, autoRel, documentRel, memoryPlan, personDistill, recap] = await Promise.all([
    wantTags ? enricher.chooseTags(subject) : Promise.resolve(undefined),
    chooseRel(),
    wantDocumentRel
      ? enricher.chooseDocumentRel!({
          turns,
          today: endTime.plainDate.ymd,
          baseDir,
          // A branch can refer to a record its parent had in context, but
          // only its own conversation supplies references to be filed.
          contextPaths: universeOf(input.contextLog),
          excludePaths: resume ? [resume.filePath] : [],
        }).catch(async (err) => {
          await logAIError({ source: 'ai:chat', stage: 'rel:documents', message: (err as Error).message })
          return undefined
        })
      : Promise.resolve(undefined),
    // A distillation failure must never fail the save — abstain instead,
    // logged: this catch covers the store read (the distiller logs its own
    // model failures before returning undefined).
    wantMemory
      ? loadMemories(input.memoryDir as string)
          .then(async (memories) => {
            const entries = memories.filter(availableToLegacyReaders)
            return {
              expectedRevisions: memoryRevisions(entries),
              ops: await enricher.distillMemories!(memoryTranscript, entries),
            }
          })
          .catch(async (err) => {
            await logAIError({ source: 'ai:chat', stage: 'memory', message: (err as Error).message })
            return undefined
          })
      : Promise.resolve(undefined),
    // Same abstain contract for the CRM — the enricher owns its subject
    // discovery, so this catch is the whole safety net around it.
    wantPeople
      ? contextNames
          .then((names) =>
            enricher.distillPersonFacts!(
              personTranscript,
              endTime.plainDate.ymd,
              names,
              turns.filter((turn) => turn.role === 'user').map(visibleTurnText),
            ),
          )
          .catch(async (err) => {
            await logAIError({ source: 'ai:chat', stage: 'people', message: (err as Error).message })
            return undefined
          })
      : Promise.resolve(undefined),
    wantSummary
      ? enricher.writeSummary!({ turns, earlier: input.turns.slice(0, inherited) }).catch(async (err) => {
          await logAIError({ source: 'ai:chat', stage: 'summary', message: (err as Error).message })
          return undefined
        })
      : Promise.resolve(undefined),
  ])
  // Use the short classifier only as a fallback. A normal close needs one
  // reading of the conversation for both the heading and the bullets.
  const liveTitle = input.continuation?.host?.title
  const fallback = priorSummary || (wantSummary && typeof liveTitle === 'string' && liveTitle.trim())
  const summary = recap?.title?.trim() || fallback || (await enricher.summarize(transcript)) || firstWords
  const relDay = (resume && documentTimeRef(resume.filePath, baseDir)?.slice(0, 10)) || day.ymd

  let savePath: string
  if (resume) {
    // Write back to the original file: filename and created stay stable
    // (day-file links and the chats resolver depend on the filename).
    savePath = resume.filePath
  } else {
    savePath = chatFilePath({ timeDir, day, startTime, summary: pinnedTitle ?? summary, parent })
    const chatsDir = path.dirname(savePath)
    if (!(await exists(chatsDir))) {
      await mkdir(chatsDir, { recursive: true })
    }
  }

  const resolvedReads = await canonicalReadRefs(input.readPaths, baseDir, savePath)
  const factualRel =
    mergeDocumentRel(
      artifactRelEntries(input.externalFiles ?? new Map(), enrichment ? enrichment.savedRel : priorRel),
      [...(createdRefs(input.createdPaths, baseDir) ?? []), ...resolvedReads, ...(input.aboutRefs ?? [])],
      baseDir,
      relDay,
    ) ?? []

  let finalRel: string[] | undefined
  let finalTags: string[] | undefined
  if (enrichment) {
    const finalAutoRel =
      autoRel !== undefined || documentRel !== undefined
        ? (mergeDocumentRel(autoRel, documentRel, baseDir, relDay) ?? [])
        : undefined
    const reconciled = reconcileFinalEnrichment(enrichment, {
      tags: autoTags?.split('; '),
      rel: finalAutoRel,
      factualRel,
    })
    const protectedKeys = new Set([...enrichment.manualRel, ...enrichment.savedRel].map((r) => r.trim().toLowerCase()))
    const collapsed = await collapseMessageThreadRefs(reconciled.rel, baseDir, protectedKeys)
    finalRel = collapsed.length > 0 ? collapsed : undefined
    finalTags = reconciled.tags.length > 0 ? reconciled.tags : undefined
  } else {
    const mergedRel = mergeDocumentRel(
      mergeDocumentRel(
        mergeRel(mergeRel(priorRel, autoRel), artifactRelEntries(input.externalFiles ?? new Map(), priorRel)),
        documentRel,
        baseDir,
        relDay,
      ),
      [...(createdRefs(input.createdPaths, baseDir) ?? []), ...resolvedReads, ...(input.aboutRefs ?? [])],
      baseDir,
      relDay,
    )
    const protectedKeys = new Set((priorRel ?? []).map((r) => r.trim().toLowerCase()))
    finalRel = mergedRel ? await collapseMessageThreadRefs(mergedRel, baseDir, protectedKeys) : undefined
    finalTags = priorTags ?? autoTags?.split('; ')
  }

  const doc = ChatDocument.create({
    summary,
    messages: turns,
    created: resume?.created ?? startTime.plainDate.ymd,
    updated: endTime.plainDate.ymd,
    // Artifact links ride alongside whichever rel won (hand-written,
    // resumed, or auto) — a session that touched a Google file always
    // records it, deduped against entries already carrying the URL.
    rel: relWithReasons(finalRel, resume?.relationships),
    tags: finalTags,
    // Files read into the session join whatever the resumed file already
    // listed — a document is recorded once however many sessions read it.
    attachments: mergeAttachments(resume?.attachments, input.attachments),
    // Union with the file's own keys so a host that never wires approvals
    // writes a resumed session back without erasing what the file recorded.
    approvals: [...new Set([...(resume?.approvals ?? []), ...(input.approvals ?? [])])],
    parent,
    summarySection: recap?.text ? { text: recap.text } : (resume?.summarySection ?? null),
  })

  // Memory and profile ops apply before the transcript serializes so this
  // save's context log records them — as a NEW final entry, never a
  // mutation of a carried-forward one: the resume write-back self-check
  // compares restored entries byte-for-byte. The memory and profile files
  // themselves are written even if a resume write-back is later refused —
  // the conversation happened, and the refusal gate protects the original
  // transcript, not the stores.
  let logEntries = contextLog
  let memoryOutcomes: MemoryOpOutcome[] | undefined
  if (input.memoryDir && memoryPlan?.ops?.length) {
    memoryOutcomes = await applyMemoryOps({
      memoryDir: input.memoryDir,
      ops: memoryPlan.ops,
      expectedRevisions: memoryPlan.expectedRevisions,
      when: endTime.toString(),
      source: path.relative(path.dirname(timeDir), savePath),
    })
  }
  let personOutcomes: PersonOpOutcome[] | undefined
  if (personDistill) {
    personOutcomes = await applyPersonFacts({
      facts: personDistill.facts,
      priorities: personDistill.priorities,
      unlisted: personDistill.unlisted,
      subjects: personDistill.subjects,
      today: endTime.plainDate.ymd,
      io: input.personIO ?? serviceDocumentIO(),
      resolveLocation: input.resolveLocation ?? notebookLocations(),
    })
  }
  if ((memoryOutcomes && memoryOutcomes.length > 0) || (personOutcomes && personOutcomes.length > 0)) {
    logEntries = [
      ...contextLog,
      {
        turn: contextLog.at(-1)?.turn ?? 0,
        queries: [],
        ...(memoryOutcomes && memoryOutcomes.length > 0 ? { memory: memoryOutcomes } : {}),
        ...(personOutcomes && personOutcomes.length > 0 ? { people: personOutcomes } : {}),
      },
    ]
  }

  // The transcript holds the conversation. The per-turn context log, the
  // statistics and the session's continuation go to the chat's log file
  // under Sky's state (logFile.ts); resume reads them back from there. A
  // body ending inside an open code fence (a reply truncated mid-block, a
  // pasted stray ```) is sealed first, so nothing that follows the
  // conversation is ever read as code. The closer joins the body, so
  // resumes carry it and never re-seal.
  const fence = unclosedFence(doc.markdown)
  const seal = fence ? `${fence.marker.repeat(fence.length)}\n` : ''
  const text = doc.toMarkdown() + seal
  const continuation = input.continuation && {
    ...input.continuation,
    ...(!wantSummary && summaryDue && resume?.summarySection ? { pendingSummary: true } : {}),
  }
  const details = {
    statistics: chatStatistics(logEntries, turns.length),
    ...(continuation ? { session: continuation } : {}),
  }
  const home = { baseDir, chatLogDir: input.chatLogDir }
  // Transcript and log as one text, the shape a chat had before its log
  // got a file: what the write-back gate reads, what a refused save parks,
  // and what a transcript outside the notebook keeps, having nowhere to
  // key a log file.
  const withLog = text + serializeContextLog(logEntries, details)
  const markdown = chatLogPath(savePath, home) ? text : withLog

  const report: SaveChatReport = { path: savePath, exchanges, resumed: resume !== null, summary }
  if (autoTags) report.autoTags = autoTags
  const chosenRel = mergeRel(autoRel, documentRel)
  if (chosenRel) report.autoRel = chosenRel
  if (memoryOutcomes && memoryOutcomes.length > 0) report.memoryOps = memoryOutcomes
  if (personOutcomes && personOutcomes.length > 0) report.personOps = personOutcomes

  if (resume) {
    // The gate compares the file's own turns, never the joined thread a branch is.
    const refusal = await refuseWriteBack(resume, withLog)
    if (refusal) {
      report.path = await writeRecoveryCopy(withLog, endTime, input.recoveryDir)
      report.aborted = { originalPath: resume.filePath, reason: refusal }
      return report
    }
    // The log goes first: a save that fails after it leaves the transcript as it was.
    await writeChatLog(savePath, home, logEntries, details)
    // Atomic replace: a crash mid-write must never leave a truncated
    // transcript at the original path.
    const tmpPath = path.join(path.dirname(savePath), `.${path.basename(savePath)}.resume-tmp`)
    await writeTextFile(tmpPath, markdown)
    await rename(tmpPath, savePath)
  } else {
    await writeChatLog(savePath, home, logEntries, details)
    await writeTextFile(savePath, markdown)
  }

  if (input.logToDay && parent?.kind !== 'thread') {
    report.dayLog = await logChatToDay({
      timeDir,
      day,
      startTime,
      summary,
      savePath,
      category: (await dayCategory) ?? input.logToDay.category,
      resume,
      stateDir: input.logToDay.stateDir,
    })
  }

  return report
}

/** The reason a resumed session must not overwrite its file, or null to proceed. `markdown` carries the log too. */
async function refuseWriteBack(resume: ResumeSession, markdown: string): Promise<string | null> {
  if (!resume.frontmatterHealthy) {
    return 'its frontmatter is malformed and a rewrite would lose data'
  }
  const check = verifyResumeCandidate(markdown, resume.own)
  return check.ok ? null : `the write-back self-check failed (${check.reason})`
}

/**
 * Park a refused transcript somewhere durable. The session's work is real
 * even when the original file can't accept it, so losing it to a failed
 * gate would be the worse outcome by far.
 */
async function writeRecoveryCopy(markdown: string, endTime: PlainDateTime, recoveryDir?: string): Promise<string> {
  const dir = recoveryDir ?? path.dirname(AI_ERROR_LOG_PATH)
  await mkdir(dir, { recursive: true })
  const name = `resume-recovery_${endTime.plainDate.ymd}_${endTime.time.replace(':', '-')}.md`
  const recoveryPath = path.join(dir, name)
  await writeTextFile(recoveryPath, markdown)
  return recoveryPath
}

/** Change only the generated link in Complete, leaving any hand-edited label and surrounding text alone. */
async function updateDayLink(file: string, previous: string, value: string): Promise<void> {
  const content = await readOptional(file)
  if (!content) return
  let inComplete = false
  for (const { text, start, structural } of markdownLines(content)) {
    if (!structural) continue
    const heading = atxHeading(text)
    if (heading) inComplete = heading.level === 2 && heading.text.endsWith(' Complete')
    if (!inComplete) continue
    const prefix = text.match(/^[-*+] \d{2,3}:\d{2} > AI Chat -> /)?.[0]
    if (!prefix || text.slice(prefix.length) !== previous) continue
    await atomicWrite(file, content.slice(0, start + prefix.length) + value + content.slice(start + text.length))
    return
  }
}

/** A day-file failure never fails the save. The transcript is already on disk. */
async function logChatToDay(input: {
  timeDir: string
  day: PlainDate
  startTime: PlainDateTime
  summary: string
  savePath: string
  category: string
  resume: ResumeSession | null
  stateDir?: string
}): Promise<DayLogOutcome> {
  const { resume, timeDir, stateDir } = input
  if (resume && resume.summary === input.summary) return { logged: false, reason: 'resume' }
  try {
    // A branch may live under a different day's parent. Its own creation
    // date identifies the day where it was logged, even on a later resume.
    const ymd = resume?.created ?? input.day.ymd
    const file = path.join(timeDir, dayFile(ymd))
    const relativePath = path.relative(path.dirname(file), input.savePath)
    const value = `[${input.summary}](${relativePath})`
    const write = async (): Promise<DayLogOutcome> => {
      if (resume) {
        await updateDayLink(file, `[${resume.summary}](${relativePath})`, value)
        return { logged: false, reason: 'resume' }
      }
      const key = `${input.startTime.time} > AI Chat`
      await ensureDay(input.day, timeDir)
      const dayDoc = await readDay(input.day, timeDir)
      await writeDay(
        dayDoc.setCompleteItem(key, value, { time: input.startTime.time, category: input.category }),
        timeDir,
      )
      return { logged: true, category: input.category }
    }
    return stateDir
      ? await withDayWrite({ DIR_BASE: path.dirname(timeDir), DIR_STATE: stateDir }, ymd, write)
      : await write()
  } catch (err) {
    return { logged: false, reason: 'error', message: (err as Error).message }
  }
}
