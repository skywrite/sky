import { readdir } from 'node:fs/promises'
import * as path from 'node:path'
import { parseDmRecord, type DmRecord } from '#commands/all/slack/land/lib/dms.ts'
import { messageLink } from '#commands/all/slack/land/lib/links.ts'
import { parseSlackPermalink, type SlackPermalink } from '#commands/all/slack/lib/parseMessageLink.ts'
import { hash, missing, readOptional } from '#lib/outbox/files.ts'
import { beeperCapture } from '#lib/outbox/sources.ts'
import Follow from '#shared/models/Follow/mod.ts'
import MessageDocument from '#shared/models/Message/document/mod.ts'
import { parseSlackConversation, parseSlackMessageId } from '#shared/models/Message/slack/parse.ts'
import { dayActionDir } from '#shared/nbfs/mod.ts'
import { resolveTimeRef, toTimeRef } from '#shared/nbfs/timeRef.ts'
import { Instant, PlainDate, PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { NeedsResponseTarget } from './types.ts'

export interface ConversationOptions {
  markdownBaseDir: string
  timeDir: string
  /** Optional `state/slack/dms` directory to accurately classify Slack DMs vs group DMs. */
  slackDmsDir?: string
  /** Optional `state/follow/slack/active` directory to include active multi-day Slack threads. */
  slackFollowActiveDir?: string
  today: PlainDate
  timezone: string
  lookbackDays: number
}

export interface ParsedTurn {
  normalizedTime: string
  author: string
  body: string
  timezone: string
  slackMessage?: { channelId: string; ts: string }
}

export interface LoadedCapture {
  relPath: string
  doc: MessageDocument
  medium: 'Slack' | 'Beeper' | 'Email'
  sourceLabel: string
  beeper: { chat: string; account: string; group: boolean } | null
  slackLink?: SlackPermalink
  followName?: string
  previousRelPath?: string
  turns: ParsedTurn[]
  timezone: string
}

export type CaptureTurn = ParsedTurn & { capture: LoadedCapture }

/** A thread or a chat, joined across the days it was saved on. */
export interface Conversation {
  /** The same key in every scan, whether a message is waiting in it or was just answered */
  id: string
  /** Its saved files, oldest first */
  captures: LoadedCapture[]
  /** Every message once, in the order they were sent */
  turns: CaptureTurn[]
  link?: SlackPermalink
  dm?: DmRecord
  slackDm: boolean
  oneToOne: boolean
}

/** Changes when the words of a message do. */
export function messageVersion(turn: ParsedTurn): string {
  return hash(JSON.stringify({ time: turn.normalizedTime, author: turn.author, body: turn.body.slice(0, 400) })).slice(
    0,
    16,
  )
}

const HEADING_TURN = /^## (\d{4}-\d{2}-\d{2} \d{1,2}:\d{2})(?:[^\n]*?)\*\*(.+?)\*\*/gm
const MAX_PREVIOUS_HOPS = 5

function parseNonSlackTurns(
  markdown: string,
  fallbackTime: string | undefined,
  fallbackAuthor: string,
  timezone: string,
): ParsedTurn[] {
  const matches = [...markdown.matchAll(HEADING_TURN)]
  if (matches.length === 0) {
    const trimmed = markdown.trim()
    if (!trimmed || !fallbackTime) return []
    const normalized = PlainDateTime.fromString(fallbackTime).normalize().toString()
    return [{ normalizedTime: normalized, author: fallbackAuthor, body: trimmed, timezone }]
  }
  const turns: ParsedTurn[] = []
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i]
    const nextStart = matches[i + 1]?.index ?? markdown.length
    const bodyStart = (match.index ?? 0) + match[0].length
    const body = markdown.slice(bodyStart, nextStart).trim()
    try {
      const normalized = PlainDateTime.fromString(match[1]).normalize().toString()
      turns.push({ normalizedTime: normalized, author: match[2].trim(), body, timezone })
    } catch {
      // Skip malformed timestamp headings
    }
  }
  return turns
}

function parseDocTurns(doc: MessageDocument, defaultTimezone: string): ParsedTurn[] {
  const timezone = typeof doc.yaml.tz === 'string' && doc.yaml.tz.trim() ? doc.yaml.tz.trim() : defaultTimezone
  if (doc.medium === 'Slack') {
    const parsed = parseSlackConversation(doc.markdown)
    const turns: ParsedTurn[] = []
    for (const msg of parsed.messages) {
      try {
        const normalized = PlainDateTime.fromString(msg.timestamp).normalize().toString()
        turns.push({
          normalizedTime: normalized,
          author: msg.author.trim(),
          body: msg.body.trim(),
          timezone,
          slackMessage: msg.id ? parseSlackMessageId(msg.id) : undefined,
        })
      } catch {
        // Ignore unparseable message headings
      }
    }
    return turns
  }
  const fallbackTime = doc.yaml.when ? doc.when.datetime.normalize().toString() : undefined
  const fallbackAuthor = typeof doc.yaml.from === 'string' ? doc.yaml.from.trim() : ''
  return parseNonSlackTurns(doc.markdown, fallbackTime, fallbackAuthor, timezone)
}

