import type { DmRecord } from '#commands/all/slack/land/lib/dms.ts'
import type MessageDocument from '#shared/models/Message/document/mod.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'
import {
  type CaptureTurn,
  type ConversationOptions,
  extractSenderParts,
  loadConversations,
  messageVersion,
  slackTarget,
  toInstant,
} from './conversations.ts'
import { requestWindow, unansweredMessages } from './exchange.ts'
import { NEEDS_RESPONSE_EXPIRY_DAYS } from './score.ts'
import { isAutomatedSender, isOwnerAuthor } from './sender.ts'
import type { AnsweredExchange, NeedsResponseCandidate, NeedsResponseKind, NeedsResponseTarget } from './types.ts'

export interface CaptureScanOptions extends Omit<ConversationOptions, 'lookbackDays'> {
  now: Instant
  ownerNames: readonly string[]
  ownerAddresses?: readonly string[]
  lookbackDays?: number
  pending?: ReadonlyMap<string, ReadonlySet<string>>
}

const MAX_CONTEXT_CHARS = 2_000
const MAX_SUMMARY_CHARS = 120

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** True when a Slack message explicitly `@mentions` one of the owner's names (not a substring or email). */
export function mentionsOwner(text: string, ownerNames: readonly string[]): boolean {
  if (!text.includes('@')) return false
  for (const raw of ownerNames) {
    const name = raw.trim()
    if (!name) continue
    const pattern = new RegExp(`(?:^|[^\\p{L}\\p{N}_])@${escapeRegExp(name)}(?=$|[^\\p{L}\\p{N}_-])`, 'iu')
    if (pattern.test(text)) return true
  }
  return false
}

function summarizeBody(body: string, fallback = ''): string {
  const text = body
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^>+\s*/gm, '')
    .replace(/`{1,3}([^`]+)`{1,3}/g, '$1')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const chosen = text || fallback.trim()
  if (chosen.length <= MAX_SUMMARY_CHARS) return chosen
  return `${chosen.slice(0, MAX_SUMMARY_CHARS - 1).trimEnd()}…`
}

function formatSlackDisplayLabel(
  doc: MessageDocument,
  dmRecord: DmRecord | undefined,
  kind: NeedsResponseKind,
): string | undefined {
  if (kind === 'dm') return undefined
  if (kind === 'group') return dmRecord?.label || (typeof doc.yaml.to === 'string' ? doc.yaml.to : undefined)
  if (typeof doc.yaml.channel === 'string' && doc.yaml.channel.trim()) {
    const ch = doc.yaml.channel.trim()
    return ch.startsWith('#') ? ch : `#${ch}`
  }
  if (typeof doc.yaml.what === 'string' && doc.yaml.what.trim()) {
    const match = doc.yaml.what.match(/#[\w-]+/)
    if (match) return match[0]
  }
  return undefined
}

export interface CaptureScanResult {
  /** Conversations still waiting on the owner. */
  candidates: NeedsResponseCandidate[]
  /** Stretches the owner has answered inside the window, with the reply's own time. */
  exchanges: AnsweredExchange[]
}

/**
 * Scan recent captured Slack and Beeper conversations in `actions/messages/`
 * across the rolling window, joining multi-day threads so replies on a later day
 * automatically clear earlier unanswered messages.
 */
