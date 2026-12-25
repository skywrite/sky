import { readdir } from 'node:fs/promises'
import * as path from 'node:path'
import type { GmailMessage } from '#lib/google/mod.ts'
import { mentionsOwner } from '#lib/needsResponse/captures.ts'
import { loadConversations, messageVersion, slackTarget, toInstant } from '#lib/needsResponse/conversations.ts'
import { cleanBody, type GmailInboxClient } from '#lib/needsResponse/gmailInbox.ts'
import { isAutomatedSender, isOwnerAuthor } from '#lib/needsResponse/sender.ts'
import { hash, missing, readOptional } from '#lib/outbox/files.ts'
import MeetingDocument from '#shared/models/Meeting/document/mod.ts'
import { dayActionDir } from '#shared/nbfs/mod.ts'
import { Instant, type PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { Place, Unread } from './types.ts'

/** One message, mail or set of meeting notes. */
export interface Line {
  /** Changes when its words do, so an edited message is read again */
  key: string
  /** `YYYY-MM-DD HH:MM` on the notebook's clock */
  at: string
  who: string
  /** The owner wrote it */
  mine: boolean
  words: string
  /** The saved file that holds it, relative to the notebook */
  file?: string
  /** Slack's own address of the message */
  link?: string
}

interface MailPerson {
  name?: string
  address: string
}

/** A conversation the owner is part of, a mail thread they wrote in, or one meeting's notes. */
export interface Talk {
  /** The same key in every check. Needs Response knows a conversation by the same one. */
  id: string
  /** Slack, iMessage, Gmail, Meeting */
  source: string
  /** Where or what about: a channel, a subject, the people in a meeting */
  about: string
  /** The other person, when there is only one */
  person?: string
  /** Where a message to this conversation goes. For Slack that depends on the message it answers. */
  place?: Place
  /** Everyone else in a mail thread. Which of them a note goes to depends on who owes something. */
  mail?: { account: string; thread: string; others: MailPerson[] }
  lines: Line[]
}

/** What is still open, so that an answer is found wherever it comes, and however late. */
export interface Owed {
  /** The conversations it was asked in */
  talks: ReadonlySet<string>
  /** Who owes it, by name and by address */
  people: readonly string[]
}

export interface EvidenceOptions {
  notebook: string
  timeDir: string
  slackDmsDir?: string
  slackFollowsDir?: string
  today: PlainDate
  timezone: string
  /** How far back to look */
  days: number
  ownerNames: readonly string[]
  ownerAddresses: readonly string[]
  gmail?: GmailInboxClient
  /** Mail threads already read, by the mark Gmail changes with every new message */
  mail?: Readonly<Record<string, string>>
  owed?: Owed
}

export interface Evidence {
  talks: Talk[]
  /** The threads read now, for the next check */
  mail: Record<string, string>
  failed: Unread[]
}

const MAX_WORDS = 4_000
/** As many as Gmail lists at once */
const MAIL_THREADS = 500
/** How many people one search asks for, so a long list never makes it too long for Gmail */
const SEARCH_TERMS = 40
/** The parts of meeting notes that say who does what. Notes without such parts are read from the top. */
const TELLING = /action|next step|loose end|question|follow|to-?do|decision/i
const MAX_NOTES = 12_000

const cut = (words: string, max = MAX_WORDS) => (words.length > max ? `${words.slice(0, max)}…` : words)
const keyOf = (...parts: string[]) => hash(parts.join('\n')).slice(0, 16)
const localTime = (instant: Instant, timezone: string) =>
  instant.toZonedDateTimeISO(timezone).toPlainDateTime().toString().slice(0, 16).replace('T', ' ')

/** Slack and Beeper conversations the owner takes part in. What strangers write in a busy channel is not read. */
async function savedTalks(options: EvidenceOptions): Promise<Talk[]> {
  const { conversations, follows } = await loadConversations({
    markdownBaseDir: options.notebook,
    timeDir: options.timeDir,
    slackDmsDir: options.slackDmsDir,
    slackFollowActiveDir: options.slackFollowsDir,
    today: options.today,
    timezone: options.timezone,
    lookbackDays: options.days,
  })
  return conversations.flatMap(({ id, captures, turns, oneToOne, dm, link, slackDm }): Talk[] => {
    const { doc, sourceLabel, beeper } = captures.at(-1)!
    const follow = captures.map(({ followName }) => followName && follows.get(followName)).find(Boolean) || undefined
    const lines = turns.flatMap((turn): Line[] => {
      const at = toInstant(turn.normalizedTime, turn.timezone)
      const mine = isOwnerAuthor(turn.author, options.ownerNames, options.ownerAddresses)
      if (!at || !turn.body.trim() || (!mine && isAutomatedSender({ name: turn.author }))) return []
      const target = beeper ? null : slackTarget(turn, captures, link, follow, slackDm)
      return [
        {
          key: keyOf(messageVersion(turn)),
          at: localTime(at, options.timezone),
          who: turn.author,
          mine,
          words: cut(turn.body.trim()),
          file: turn.capture.relPath,
          ...(target?.medium === 'Slack' ? { link: target.link } : {}),
        },
      ]
    })
    const others = lines.some(({ mine }) => !mine)
    const part =
      oneToOne ||
      options.owed?.talks.has(id) ||
      lines.some(({ mine, words }) => mine || mentionsOwner(words, options.ownerNames))
    if (!part || (oneToOne && !others && !lines.length)) return []
    const channel = typeof doc.yaml.channel === 'string' ? doc.yaml.channel : ''
    const person = oneToOne ? lines.findLast(({ mine }) => !mine)?.who : undefined
    const place: Place | undefined = beeper
      ? {
          via: sourceLabel,
          oneToOne,
          target: { medium: 'Beeper', account: beeper.account, chat: beeper.chat, network: sourceLabel },
        }
      : link && { via: sourceLabel, oneToOne, target: { medium: 'Slack', link: link.link } }
    return [
      {
        id,
        source: sourceLabel,
        about: oneToOne ? 'direct message' : channel || dm?.label || 'group chat',
        ...(person ? { person } : {}),
        ...(place ? { place } : {}),
        lines,
      },
    ]
  })
}

/** What a meeting's notes say was decided, left open or taken on. */
function notesOf(doc: MeetingDocument): string {
  const parts = doc.markdown.split(/^(?=## )/m)
  const telling = parts.filter((part) => TELLING.test(/^## (.+)/.exec(part)?.[1] ?? ''))
  const text = (telling.length ? [doc.summary ?? '', ...telling] : parts).join('\n').trim()
  return cut(text, MAX_NOTES)
}

async function meetingTalks({ notebook, timeDir, today, days }: EvidenceOptions): Promise<Talk[]> {
  const talks: Talk[] = []
  for (let back = days; back >= 0; back--) {
    const day = today.addDays(-back)
    const dir = path.join(timeDir, dayActionDir('meeting', day))
    const names = await readdir(dir).catch((error: unknown) => {
      if (missing(error)) return []
      throw error
    })
    for (const name of names.filter((each) => each.endsWith('.md')).sort()) {
      const text = await readOptional(path.join(dir, name))
      if (text === undefined) continue
      const doc = MeetingDocument.fromMarkdown(text)
      const words = notesOf(doc)
      if (!words) continue
      const file = path.relative(notebook, path.join(dir, name)).split(path.sep).join('/')
      const time = /^(\d{2})-(\d{2})/.exec(name)
      const line = {
        at: `${day.ymd} ${time ? `${time[1]}:${time[2]}` : '12:00'}`,
        who: doc.who,
        mine: false,
        words,
        file,
      }
      talks.push({ id: `Meeting:${file}`, source: 'Meeting', about: doc.who, lines: [{ key: keyOf(words), ...line }] })
    }
  }
  return talks
}

/** Everyone in a thread but the owner, each once, under the fullest name it gives them. */
function othersIn(messages: GmailMessage[], own: readonly string[]): MailPerson[] {
  const mine = new Set(own.map((address) => address.toLowerCase()))
  const others = new Map<string, MailPerson>()
  for (const { from, to = [], cc = [] } of messages)
    for (const { name, address = '' } of [...(from ? [from] : []), ...to, ...cc]) {
      const key = address.toLowerCase()
      if (key && !mine.has(key) && !others.get(key)?.name) others.set(key, { name, address })
    }
  return [...others.values()]
}

/** A mail thread as a conversation. Null when nobody but a machine wrote in it. */
function mailTalk(account: string, thread: string, messages: GmailMessage[], options: EvidenceOptions): Talk | null {
  const own = [...options.ownerAddresses, account]
  const lines = messages.flatMap((message): Line[] => {
    const { id, from, labelIds, date } = message
    const words = cleanBody(message)
    const mine = labelIds.includes('SENT') || isOwnerAuthor(from?.address, options.ownerNames, own)
    if (!date || labelIds.includes('DRAFT') || !words) return []
    if (!mine && isAutomatedSender({ name: from?.name, email: from?.address })) return []
    const at = localTime(Instant.fromEpochMilliseconds(date.getTime()), options.timezone)
    return [{ key: keyOf(id), at, who: from?.name || from?.address || '', mine, words: cut(words) }]
  })
  if (!lines.length) return null
  const subject = messages.find((message) => message.subject)?.subject ?? 'no subject'
  const others = othersIn(messages, own)
  const people = others.slice(0, 8).map(({ name, address }) => name || address)
  return {
    id: `Email:${account}:${thread}`,
    source: 'Gmail',
    about: `“${subject}”, with ${people.join(', ')}`,
    mail: { account, thread, others },
    lines,
  }
}

/**
 * The threads the owner wrote in, and those with something from a person who owes them: what was asked for in
 * a chat often arrives as a mail of its own. Read straight from Gmail, as Needs Response does.
 */
async function mailTalks(options: EvidenceOptions): Promise<Evidence> {
  const result: Evidence = { talks: [], mail: {}, failed: [] }
  const { gmail, days, owed, mail } = options
  if (!gmail) return result
  const connect = '/settings/connections/google'
  let accounts: string[]
  try {
    accounts = await gmail.listAccounts()
  } catch {
    result.failed.push({ source: 'Gmail', says: 'Sky couldn’t read Gmail.', href: connect })
    return result
  }
  const terms = ['in:sent', ...(owed?.people ?? []).map((who) => `from:"${who.replaceAll('"', '')}"`)]
  await Promise.all(
    accounts.map(async (account) => {
      try {
        const threads = new Map<string, string | undefined>()
        for (let at = 0; at < terms.length; at += SEARCH_TERMS) {
          const q = `newer_than:${days}d {${terms.slice(at, at + SEARCH_TERMS).join(' ')}}`
          for (const { id, historyId } of await gmail.listThreads(account, { q, limit: MAIL_THREADS }))
            threads.set(id, historyId)
        }
        for (const [thread, mark] of threads) {
          const id = `Email:${account}:${thread}`
          if (!mark || mail?.[id] !== mark) {
            const talk = mailTalk(account, thread, await gmail.getThread(account, thread, 'full'), options)
            if (talk) result.talks.push(talk)
          }
          // Only now is it read. One that Gmail could not open is tried again next time.
          if (mark) result.mail[id] = mark
        }
      } catch {
        result.failed.push({ source: 'Gmail', says: `Sky couldn’t read Gmail for ${account}.`, href: connect })
      }
    }),
  )
  return result
}

/** Everything of the last days that can say what others owe the owner. One source out of reach leaves the rest. */
export async function gatherEvidence(options: EvidenceOptions): Promise<Evidence> {
  const failed: Unread[] = []
  const from = async (says: string, source: string, read: () => Promise<Talk[]>) => {
    try {
      return await read()
    } catch (error) {
      console.warn(`Waiting On could not read ${source}:`, error)
      failed.push({ source, says })
      return []
    }
  }
  const [saved, meetings, mail] = await Promise.all([
    from('Sky couldn’t read your saved conversations.', 'Messages', () => savedTalks(options)),
    from('Sky couldn’t read your meeting notes.', 'Meetings', () => meetingTalks(options)),
    mailTalks(options),
  ])
  return { talks: [...saved, ...meetings, ...mail.talks], mail: mail.mail, failed: [...failed, ...mail.failed] }
}