export function toInstant(normalizedLocal: string, timezone: string): Instant | null {
  try {
    const pdt = PlainDateTime.fromString(normalizedLocal).normalize()
    const zdt = new ZonedDateTime({ date: pdt.date, time: pdt.time, timezone })
    return Instant.fromEpochMilliseconds(zdt.epochMilliseconds)
  } catch {
    return null
  }
}

function resolvePreviousRelPath(currentRelPath: string, previous: string): string | undefined {
  const cleaned = previous.trim()
  if (!cleaned) return undefined
  const normalized = cleaned.endsWith('.md') ? cleaned : `${cleaned}.md`
  // Handle Sky's timeRef shorthand (`DD/...`, `MM-DD/...`, `YYYY-MM-DD/...`) first.
  if (/^(?:\d{2}|\d{2}-\d{2}|\d{4}-\d{2}-\d{2})\//.test(normalized)) {
    try {
      const currentRef = toTimeRef(currentRelPath)
      const [date] = currentRef.split('/')
      let full = normalized
      if (/^\d{2}\//.test(full)) full = `${date.slice(0, 8)}${full}`
      else if (/^\d{2}-\d{2}\//.test(full)) full = `${date.slice(0, 5)}${full}`
      return resolveTimeRef(full).split(path.sep).join('/')
    } catch {
      return undefined
    }
  }
  const baseDir = path.dirname(currentRelPath)
  const resolved = path.posix.normalize(path.posix.join(baseDir, normalized))
  if (resolved.startsWith('..')) return undefined
  return resolved
}

export function extractSenderParts(raw: string): { name: string; email?: string; phone?: string } {
  const trimmed = raw.trim()
  const angled = trimmed.match(/^(.*?)<([^<>]+)>$/)
  if (angled) {
    const name = angled[1].replace(/^"|"$/g, '').trim()
    const addr = angled[2].trim()
    return {
      name: name || addr,
      ...(addr.includes('@') ? { email: addr } : {}),
    }
  }
  if (trimmed.includes('@')) return { name: trimmed, email: trimmed }
  const digits = trimmed.replace(/\D/g, '')
  if (digits.length >= 7 && /^[+\d\s().-]+$/.test(trimmed)) {
    return { name: trimmed, phone: trimmed }
  }
  return { name: trimmed }
}

async function loadSlackDmRecords(dir: string | undefined): Promise<Map<string, DmRecord>> {
  const records = new Map<string, DmRecord>()
  if (!dir) return records
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (missing(error)) return records
    throw error
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.yaml')) continue
    const id = entry.name.slice(0, -5)
    const content = await readOptional(path.join(dir, entry.name))
    const parsed = parseDmRecord(content, id)
    if (parsed) records.set(parsed.id, parsed)
  }
  return records
}

async function loadActiveSlackFollows(dir: string | undefined, cutoffYmd: string): Promise<Map<string, Follow>> {
  const follows = new Map<string, Follow>()
  if (!dir) return follows
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (missing(error)) return follows
    throw error
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.yaml')) continue
    const content = await readOptional(path.join(dir, entry.name))
    if (!content) continue
    try {
      const follow = Follow.fromYaml(content)
      if (follow.lastActivity && follow.lastActivity.date < cutoffYmd) continue
      follows.set(entry.name.slice(0, -5), follow)
    } catch {
      // Ignore unreadable follow files
    }
  }
  return follows
}