export async function scanCapturedConversations(options: CaptureScanOptions): Promise<CaptureScanResult> {
  const lookbackDays = options.lookbackDays ?? NEEDS_RESPONSE_EXPIRY_DAYS
  const cutoffMs = options.now.epochMilliseconds - lookbackDays * 24 * 3_600_000
  const ownerAddresses = options.ownerAddresses ?? []
  const { conversations, follows } = await loadConversations({ ...options, lookbackDays })

  const candidates: NeedsResponseCandidate[] = []
  const exchanges: AnsweredExchange[] = []
  const isOwner = (turn: CaptureTurn) => isOwnerAuthor(turn.author, options.ownerNames, ownerAddresses)

  for (const {
    id: conversationId,
    captures: group,
    turns: allTurns,
    link: linkInfo,
    dm,
    slackDm,
    oneToOne,
  } of conversations) {
    const latestDoc = group.at(-1)!

    // Every stretch the owner answered. The reply's time comes from the conversation, not from this scan.
    let inbound: CaptureTurn[] = []
    for (const turn of allTurns) {
      if (!isOwner(turn)) {
        inbound.push(turn)
        continue
      }
      const answered = inbound
      inbound = []
      const last = answered.at(-1)
      if (!last) continue
      const lastInbound = toInstant(last.normalizedTime, last.timezone)
      const replied = toInstant(turn.normalizedTime, turn.timezone)
      if (!lastInbound || !replied || replied.epochMilliseconds < cutoffMs) continue
      const author = extractSenderParts(last.author)
      if (isAutomatedSender({ name: author.name, email: author.email })) continue
      exchanges.push({
        id: conversationId,
        lastInboundAt: lastInbound.toString(),
        repliedAt: replied.toString(),
        direct: oneToOne || answered.some((entry) => mentionsOwner(entry.body, options.ownerNames)),
      })
    }

    const { start: firstInbound, replies } = requestWindow(
      allTurns,
      options.pending && (options.pending.get(conversationId) ?? new Set()),
      isOwner,
      messageVersion,
      (turn) => {
        const sent = toInstant(turn.normalizedTime, turn.timezone)
        return sent ? { repliedAt: sent.toString(), body: turn.body } : null
      },
    )
    if (replies) inbound = allTurns.slice(firstInbound).filter((turn) => !isOwner(turn))
    const lastTurn = inbound.at(-1)
    if (!lastTurn) continue

    const receivedInstant = toInstant(lastTurn.normalizedTime, lastTurn.timezone)
    if (!receivedInstant) continue
    if (receivedInstant.epochMilliseconds < cutoffMs) continue
    if (receivedInstant.epochMilliseconds > options.now.epochMilliseconds + 3_600_000) continue

    const sender = extractSenderParts(lastTurn.author)
    if (isAutomatedSender({ name: sender.name, email: sender.email })) continue

    const ownerParticipated = firstInbound > 0
    const unansweredTurns = inbound.filter((turn) => {
      const at = toInstant(turn.normalizedTime, turn.timezone)
      return at && at.epochMilliseconds >= cutoffMs
    })
    const ownerMentioned = unansweredTurns.some((turn) => mentionsOwner(turn.body, options.ownerNames))
    const hasPriorHistory = group.some((cap) => Boolean(cap.previousRelPath))
    const resolvedBeeperName = Boolean(latestDoc.beeper && sender.name && !sender.phone && !sender.email)

    // Determine the kind and the native app destination.
    let kind: NeedsResponseKind
    let beeperTarget: NeedsResponseTarget | null = null
    let contextLabel: string | undefined

    if (latestDoc.beeper) {
      kind = latestDoc.beeper.group ? 'group' : 'dm'
      beeperTarget = {
        medium: 'Beeper',
        account: latestDoc.beeper.account,
        chat: latestDoc.beeper.chat,
        network: latestDoc.sourceLabel,
      }
      if (kind === 'group' && typeof latestDoc.doc.yaml.to === 'string') {
        contextLabel = latestDoc.doc.yaml.to
      }
    } else {
      if (slackDm) {
        kind = dm?.kind ?? 'dm'
      } else {
        // Non-DM Slack channel threads (e.g. manually followed FYI threads) only involve
        // the owner when they participated in the thread or were explicitly @mentioned.
        if (!ownerParticipated && !ownerMentioned) continue
        kind = ownerMentioned ? 'mention' : 'thread'
      }

      contextLabel = formatSlackDisplayLabel(latestDoc.doc, dm, kind)
    }

    const transcript = allTurns
      .slice(Math.max(0, firstInbound - 2), firstInbound)
      .map((turn) => `[${turn.normalizedTime}] ${turn.author}: ${turn.body}`)
      .join('\n\n')
      .slice(-MAX_CONTEXT_CHARS)
    const unanswered = unansweredMessages(unansweredTurns, (turn) => {
      const author = extractSenderParts(turn.author)
      const follow = follows.get(turn.capture.followName ?? latestDoc.followName ?? '')
      const fallback = turn.capture.doc.yaml.what
      return {
        version: messageVersion(turn),
        receivedAt: toInstant(turn.normalizedTime, turn.timezone)!.toString(),
        senderName: author.name,
        senderEmail: author.email,
        senderPhone: author.phone,
        receivedLocal: turn.normalizedTime,
        body: turn.body,
        summary: summarizeBody(turn.body, typeof fallback === 'string' ? fallback : ''),
        target: beeperTarget ?? slackTarget(turn, group, linkInfo, follow, slackDm),
        savedPath: turn.capture.relPath,
      }
    })
    const latest = unanswered.at(-1)!

    candidates.push({
      id: conversationId,
      version: latest.version,
      source: latestDoc.sourceLabel,
      medium: latestDoc.medium,
      kind,
      senderName: sender.name,
      ...(sender.email ? { senderEmail: sender.email } : {}),
      ...(sender.phone ? { senderPhone: sender.phone } : {}),
      ...(contextLabel ? { contextLabel } : {}),
      summary: latest.summary,
      receivedAt: receivedInstant.toString(),
      receivedLocal: lastTurn.normalizedTime,
      ownerParticipated,
      ...(hasPriorHistory ? { hasPriorHistory: true } : {}),
      ...(resolvedBeeperName ? { resolvedBeeperName: true } : {}),
      transcript,
      unanswered,
      replies,
      target: latest.target,
      savedPath: latest.savedPath,
    })
  }

  return { candidates, exchanges }
}
