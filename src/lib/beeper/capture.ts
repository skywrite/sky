import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { writeFileDedup } from '#commands/all/email/lib/copyToAttachments.ts'
import { withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { isIMessage, type CategorizeMessageDay } from '#lib/messageDayCategory.ts'
import { DayDirFileWriter, ensureDay, messageFileName } from '#lib/nbfs/mod.ts'
import withDayWrite from '#lib/nbfs/withDayWrite.ts'
import { voiceNoteFileName } from '#lib/notebook/voiceNoteName.ts'
import slugify from '#lib/string/slugify.ts'
import { exists, readTextFile, writeTextFile } from '#shared/fs/mod.ts'
import type { Attachment } from '#shared/models/Markdown/Document/attachment.ts'
import MessageDocument from '#shared/models/Message/document/mod.ts'
import { computePreviousRef, dayAttachmentsDir, dayTimezone, readDay, writeDay } from '#shared/nbfs/mod.ts'
import { toTimeRef } from '#shared/nbfs/timeRef.ts'
import { calendarLocal, Instant, PlainDate, type PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import {
  BeeperError,
  type BeeperAccount,
  type BeeperAttachment,
  type BeeperChat,
  type BeeperClient,
  type BeeperMessage,
  type BeeperUser,
} from './client.ts'
import {
  holdsFirstContactPitches,
  PitchScreenReceiptSchema,
  type FirstContactPitchScreen,
} from './firstContactPitch.ts'
import { beeperText } from './text.ts'

/**
 * The capture: Beeper's chats become the notebook's saved messages, one file
 * per chat per day, in the shape the Gmail capture already writes. Each run
 * asks Beeper which chats moved since the last run, pulls the messages after
 * what each chat has shown, and appends them to the day's file. Your own messages
 * are saved too, so Sky can see when you answered. A chat whose messages
 * Beeper leaves unanswered is skipped so the rest still save, and asked for
 * again every hour (docs/README.md, "When Beeper is closed or stops answering").
 */

export type BeeperSource = Pick<BeeperClient, 'accounts' | 'searchChats' | 'chat' | 'messages' | 'downloadAsset'>

/** A capture written by the Beeper sync carries its chat and account ids. */
export function beeperCapture(doc: MessageDocument): { chat: string; account: string; group: boolean } | null {
  const chat = doc.yaml.chat
  const account = doc.yaml.account
  if (typeof chat !== 'string' || !chat || typeof account !== 'string' || !account) return null
  return { chat, account, group: doc.yaml.group === true }
}

/**
 * What a source beside Beeper knows about a handle — a number or an address.
 * lib/macMessages answers from this Mac's Contacts and Messages, for the one
 * network whose names Beeper's API leaves out, iMessage.
 */
export type SenderNames = {
  /**
   * What is known about a handle: a name, whether the phone files the sender
   * as known, and where the name came from — `notebook` for one of the
   * person's own records, which outranks the messenger's name.
   */
  resolve(handle: string): { name: string | null; known: boolean | null; source?: 'notebook' | 'contacts' } | null
}

export type BeeperSyncOptions = {
  client: BeeperSource
  /** The notebook's `time` directory. */
  timeDir: string
  attachmentsDir: string
  stateFile: string
  /** Sky's state directory, for the same day-write lock used by the web and other commands. */
  stateDir?: string
  /** When this run started, as an ISO instant. */
  now: string
  /** The notebook's current zone; a day with its own `tz:` re-renders in that zone. */
  timezone: string
  dayTimezone?: (day: string) => Promise<string>
  /** How far back the first run reaches. */
  backfillDays?: number
  chatLimit?: number
  messageLimit?: number
  attachmentLimit?: number
  /** Names for the people Beeper shows by number or address alone */
  names?: SenderNames
  /** The notebook owner's name: the owner's side on every network, over the network's own profile name */
  ownerName?: string
  /**
   * The words of a voice note Beeper hands over without a transcription: the
   * sync command passes Sky's transcription provider. Nothing waits on the
   * person; a voice note that cannot be transcribed is listed by file name.
   */
  transcribe?: (audio: Uint8Array, fileName: string) => Promise<string>
  /** How long a saved voice note runs, in seconds, for its heading; null when unknown */
  duration?: (file: string) => Promise<number | null>
  /**
   * What a voice note says, as the words that name its file: the sync command
   * passes a quick model. Without it, or without an answer, the recording
   * keeps the name it arrived with.
   */
  voiceNoteName?: (transcript: string) => Promise<string | undefined>
  category?: string
  /** Chooses only the new day entry's section; existing entries and saved message metadata keep their values. */
  categorizeIMessage?: CategorizeMessageDay
  /** Jev screens initial outreach before any notebook files or attachments are saved. */
  screenFirstContactPitch?: FirstContactPitchScreen
  /** Beeper was just restarted: every chat it left unanswered is asked for now, and that restart counts as theirs. */
  afterRestart?: boolean
  dryRun?: boolean
  log?: (line: string) => void
}

export type BeeperSyncResult = {
  chats: number
  messages: number
  /** Time refs of the files written or extended. */
  files: string[]
  skipped: { chat: string; reason: string }[]
  /** Networks left to agent-slack. */
  accountsSkipped: string[]
  /** Networks whose switch is off. */
  accountsOff: string[]
  /** Chats from unknown senders held back this run, by how Beeper names the sender. */
  held: { chat: string; network: string }[]
  notes: string[]
  /** False when the chat limit cut the run short; the next run continues. */
  complete: boolean
  /** Chats Beeper left unanswered this run that no restart has been tried for: the caller restarts Beeper for them. */
  unanswered: string[]
  /** Every chat Beeper is leaving unanswered, and since when, for the sidebar's notice. */
  stuck: { chat: string; since: string }[]
}

/**
 * What Sky does with one of Beeper's chat accounts. A network the person has
 * not chosen yet waits with `save` off; `groups` off keeps that network to
 * one-to-one chats. `chosen` is set the first time the person decides.
 */
export const AccountRuleSchema = z.object({
  network: z.string().default(''),
  save: z.boolean().default(false),
  groups: z.boolean().default(false),
  /** A one-to-one chat from someone with no name in the contacts is held for a look, not saved. */
  holdUnknown: z.boolean().default(true),
  /** Defaults to on for Telegram; other networks can opt in. Independent of unknown-sender holding. */
  holdPitches: z.boolean().optional(),
  chosen: z.boolean().default(false),
})
export type AccountRule = z.infer<typeof AccountRuleSchema>

/** A chat held back: who wrote, what they opened with, and how much has come. */
export const HeldChatSchema = z.object({
  network: z.string().default(''),
  /** How Beeper names the sender, including named senders making first-time pitches */
  who: z.string().default(''),
  /** The newest message's first line */
  first: z.string().default(''),
  /** The newest message's instant */
  at: z.string(),
  /** Messages in the last month */
  count: z.number().default(0),
  reason: z.literal('first-time pitch').optional(),
})
export type HeldChat = z.infer<typeof HeldChatSchema>

/** The last run, kept for the settings page. */
export const LastRunSchema = z.object({
  at: z.string(),
  chats: z.number().default(0),
  messages: z.number().default(0),
  files: z.number().default(0),
  skipped: z.array(z.object({ chat: z.string(), reason: z.string() })).default([]),
  accountsOff: z.array(z.string()).default([]),
  complete: z.boolean().default(true),
  notes: z.array(z.string()).optional(),
})
export type LastRun = z.infer<typeof LastRunSchema>

const ChatStateSchema = z.object({
  title: z.string().default(''),
  network: z.string().default(''),
  /** The person said Save on a held chat: its sender counts as known from then on */
  known: z.boolean().optional(),
  /** An owner reply found in available history rules out first-contact screening on later runs. */
  replied: z.boolean().optional(),
  pitchScreen: PitchScreenReceiptSchema.optional().catch(undefined),
  /** The instant of the newest message the chat has shown; the next run looks from an hour before it */
  newest: z.string().optional(),
  seen: z.array(z.string()).default([]),
  /** Day → the file that day, as `time/...` path. */
  files: z.record(z.string(), z.string()).default({}),
})
const SyncScanSchema = z.object({
  startedAt: z.string().refine((value) => instantMs(value) !== null),
  since: z.string().refine((value) => instantMs(value) !== null),
  boundary: z.string().refine((value) => instantMs(value) !== null),
  cursor: z.string().min(1).optional(),
})
type SyncScan = z.infer<typeof SyncScanSchema>
/** A chat whose messages Beeper did not answer: skipped while the rest save, and asked for again every hour. */
const StuckChatSchema = z.object({
  /** How the chat reads in notes and in the sidebar */
  chat: z.string(),
  /** When Beeper first left it unanswered */
  since: z.string(),
  /** When Sky last asked for it */
  tried: z.string(),
  /** Beeper was restarted after it went unanswered, so this chat asks for no further restart */
  restarted: z.boolean().default(false),
})

export const BeeperSyncStateSchema = z.object({
  version: z.literal(1),
  lastSync: z.string().optional(),
  /** A bounded scan resumes in the same time window after a limit, retry, or service restart. */
  scan: SyncScanSchema.optional().catch(undefined),
  chats: z.record(z.string(), ChatStateSchema).default({}),
  /** By Beeper's account id. */
  accounts: z.record(z.string(), AccountRuleSchema).default({}),
  /** By chat id: chats from unknown senders, waiting for a look. */
  held: z.record(z.string(), HeldChatSchema).default({}),
  /** By chat id: chats Beeper left unanswered. Absent until one is. */
  stuck: z.record(z.string(), StuckChatSchema).optional(),
  lastRun: LastRunSchema.optional(),
})
export type BeeperSyncState = z.infer<typeof BeeperSyncStateSchema>
type ChatState = z.infer<typeof ChatStateSchema>

const SEEN_LIMIT = 400
/** The last run remembers this many left-out chats. */
const SKIPPED_LIMIT = 60
/** Chats are re-listed this far behind the last run: a message can arrive after its own timestamp. */
const OVERLAP_MS = 6 * 3_600_000
/** A chat Beeper left unanswered is asked for again after this long: each try can wait 30 seconds. */
const RETRY_UNANSWERED_MS = 3_600_000
const SUMMARY_CHARS = 80
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
/** Networks that give every message a type, so one without a type is a chat event. iMessage gives none. */
const TYPED_NETWORKS = new Set(['signal', 'whatsapp'])

const EMPTY_STATE = (): BeeperSyncState => ({ version: 1, chats: {}, accounts: {}, held: {} })

export async function loadBeeperSyncState(file: string): Promise<BeeperSyncState> {
  if (!(await exists(file))) return EMPTY_STATE()
  const parsed = BeeperSyncStateSchema.safeParse(JSON.parse(await readTextFile(file)))
  return parsed.success ? parsed.data : EMPTY_STATE()
}

export async function saveBeeperSyncState(file: string, state: BeeperSyncState): Promise<void> {
  await writeJson(file, state, 2)
}
const saveState = saveBeeperSyncState

async function withStateLock<T>(file: string, run: () => Promise<T>): Promise<T> {
  try {
    return await withProcessLock(`${file}.lock`, run)
  } catch (error) {
    if (error instanceof Error && error.message === 'Background job state is busy. Try again in a moment.')
      throw new Error('Beeper is already syncing. Wait for the current check to finish, then try again.')
    throw error
  }
}

/** Serialize capture and settings changes so a running check cannot overwrite a newly requested backfill. */
export async function updateBeeperSyncState<T>(
  file: string,
  update: (state: BeeperSyncState) => T | Promise<T>,
): Promise<T> {
  return withStateLock(file, async () => {
    const state = await loadBeeperSyncState(file)
    const result = await update(state)
    await saveState(file, state)
    return result
  })
}

function restartScan(state: BeeperSyncState): void {
  delete state.lastSync
  delete state.scan
}

/** Newly admitted conversations need the normal backfill window, even when another account is up to date. */
export function updateAccountRule(
  state: BeeperSyncState,
  id: string,
  change: Partial<Pick<AccountRule, 'save' | 'groups' | 'holdUnknown' | 'holdPitches'>>,
): boolean {
  const rule = state.accounts[id]
  if (!rule) return false
  const before = { ...rule }
  if (change.save !== undefined) rule.save = change.save
  if (change.groups !== undefined) rule.groups = change.groups
  if (change.holdUnknown !== undefined) rule.holdUnknown = change.holdUnknown
  if (change.holdPitches !== undefined) rule.holdPitches = change.holdPitches
  rule.chosen = true
  if (
    rule.save &&
    (!before.save ||
      (!before.groups && rule.groups) ||
      (before.holdUnknown && !rule.holdUnknown) ||
      (holdsFirstContactPitches(before) && !holdsFirstContactPitches(rule)))
  )
    restartScan(state)
  return true
}

export function networkOf(account: BeeperAccount): string {
  return account.network?.trim() || account.accountID
}

/**
 * Every account Beeper carries gets a rule. An account seen for the first time
 * waits, off — except when the notebook already holds chats of its network,
 * which means Sky was saving it before rules existed: that one stays on,
 * groups included, so an upgrade changes nothing. Slack accounts get no rule;
 * agent-slack owns them. True when a rule was added.
 */
export function reconcileAccountRules(state: BeeperSyncState, accounts: BeeperAccount[]): boolean {
  let changed = false
  for (const account of accounts) {
    if (isSlackAccount(account)) continue
    const network = networkOf(account)
    const known = state.accounts[account.accountID]
    if (known) {
      if (known.network !== network) {
        known.network = network
        changed = true
      }
      continue
    }
    const saving = Object.values(state.chats).some((chat) => chat.network === network)
    state.accounts[account.accountID] = { network, save: saving, groups: saving, holdUnknown: !saving, chosen: false }
    changed = true
  }
  return changed
}

/** The person said Save on a held chat: from now on its sender is known, and the next check saves it. */
export function markKnown(state: BeeperSyncState, chatID: string): boolean {
  const held = state.held[chatID]
  if (!held) return false
  const chat = state.chats[chatID] ?? { title: held.who, network: held.network, seen: [], files: {} }
  state.chats[chatID] = { ...chat, known: true }
  delete state.held[chatID]
  // A held chat can be older than the incremental search window. Save must find it on the next check.
  restartScan(state)
  return true
}

export type ChatVerdict = { save: true } | { save: false; reason: string; quiet?: boolean }

const PHONE_LIKE = /^\+?[\d\s().-]{7,}$/

/** A name Beeper made up for someone with no contact: a number, an address, a handle. */
function nameless(name: string, person: BeeperUser | undefined): boolean {
  const plain = name.trim()
  if (!plain) return true
  if (PHONE_LIKE.test(plain) || plain.includes('@')) return true
  const same = (value: string | undefined) => Boolean(value && value.trim().toLowerCase() === plain.toLowerCase())
  return same(person?.phoneNumber) || same(person?.username) || same(person?.email)
}

/** The other side of a one-to-one chat. */
function otherSide(chat: BeeperChat, account: BeeperAccount | undefined): BeeperUser | undefined {
  return chat.participants?.items.find((person) => !person.isSelf && person.id !== account?.user?.id)
}

/** What this Mac knows about someone Beeper shows by number or address alone. */
function lookedUp(person: BeeperUser | undefined, names: SenderNames | undefined) {
  const handle = person?.phoneNumber?.trim() || person?.email?.trim()
  return handle && names ? names.resolve(handle) : null
}

/** The name the notebook files this person under, when one of their records carries the handle */
function notebookName(person: BeeperUser | undefined, names: SenderNames | undefined): string | undefined {
  const found = lookedUp(person, names)
  return found?.source === 'notebook' && found.name ? found.name : undefined
}

/**
 * The other side of a one-to-one chat when nobody has a name for them — not
 * Beeper's contacts, not this Mac's, and the phone never filed them as known
 * — as Beeper shows them, a number or a handle; or null when the chat is a
 * group or the person is named.
 */
export function unknownSender(
  chat: BeeperChat,
  account: BeeperAccount | undefined,
  names?: SenderNames,
): string | null {
  if (chat.type === 'group') return null
  const other = otherSide(chat, account)
  const name = other?.fullName?.trim() || chat.title.trim()
  if (!nameless(name, other)) return null
  const mac = lookedUp(other, names)
  if (mac?.name || mac?.known) return null
  return name || other?.phoneNumber?.trim() || other?.username?.trim() || other?.email?.trim() || chat.id
}

/** Resolve Beeper's generated handle lists without replacing a custom group title or losing unknown recipients. */
function groupTitle(title: string, names?: SenderNames): string {
  const handles = title.trim().split(/\s*(?:,|&)\s*/)
  const last = handles.at(-1) ?? ''
  const others = handles.length > 1 && /^\d+ others?$/.test(last) ? handles.pop() : undefined
  if (!handles.every((handle) => PHONE_LIKE.test(handle) || /^[^\s@]+@[^\s@]+$/.test(handle))) return title || 'Group'
  const resolved = handles.map((handle) => names?.resolve(handle)?.name || handle).join(', ')
  return others ? `${resolved} & ${others}` : resolved
}

/** The chat as the log and the page name it, with known names in place of raw handles. */
export function chatLabel(chat: BeeperChat, account: BeeperAccount | undefined, names?: SenderNames): string {
  if (chat.type === 'group') return groupTitle(chat.title, names)
  if (chat.type === 'single') {
    const other = otherSide(chat, account)
    const own = notebookName(other, names)
    if (own) return own
    if (nameless(chat.title, other)) return lookedUp(other, names)?.name || chat.title || chat.id
  }
  return chat.title || chat.id
}

/**
 * Whether a chat is saved, and if not, why — the one place that decides, for
 * the capture and for the settings page's preview alike. `quiet` marks the
 * reasons the capture does not report one by one: Beeper's own filing.
 */
export function judgeChat(
  chat: BeeperChat,
  account: BeeperAccount | undefined,
  rule: AccountRule | undefined,
): ChatVerdict {
  if (account && isSlackAccount(account))
    return { save: false, reason: 'saved through Sky’s Slack connection', quiet: true }
  if (!account) return { save: false, reason: 'its account is not captured' }
  const network = networkOf(account)
  if (!rule?.save) return { save: false, reason: `${network} is off`, quiet: true }
  if (chat.isReadOnly) return { save: false, reason: 'read-only' }
  if (chat.isArchived) return { save: false, reason: 'archived', quiet: true }
  if (chat.isLowPriority) return { save: false, reason: 'low priority', quiet: true }
  if (chat.isMuted) return { save: false, reason: 'muted', quiet: true }
  if (chat.type === 'group' && !rule.groups) return { save: false, reason: `groups are off for ${network}` }
  return { save: true }
}

/** Slack already reaches the notebook through agent-slack; a second copy would duplicate every thread. */
export function isSlackAccount(account: BeeperAccount): boolean {
  return (
    (account.bridge?.type ?? '').toLowerCase().includes('slack') ||
    (account.network ?? '').trim().toLowerCase() === 'slack'
  )
}

function firstName(name: string): string {
  return name
    .split(', ')
    .map((part) => part.trim().split(' ')[0])
    .filter(Boolean)
    .join(', ')
}

function instantMs(value: string): number | null {
  try {
    return Instant.from(value).epochMilliseconds
  } catch {
    return null
  }
}

function keep(message: BeeperMessage, network: string): boolean {
  if (message.isDeleted || message.isHidden) return false
  if (message.type === 'REACTION') return false
  // A disappearing-message timer or someone leaving: Beeper files the event under a person's name
  if (!message.type && TYPED_NETWORKS.has(network.toLowerCase())) return false
  // Beeper's fallback for an automated Screen Time request, not a person's message.
  if (
    network.toLowerCase() === 'imessage' &&
    beeperText(message.text) === '{{sender}} sent a message from ScreenTimeRequest'
  )
    return false
  return Boolean(message.text?.trim()) || Boolean(message.attachments?.length)
}

// One name for the owner on every network, so pages that know the owner by name always match
function selfName(account: BeeperAccount | undefined, ownerName?: string): string {
  return ownerName?.trim() || account?.user?.fullName?.trim() || account?.user?.username?.trim() || 'Me'
}

function counterpart(chat: BeeperChat, account: BeeperAccount | undefined, names?: SenderNames): string {
  const other = otherSide(chat, account)
  return (
    notebookName(other, names) ||
    other?.fullName?.trim() ||
    lookedUp(other, names)?.name ||
    other?.username?.trim() ||
    chat.title ||
    'Unknown'
  )
}

function senderOf(
  message: BeeperMessage,
  chat: BeeperChat,
  account: BeeperAccount | undefined,
  names?: SenderNames,
  ownerName?: string,
): string {
  if (message.isSender) return selfName(account, ownerName)
  const person =
    chat.participants?.items.find((candidate) => candidate.id === message.senderID) ??
    (chat.type === 'single' ? otherSide(chat, account) : undefined)
  const own = notebookName(person, names)
  if (own) return own
  const named = message.senderName?.trim()
  if (named && !nameless(named, person)) return named
  return lookedUp(person, names)?.name || named || person?.fullName?.trim() || person?.username?.trim() || 'Unknown'
}

/**
 * A voice note. Beeper flags iMessage's, but Signal's arrive as plain audio with no flag (measured 2026-11-05),
 * so audio Beeper leaves unflagged counts as one. An explicit `false` keeps a shared audio file a file.
 */
function voiceNote(attachment: BeeperAttachment): boolean {
  return attachment.isVoiceNote ?? (attachment.type === 'audio' || Boolean(attachment.mimeType?.startsWith('audio/')))
}

function attachmentKind(attachment: BeeperAttachment): string {
  if (voiceNote(attachment)) return 'Voice note'
  if (attachment.isSticker) return 'Sticker'
  if (attachment.isGif) return 'GIF'
  if (attachment.type === 'img') return 'Photo'
  if (attachment.type === 'video') return 'Video'
  if (attachment.type === 'audio') return 'Audio'
  return 'File'
}

function summarize(text: string, fallback: string): string {
  const line =
    text
      .split('\n')
      .map((part) => part.replace(/^[>#\-*\s]+/, '').trim())
      .find(Boolean) ?? ''
  const plain = line.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '')
  if (!plain) return fallback
  if (plain.length <= SUMMARY_CHARS) return plain
  const cut = plain.lastIndexOf(' ', SUMMARY_CHARS)
  return `${plain.slice(0, cut > SUMMARY_CHARS / 2 ? cut : SUMMARY_CHARS).trimEnd()}…`
}

type Section = {
  when: PlainDateTime
  sender: string
  /** The owner wrote it: the day's first message sets which way the file's from/to read */
  own: boolean
  text: string
  lines: string[]
  attachments: Attachment[]
  fallback: string
  /** The words of a voice note on one line, which name a message that has no text of its own */
  transcript?: string
  /** The message is a voice note; its length when known */
  voice?: { seconds: number | null }
}

/** Seconds as m:ss, or h:mm:ss past the hour */
function clock(seconds: number): string {
  const whole = Math.round(seconds)
  const pad = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(whole / 3600)
  const m = Math.floor((whole % 3600) / 60)
  const s = whole % 60
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

/** The message heading; a voice note says so after the name, with its length when known */
function heading(section: Section): string {
  const voice = section.voice
    ? ` (voice note${section.voice.seconds !== null ? `, ${clock(section.voice.seconds)}` : ''})`
    : ''
  return `## ${section.when.date} ${section.when.time} - **${section.sender}**${voice}`
}

function signature(section: Section): string {
  return `${heading(section)}\n\n${(section.text || section.lines[0] || '').split('\n')[0]}`
}

function render(section: Section): string {
  return `${heading(section)}\n\n${[section.text, ...section.lines].filter(Boolean).join('\n\n')}\n`
}

async function activeChats(
  client: BeeperSource,
  scan: SyncScan,
  limit: number,
): Promise<{ items: BeeperChat[]; complete: boolean; cursor?: string; note?: string }> {
  const items: BeeperChat[] = []
  let cursor = scan.cursor
  const cursors = new Set<string>()
  for (;;) {
    if (cursor) cursors.add(cursor)
    const page = await client.searchChats({
      inbox: 'primary',
      includeMuted: false,
      type: 'any',
      lastActivityAfter: scan.since,
      lastActivityBefore: scan.startedAt,
      limit: Math.min(200, Math.max(1, limit - items.length)),
      ...(cursor ? { cursor, direction: 'before' } : {}),
    })
    items.push(...page.items)
    if (!page.hasMore) return { items, complete: true }
    if (!page.oldestCursor || !page.items.length || cursors.has(page.oldestCursor)) {
      return {
        items,
        complete: false,
        cursor,
        note: 'Beeper did not provide the next page of chats. This check is incomplete; try Check now again.',
      }
    }
    cursor = page.oldestCursor
    // Keep the whole returned page even if Beeper exceeds the requested size; its cursor follows that page.
    if (items.length >= limit) return { items, complete: false, cursor }
  }
}

/** How far behind the newest message a chat has shown a run looks again, for messages that arrive out of order */
const LOOK_BACK_MS = 3_600_000

/**
 * The chat's messages newer than the floor — the boundary on first contact,
 * else an hour before the newest message the chat has shown — read
 * newest-first: the first page, then older pages while a page is still
 * entirely newer than the floor. Beeper's iMessage bridge answers no older
 * page and reads an `after` cursor as the start of history
 * (docs/2026-10-20-beeper-pages-imessage-only-forward.md), so the walk never
 * asks for `after`; `unreached` says an older page was still needed and refused.
 */
async function newMessages(
  client: BeeperSource,
  chat: BeeperChat,
  chatState: ChatState,
  boundaryMs: number,
  limit: number,
  readHistory = false,
): Promise<{ messages: BeeperMessage[]; unreached: boolean; history: BeeperMessage[]; historyComplete: boolean }> {
  const mark = chatState.newest ? instantMs(chatState.newest) : null
  const floorMs = mark === null ? boundaryMs : Math.max(boundaryMs, mark - LOOK_BACK_MS)
  const collected: BeeperMessage[] = []
  const history: BeeperMessage[] = []
  const messageIDs = new Set<string>()
  const cursors = new Set<string>()
  let page = await client.messages(chat.id)
  for (;;) {
    let reachedFloor = false
    for (const message of page.items) {
      if (messageIDs.has(message.id)) continue
      messageIDs.add(message.id)
      history.push(message)
      const at = instantMs(message.timestamp)
      if (at !== null && at < floorMs) reachedFloor = true
      else collected.push(message)
    }
    // The capture window is not the relationship history. A previous reply may be months older.
    const needHistory = readHistory && !history.some((message) => message.isSender)
    if (
      (reachedFloor && !needHistory) ||
      !page.hasMore ||
      !page.oldestCursor ||
      collected.length >= limit ||
      (readHistory && history.length >= limit) ||
      cursors.has(page.oldestCursor)
    ) {
      return { messages: collected, unreached: false, history, historyComplete: !page.hasMore }
    }
    cursors.add(page.oldestCursor)
    const older = await client.messages(chat.id, { cursor: page.oldestCursor, direction: 'before' })
    if (!older.items.length) return { messages: collected, unreached: true, history, historyComplete: false }
    page = older
  }
}

/** Beeper's sort keys are whole numbers written as text, of any length: "9" comes before "10" */
function bySortKey(a: string, b: string): number {
  if (!/^-?\d+$/.test(a) || !/^-?\d+$/.test(b)) return a.localeCompare(b)
  const difference = BigInt(a) - BigInt(b)
  return difference < 0n ? -1 : difference > 0n ? 1 : 0
}

/** The newest instant among the messages and the one the chat already kept */
function newestInstant(messages: BeeperMessage[], kept?: string): string | undefined {
  let best = kept
  let bestMs = kept ? instantMs(kept) : null
  for (const message of messages) {
    const at = instantMs(message.timestamp)
    if (at !== null && (bestMs === null || at > bestMs)) {
      best = message.timestamp
      bestMs = at
    }
  }
  return best
}

export async function syncBeeper(options: BeeperSyncOptions): Promise<BeeperSyncResult> {
  return withStateLock(options.stateFile, () => syncBeeperLocked(options))
}

async function syncBeeperLocked(options: BeeperSyncOptions): Promise<BeeperSyncResult> {
  const log = options.log ?? (() => {})
  const backfillDays = options.backfillDays ?? 7
  const chatLimit = options.chatLimit ?? 100
  const messageLimit = options.messageLimit ?? 500
  const attachmentLimit = options.attachmentLimit ?? 20
  const result: BeeperSyncResult = {
    chats: 0,
    messages: 0,
    files: [],
    skipped: [],
    accountsSkipped: [],
    accountsOff: [],
    held: [],
    notes: [],
    complete: true,
    unanswered: [],
    stuck: [],
  }
  const nowMs = instantMs(options.now)
  if (nowMs === null) throw new Error('The sync needs the current instant as ISO text.')
  const state = await loadBeeperSyncState(options.stateFile)
  const boundaryMs = state.scan ? instantMs(state.scan.boundary)! : nowMs - backfillDays * 86_400_000
  const scan: SyncScan = state.scan ?? {
    startedAt: options.now,
    since: Instant.fromEpochMilliseconds(
      state.lastSync ? Math.max(boundaryMs, (instantMs(state.lastSync) ?? boundaryMs) - OVERLAP_MS) : boundaryMs,
    ).toString(),
    boundary: Instant.fromEpochMilliseconds(boundaryMs).toString(),
  }
  state.scan = scan
  const notebookDir = path.dirname(options.timeDir)
  const zones = new Map<string, string>()
  const zoneOf = options.dayTimezone ?? ((day: string) => dayTimezone(day, options.timeDir))
  const localTime = async (timestamp: string): Promise<PlainDateTime> => {
    const first = calendarLocal(timestamp, options.timezone)
    let zone = zones.get(first.date)
    if (!zone) {
      zone = await zoneOf(first.date)
      zones.set(first.date, zone)
    }
    return zone === options.timezone ? first : calendarLocal(timestamp, zone)
  }

  const accounts = new Map<string, BeeperAccount>()
  const listed = await options.client.accounts()
  reconcileAccountRules(state, listed)
  if (!options.dryRun) await saveState(options.stateFile, state)
  for (const account of listed) {
    if (isSlackAccount(account)) {
      result.accountsSkipped.push(networkOf(account))
      continue
    }
    if (!state.accounts[account.accountID]?.save) result.accountsOff.push(networkOf(account))
    accounts.set(account.accountID, account)
  }

  for (const [id, entry] of Object.entries(state.held)) {
    if ((instantMs(entry.at) ?? 0) < boundaryMs) delete state.held[id]
  }

  // Chats Beeper left unanswered: dropped once past the boundary; after a restart, every one is asked for now.
  const stuck = (state.stuck ??= {})
  for (const [id, entry] of Object.entries(stuck)) {
    if ((instantMs(entry.since) ?? 0) < boundaryMs) delete stuck[id]
    else if (options.afterRestart) entry.restarted = true
  }
  const waiting = (id: string) =>
    Boolean(stuck[id]) && !options.afterRestart && nowMs - (instantMs(stuck[id].tried) ?? 0) < RETRY_UNANSWERED_MS
  let newlyUnanswered = 0
  /**
   * A chat whose call Beeper did not answer: kept for a later try, and the run
   * goes on without it. False sends the failure on: a dry run keeps nothing,
   * and a second chat newly going unanswered says Beeper as a whole stopped.
   */
  const leaveUnanswered = async (id: string, label: string, error: unknown): Promise<boolean> => {
    if (!(error instanceof BeeperError) || error.kind !== 'unresponsive' || options.dryRun) return false
    const known = stuck[id]
    if (!known) newlyUnanswered += 1
    stuck[id] = {
      chat: label,
      since: known?.since ?? options.now,
      tried: options.now,
      restarted: known?.restarted ?? Boolean(options.afterRestart),
    }
    await saveState(options.stateFile, state)
    if (newlyUnanswered > 1) return false
    if (!stuck[id].restarted) result.unanswered.push(label)
    result.notes.push(
      known
        ? `${label}: Beeper still does not answer for this chat. Sky skips it and tries again in an hour.`
        : `${label}: Beeper did not answer for this chat, so Sky skipped it and saved the rest. Sky tries it again in an hour.`,
    )
    return true
  }

  const chats = await activeChats(options.client, scan, chatLimit)
  result.complete = chats.complete
  if (chats.note) result.notes.push(chats.note)
  // An unanswered chat with nothing new is no longer listed; it is asked for by id so its unsaved messages are not lost.
  const items = [...chats.items]
  const listedIDs = new Set(items.map((chat) => chat.id))
  for (const [id, entry] of Object.entries(stuck)) {
    if (listedIDs.has(id) || waiting(id)) continue
    try {
      items.push(await options.client.chat(id))
    } catch (error) {
      if (await leaveUnanswered(id, entry.chat, error)) continue
      if (!(error instanceof BeeperError) || error.kind !== 'request') throw error
      // Beeper refused it outright, perhaps a chat since left: tried again later, and dropped at the boundary.
      entry.tried = options.now
    }
  }
  for (const chat of items) {
    const account = accounts.get(chat.accountID)
    const label = chatLabel(chat, account, options.names)
    const verdict = judgeChat(chat, account, state.accounts[chat.accountID])
    if (!verdict.save) {
      if (!verdict.quiet) result.skipped.push({ chat: label, reason: verdict.reason })
      continue
    }
    // Skipped without a call until its next try: each try can wait 30 seconds.
    if (waiting(chat.id)) continue
    const chatState: ChatState = state.chats[chat.id] ?? { title: '', network: '', seen: [], files: {} }
    const network = chat.network.trim() || account?.network?.trim() || 'Beeper'
    const rule = state.accounts[chat.accountID]
    const contact = lookedUp(otherSide(chat, account), options.names)
    const screenPitches = holdsFirstContactPitches(rule) && Boolean(options.screenFirstContactPitch)
    const needsScreen =
      screenPitches &&
      chat.type === 'single' &&
      !chatState.known &&
      !chatState.replied &&
      !contact?.known &&
      !contact?.name
    let fetched: Awaited<ReturnType<typeof newMessages>>
    try {
      fetched = await newMessages(options.client, chat, chatState, boundaryMs, messageLimit, needsScreen)
    } catch (error) {
      if (await leaveUnanswered(chat.id, label, error)) continue
      throw error
    }
    if (stuck[chat.id]) {
      // Kept by the chat's own save below, or by the run's last one
      delete stuck[chat.id]
      result.notes.push(`${label}: Beeper answers for this chat again, so its messages are saved.`)
    }
    const newest = newestInstant(fetched.messages, chatState.newest)
    if (fetched.unreached) {
      result.notes.push(`${label}: Beeper gave no older page; messages before the oldest shown were not reached.`)
    }
    const seen = new Set(chatState.seen)
    const kept = fetched.messages.filter((message) => keep(message, network))
    const fresh = kept
      .filter((message) => !seen.has(message.id))
      .map((message) => ({ message, at: instantMs(message.timestamp) }))
      .filter((entry): entry is { message: BeeperMessage; at: number } => entry.at !== null && entry.at >= boundaryMs)
      .sort((a, b) => a.at - b.at || bySortKey(a.message.sortKey, b.message.sortKey))
    result.chats += 1

    const replied = fetched.history.some(
      (message) => message.isSender || (account?.user?.id && message.senderID === account.user.id),
    )
    if (screenPitches && replied) chatState.replied = true
    let pitch = false
    if (needsScreen && !replied && fresh.length && options.screenFirstContactPitch) {
      const assessment = await options.screenFirstContactPitch(
        {
          account: chat.accountID,
          chat: chat.id,
          network,
          sender: label,
          owner: options.ownerName,
          historyComplete: fetched.historyComplete,
          messages: fetched.history
            .filter((message) => keep(message, network))
            .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || bySortKey(a.sortKey, b.sortKey)),
        },
        chatState.pitchScreen,
      )
      pitch = assessment.hold
      if (assessment.receipt) chatState.pitchScreen = assessment.receipt
      if (assessment.note) result.notes.push(`${label}: ${assessment.note}`)
    }

    // Someone with no name in the contacts, never answered: held for a look,
    // nothing written, nothing kept — so a Save later pulls the whole window.
    const who = rule?.holdUnknown && !chatState.known ? unknownSender(chat, account, options.names) : null
    if (pitch || (who && !replied && !chatState.replied)) {
      const newest = fresh.at(-1)?.message ?? kept[0]
      if (newest) {
        state.held[chat.id] = {
          network,
          who: pitch ? label : who!,
          first: summarize(beeperText(newest.text), 'Message'),
          at: newest.timestamp,
          count: kept.length,
          ...(pitch ? { reason: 'first-time pitch' as const } : {}),
        }
        if (chatState.pitchScreen) state.chats[chat.id] = { ...chatState, title: chat.title, network }
        result.held.push({ chat: pitch ? label : who!, network })
        if (!options.dryRun) await saveState(options.stateFile, state)
      }
      continue
    }
    if (state.held[chat.id]) {
      delete state.held[chat.id]
      if (!options.dryRun) await saveState(options.stateFile, state)
    }

    if (!fresh.length) {
      if (!options.dryRun) {
        state.chats[chat.id] = {
          ...chatState,
          title: chat.title,
          network,
          ...(newest ? { newest } : {}),
        }
        await saveState(options.stateFile, state)
      }
      continue
    }

    // One section per message, grouped by the notebook day it lands on.
    const days = new Map<string, Section[]>()
    let savedAttachments = 0
    for (const { message } of fresh) {
      const when = await localTime(message.timestamp)
      const section: Section = {
        when,
        sender: senderOf(message, chat, account, options.names, options.ownerName),
        own: Boolean(message.isSender),
        text: beeperText(message.text),
        lines: [],
        attachments: [],
        fallback: 'Message',
      }
      for (const attachment of message.attachments ?? []) {
        const kind = attachmentKind(attachment)
        const voice = voiceNote(attachment)
        section.fallback = kind
        let transcript = attachment.transcription?.transcription?.trim() || undefined
        const name = attachment.fileName?.trim() || `${kind.toLowerCase().replace(/\s+/g, '-')}`
        let saved: string | undefined
        const skip =
          attachment.isSticker ||
          attachment.isGif ||
          options.dryRun ||
          savedAttachments >= attachmentLimit ||
          (attachment.fileSize ?? 0) > MAX_ATTACHMENT_BYTES
        if (!skip) {
          let data: Buffer | undefined
          const unsaved = (error: unknown) =>
            result.notes.push(
              `${label}: ${name} could not be saved (${error instanceof Error ? error.message : 'unknown error'}).`,
            )
          try {
            data = await loadAttachment(options, attachment)
          } catch (error) {
            unsaved(error)
          }
          // A voice note Beeper hands over without words: Sky's own provider listens
          if (data && voice && !transcript && options.transcribe) {
            try {
              transcript = (await options.transcribe(data, name)).trim() || undefined
            } catch (error) {
              result.notes.push(
                `${label}: ${name} could not be transcribed (${error instanceof Error ? error.message : 'unknown error'}).`,
              )
            }
          }
          if (data) {
            try {
              // A voice note with words is filed under what it says; anything else under the name it came with.
              saved =
                (voice && transcript
                  ? await saveVoiceNote(options, data, transcript, path.extname(name), when, message.timestamp)
                  : undefined) ?? (await saveAttachment(options, data, name, when.plainDate, network))
              if (saved) savedAttachments += 1
            } catch (error) {
              unsaved(error)
            }
          }
        }
        if (saved) section.attachments.push({ file: saved })
        if (voice) {
          let seconds: number | null = null
          if (saved && options.duration) {
            try {
              seconds = await options.duration(
                path.join(options.attachmentsDir, dayAttachmentsDir(when.plainDate), saved),
              )
            } catch {
              // No way to measure it: the heading says voice note without a length
            }
          }
          section.voice ??= { seconds }
        }
        if (voice && transcript) {
          section.lines.push(`🎤 ${transcript}`)
          // On one line: a transcriber breaks lines between sentences, and a summary takes only the first line
          section.transcript ??= transcript.replace(/\s*\n\s*/g, ' ')
        } else section.lines.push(`📎 ${saved ?? name}`)
      }
      const list = days.get(when.date) ?? []
      list.push(section)
      days.set(when.date, list)
    }

    for (const [date, sections] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
      const day = PlainDate.fromString(date)
      const existing = chatState.files[date]
      const single = chat.type === 'single'
      const person = single ? counterpart(chat, account, options.names) : ''
      // A first name names the file; a number stays whole, since its first "word" would be the country code
      const who = single ? (nameless(person, otherSide(chat, account)) ? person : firstName(person)) : label
      if (existing && (await exists(path.join(notebookDir, existing)))) {
        const file = path.join(notebookDir, existing)
        const doc = MessageDocument.fromMarkdown(await readTextFile(file))
        const additions = sections.filter((section) => !doc.markdown.includes(signature(section)))
        if (!additions.length) continue
        const markdown = `${doc.markdown.replace(/\s+$/, '')}\n\n${additions.map(render).join('\n')}`
        const yaml = !single && doc.to ? { ...doc.yaml, to: groupTitle(doc.to, options.names) } : doc.yaml
        let next = new MessageDocument(yaml, markdown)
        const files = additions.flatMap((section) => section.attachments)
        if (files.length) next = next.setAttachments([...next.attachments, ...files])
        if (!options.dryRun) await writeTextFile(file, next.toMarkdown())
        result.messages += additions.length
        result.files.push(toTimeRef(existing))
        log(`  ${network} · ${label}: ${additions.length} new message(s) on ${date}`)
        continue
      }
      const first = sections[0]
      const self = selfName(account, options.ownerName)
      const from = single ? (first.own ? self : person) : first.sender
      const to = single ? (first.own ? person : self) : label
      const summary = summarize(first.text || first.transcript || '', first.fallback)
      const previousPath = Object.entries(chatState.files)
        .filter(([other]) => other < date)
        .sort(([a], [b]) => b.localeCompare(a))[0]?.[1]
      const doc = new MessageDocument(
        {
          from,
          to,
          when: `${first.when.date} ${first.when.time}`,
          medium: network,
          summary,
          ...(previousPath ? { previous: computePreviousRef(previousPath, day) } : {}),
          chat: chat.id,
          account: chat.accountID,
          ...(single ? {} : { group: true }),
        },
        sections.map(render).join('\n'),
      )
      const files = sections.flatMap((section) => section.attachments)
      const withFiles = files.length ? doc.setAttachments(files) : doc
      const fileName = messageFileName(
        first.when,
        slugify(network) || 'beeper',
        [
          slugify(who, { preserveCase: true, suggestedLength: 40 }),
          slugify(summary, { preserveCase: true, suggestedLength: 30 }),
        ]
          .filter(Boolean)
          .join('_') || 'message',
      )
      const writer = new DayDirFileWriter(day, options.timeDir)
      if (options.dryRun) {
        result.messages += sections.length
        result.files.push(toTimeRef(`time/${writer.dayDir}/${fileName}`))
        log(`  ${network} · ${label}: ${sections.length} message(s) on ${date} (dry run)`)
        continue
      }
      const rel = await writer.write(fileName, withFiles.toMarkdown())
      const filePath = `time/${writer.dayDir}/${rel}`
      chatState.files[date] = filePath
      result.messages += sections.length
      result.files.push(toTimeRef(filePath))
      log(`  ${network} · ${label}: ${sections.length} message(s) on ${date} → ${rel}`)
      let category = options.category ?? (isIMessage(network) ? 'Personal' : 'Professional')
      if (!options.category && isIMessage(network) && options.categorizeIMessage) {
        try {
          category = await options.categorizeIMessage({
            medium: network,
            from,
            to,
            summary,
            body: doc.markdown,
            participants: [
              ...sections.map((section) => section.sender),
              ...(chat.participants?.items ?? [])
                .filter((person) => !person.isSelf)
                .map(
                  (person) =>
                    notebookName(person, options.names) ||
                    lookedUp(person, options.names)?.name ||
                    person.fullName ||
                    person.phoneNumber ||
                    person.email ||
                    person.username ||
                    '',
                ),
            ],
          })
        } catch {
          result.notes.push(`${label}: day categorization is unavailable; the iMessage entry was filed under Personal.`)
        }
      }
      try {
        // The capture may land on a day that has no day file yet
        await ensureDay(day, options.timeDir)
        await withDayWrite(
          { DIR_BASE: notebookDir, DIR_STATE: options.stateDir ?? path.dirname(options.stateFile) },
          date,
          async () => {
            let dayDoc = await readDay(day, options.timeDir)
            const key = `${first.when.time} > ${who} ${network}`
            const existing = dayDoc.getCompleteItem(key)
            const existingList =
              existing?.path === rel
                ? dayDoc.lists.find((list) => list.title.endsWith(' Complete') && list.items.includes(existing.raw))
                    ?.title
                : undefined
            const entry = first.voice && !first.text ? `Voice note: ${summary}` : summary
            dayDoc = dayDoc.setCompleteItem(key, `[${entry}](${rel})`, {
              time: first.when.time,
              category: existingList?.replace(/ Complete$/, '') ?? category,
            })
            await writeDay(dayDoc, options.timeDir)
          },
        )
      } catch (err) {
        result.notes.push(
          `${date}'s day file could not be updated (${(err as Error).message}); the ${network} capture is saved without a day entry.`,
        )
      }
    }

    if (!options.dryRun) {
      const ids = [...chatState.seen, ...fresh.map(({ message }) => message.id)]
      state.chats[chat.id] = {
        ...chatState,
        title: chat.title,
        network,
        ...(chatState.known ? { known: true } : {}),
        ...(newest ? { newest } : {}),
        seen: ids.slice(-SEEN_LIMIT),
        files: chatState.files,
      }
      await saveState(options.stateFile, state)
    }
  }
  if (!options.dryRun) {
    if (result.complete) {
      // Changes during a multi-run scan belong to the following scan, even if they are now hours old.
      state.lastSync = scan.startedAt
      delete state.scan
    } else state.scan = { ...scan, cursor: chats.cursor }
    state.lastRun = {
      at: options.now,
      chats: result.chats,
      messages: result.messages,
      files: result.files.length,
      skipped: result.skipped.slice(0, SKIPPED_LIMIT),
      accountsOff: result.accountsOff,
      complete: result.complete,
      ...(result.notes.length ? { notes: result.notes.slice(0, SKIPPED_LIMIT) } : {}),
    }
    await saveState(options.stateFile, state)
  }
  result.stuck = Object.values(stuck).map(({ chat, since }) => ({ chat, since }))
  return result
}

/** Copy one attachment into the day's attachments folder; the saved name, or nothing when Beeper has no file. */
/** The attachment's bytes: Beeper's own file when it names one, else what Beeper downloads on request. */
async function loadAttachment(options: BeeperSyncOptions, attachment: BeeperAttachment): Promise<Buffer | undefined> {
  let source = attachment.srcURL
  if (!source || !source.startsWith('file:')) {
    const reference = attachment.id ?? source
    if (!reference) return undefined
    const downloaded = await options.client.downloadAsset(reference)
    if (downloaded.error) throw new Error(downloaded.error)
    source = downloaded.srcURL
  }
  if (!source) return undefined
  const data = await readFile(source.startsWith('file:') ? new URL(source) : source)
  return data.byteLength > MAX_ATTACHMENT_BYTES ? undefined : data
}

async function saveAttachment(
  options: BeeperSyncOptions,
  data: Buffer,
  name: string,
  day: PlainDate,
  network: string,
): Promise<string | undefined> {
  const ext = path.extname(name)
  const stem = name.slice(0, ext ? -ext.length : undefined)
  const attachDir = path.join(options.attachmentsDir, dayAttachmentsDir(day))
  await mkdir(attachDir, { recursive: true })
  const desired = `${day}_${slugify(network, { preserveCase: true }) || 'Beeper'}_${slugify(stem, { preserveCase: true, suggestedLength: 60 }) || 'file'}${ext}`
  return writeFileDedup(data, attachDir, desired)
}

/**
 * A voice note with words, filed under what it says: the day and time it was sent, to the second, then a
 * few words. Nothing when no name comes back; the recording is then filed under the name it arrived with.
 * A recording the day already holds keeps the name it has, so saving a message again leaves no second
 * copy under other words.
 */
async function saveVoiceNote(
  options: BeeperSyncOptions,
  data: Buffer,
  transcript: string,
  extension: string,
  when: PlainDateTime,
  timestamp: string,
): Promise<string | undefined> {
  if (!options.voiceNoteName) return undefined
  const attachDir = path.join(options.attachmentsDir, dayAttachmentsDir(when.plainDate))
  const held = await heldCopy(attachDir, data, extension)
  if (held) return held
  let told = ''
  try {
    // Whatever comes back is made safe to be a file name here
    told = slugify((await options.voiceNoteName(transcript)) ?? '', { preserveCase: true, suggestedLength: 90 })
  } catch {
    // No name to file it under
  }
  if (!told) return undefined
  await mkdir(attachDir, { recursive: true })
  const seconds = /T\d{2}:\d{2}:(\d{2})/.exec(timestamp)?.[1] ?? '00'
  return writeFileDedup(data, attachDir, voiceNoteFileName(when.date, `${when.time}:${seconds}`, told, extension))
}

/** The file in a folder that already holds exactly these bytes, by name. */
async function heldCopy(dir: string, data: Buffer, extension: string): Promise<string | undefined> {
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return undefined
  }
  for (const entry of entries.sort()) {
    if (path.extname(entry) !== extension) continue
    const file = path.join(dir, entry)
    try {
      if ((await stat(file)).size === data.byteLength && (await readFile(file)).equals(data)) return entry
    } catch {
      // Gone or unreadable: not a copy to reuse
    }
  }
  return undefined
}