/** Where a reply to this Slack message goes. */
export function slackTarget(
  turn: CaptureTurn,
  group: readonly LoadedCapture[],
  conversationLink: SlackPermalink | undefined,
  follow: Follow | undefined,
  isDm: boolean,
): NeedsResponseTarget | null {
  const sourceLink = turn.capture.slackLink ?? conversationLink
  if (!turn.slackMessage) return sourceLink ? { medium: 'Slack', link: sourceLink.link } : null

  const { channelId, ts } = turn.slackMessage
  const followLinks = follow ? [follow.ref, ...follow.merged].map((ref) => parseSlackPermalink(ref?.link)) : []
  const channelLinks = [sourceLink, ...followLinks, ...group.map((capture) => capture.slackLink)].filter(
    (link): link is SlackPermalink => link?.channelId === channelId,
  )
  const exact = channelLinks.find((link) => link.messageTs === ts && link.rootTs !== ts)
  if (exact) return { medium: 'Slack', link: exact.link }

  const workspace = channelLinks[0]?.origin ?? sourceLink?.origin
  if (!workspace) return null

  // DMs and merged follows can contain more than one thread. Slack can resolve the parent by message ID.
  const roots = new Set(channelLinks.map(({ rootTs }) => rootTs))
  const root = channelLinks[0]?.rootTs
  const threadTs = !isDm && !channelId.startsWith('D') && roots.size === 1 ? root : undefined
  return { medium: 'Slack', link: messageLink(workspace, channelId, ts, threadTs), permalink: null }
}

/**
 * Saved Slack and Beeper conversations of the last days, joined across day files, `previous:` links,
 * follows and DM records. Email is left out: Gmail answers for itself.
 */
export async function loadConversations(
  options: ConversationOptions,
): Promise<{ conversations: Conversation[]; follows: Map<string, Follow> }> {
  const { lookbackDays } = options
  const cutoffYmd = options.today.addDays(-lookbackDays).ymd

  const dmRecords = await loadSlackDmRecords(options.slackDmsDir)
  const activeFollows = await loadActiveSlackFollows(options.slackFollowActiveDir, cutoffYmd)
  const relPaths = new Set<string>()

  // 1. Walk recent day message directories (lookbackDays + 1 covers timezone boundaries).
  for (let back = 0; back <= lookbackDays + 1; back++) {
    const day = options.today.addDays(-back)
    const actionDir = path.join(options.timeDir, dayActionDir('message', day))
    let entries
    try {
      entries = await readdir(actionDir, { withFileTypes: true })
    } catch (error) {
      if (missing(error)) continue
      throw error
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      const absPath = path.join(actionDir, entry.name)
      relPaths.add(path.relative(options.markdownBaseDir, absPath).split(path.sep).join('/'))
    }
  }

  // 2. Include recent DM docs & active Slack follow docs so multi-day continuations stay linked.
  for (const record of dmRecords.values()) {
    if (record.lastActivity && record.lastActivity.slice(0, 10) < cutoffYmd) continue
    for (const doc of record.docs) {
      if (doc.date >= cutoffYmd) relPaths.add(doc.path.replace(/^\/+/, ''))
    }
  }
  for (const follow of activeFollows.values()) {
    for (const msg of follow.messages) {
      if (typeof msg?.path === 'string' && msg.path) relPaths.add(msg.path.replace(/^\/+/, ''))
    }
  }

  // 3. Load and parse each capture, skipping Email (handled directly by Gmail Inbox scan) and other media.
  // Follow `previous:` links up to MAX_PREVIOUS_HOPS so threads started before the 7-day window retain owner participation.
  const captures = new Map<string, LoadedCapture>()
  const loadCapture = async (relPath: string): Promise<LoadedCapture | null> => {
    const absPath = path.join(options.markdownBaseDir, relPath)
    const content = await readOptional(absPath)
    if (!content) return null
    let doc: MessageDocument
    try {
      doc = MessageDocument.fromMarkdown(content)
      if (doc.yamlError) return null
    } catch {
      return null
    }

    const beeper = beeperCapture(doc)
    const isSlack = doc.medium === 'Slack'
    if (!beeper && !isSlack) return null

    const slackLink = isSlack && typeof doc.yaml.link === 'string' ? parseSlackPermalink(doc.yaml.link) : undefined

    const timezone = typeof doc.yaml.tz === 'string' && doc.yaml.tz.trim() ? doc.yaml.tz.trim() : options.timezone
    const turns = parseDocTurns(doc, timezone)
    if (turns.length === 0) return null

    const previousRelPath = doc.previous ? resolvePreviousRelPath(relPath, doc.previous) : undefined
    return {
      relPath,
      doc,
      medium: beeper ? 'Beeper' : 'Slack',
      sourceLabel: beeper ? doc.medium || 'Beeper' : 'Slack',
      beeper,
      slackLink,
      followName: typeof doc.yaml.follow === 'string' ? doc.yaml.follow.trim() : undefined,
      previousRelPath,
      turns,
      timezone,
    }
  }

  const pendingPaths: Array<{ relPath: string; depth: number }> = [...relPaths].map((relPath) => ({
    relPath,
    depth: 0,
  }))
  const visitedPaths = new Set<string>(relPaths)
  while (pendingPaths.length > 0) {
    const { relPath, depth } = pendingPaths.shift()!
    const cap = await loadCapture(relPath)
    if (!cap) continue
    captures.set(relPath, cap)
    if (cap.previousRelPath && depth < MAX_PREVIOUS_HOPS && !visitedPaths.has(cap.previousRelPath)) {
      visitedPaths.add(cap.previousRelPath)
      pendingPaths.push({ relPath: cap.previousRelPath, depth: depth + 1 })
    }
  }

  // 4. Union-Find across related capture files so cross-day replies join into one conversation.
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    let cur = x
    while (parent.get(cur) !== cur) cur = parent.get(cur)!
    let p = x
    while (p !== cur) {
      const next = parent.get(p)!
      parent.set(p, cur)
      p = next
    }
    return cur
  }
  const union = (a: string, b: string) => {
    if (!parent.has(a) || !parent.has(b)) return
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(rb, ra)
  }

  for (const key of captures.keys()) parent.set(key, key)

  const byIdentity = new Map<string, string>()
  const linkIdentity = (identity: string, relPath: string) => {
    const existing = byIdentity.get(identity)
    if (existing) union(existing, relPath)
    else byIdentity.set(identity, relPath)
  }

  for (const cap of captures.values()) {
    if (cap.beeper) {
      linkIdentity(`Beeper:${cap.beeper.account}:${cap.beeper.chat}`, cap.relPath)
    } else if (cap.slackLink) {
      const isDmChannel = cap.slackLink.channelId.startsWith('D') || dmRecords.has(cap.slackLink.channelId)
      if (isDmChannel) {
        linkIdentity(`Slack:dm:${cap.slackLink.origin}:${cap.slackLink.channelId}`, cap.relPath)
      } else {
        linkIdentity(
          `Slack:thread:${cap.slackLink.origin}:${cap.slackLink.channelId}:${cap.slackLink.rootTs}`,
          cap.relPath,
        )
      }
    }
    if (cap.followName) {
      linkIdentity(`${cap.medium}:follow:${cap.followName}`, cap.relPath)
    }
    if (cap.previousRelPath && captures.has(cap.previousRelPath)) {
      union(cap.relPath, cap.previousRelPath)
    }
  }

  // Also link files named together inside the same Slack DM record.
  for (const record of dmRecords.values()) {
    const members = record.docs.map((d) => d.path.replace(/^\/+/, '')).filter((p) => captures.has(p))
    for (let i = 1; i < members.length; i++) union(members[0], members[i])
  }

  // 5. Group captures by root and evaluate each conversation.
  const groups = new Map<string, LoadedCapture[]>()
  for (const cap of captures.values()) {
    const root = find(cap.relPath)
    const list = groups.get(root) ?? []
    list.push(cap)
    groups.set(root, list)
  }

  const conversations: Conversation[] = []
  for (const group of groups.values()) {
    group.sort((a, b) => a.relPath.localeCompare(b.relPath))
    const latestDoc = group.at(-1)!

    // Deduplicate identical turns across overlapping day captures and sort chronologically.
    const seenTurn = new Set<string>()
    const allTurns: CaptureTurn[] = []
    for (const cap of group) {
      for (const turn of cap.turns) {
        const key = `${turn.normalizedTime}|${turn.author}|${turn.body.slice(0, 120)}`
        if (seenTurn.has(key)) continue
        seenTurn.add(key)
        allTurns.push({ ...turn, capture: cap })
      }
    }
    allTurns.sort((a, b) => a.normalizedTime.localeCompare(b.normalizedTime))
    if (allTurns.length === 0) continue

    // One key names the conversation whether a message is waiting in it or was just answered.
    const linkInfo = latestDoc.beeper ? undefined : [...group].reverse().find((c) => c.slackLink)?.slackLink
    const dmRecord = linkInfo ? dmRecords.get(linkInfo.channelId) : undefined
    const slackDm = Boolean(linkInfo && (dmRecord || linkInfo.channelId.startsWith('D')))
    const id = latestDoc.beeper
      ? `Beeper:${latestDoc.beeper.account}:${latestDoc.beeper.chat}`
      : slackDm
        ? `Slack:dm:${linkInfo!.origin}:${linkInfo!.channelId}`
        : linkInfo
          ? `Slack:thread:${linkInfo.origin}:${linkInfo.channelId}:${linkInfo.rootTs}`
          : `Slack:saved:${group[0].relPath}`
    const oneToOne = latestDoc.beeper ? !latestDoc.beeper.group : slackDm && (dmRecord?.kind ?? 'dm') === 'dm'

    conversations.push({ id, captures: group, turns: allTurns, link: linkInfo, dm: dmRecord, slackDm, oneToOne })
  }
  return { conversations, follows: activeFollows }
}
