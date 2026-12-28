import type { NeedsResponseRequests } from '#lib/needsResponse/mod.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { Ask, Reading } from './readings.ts'
import { dueFields, type LinkOf, pressing, sentence } from './rows.ts'
import type { Need } from './types.ts'

type Request = NeedsResponseRequests['requests'][number]

export const messageId = (id: string): string => `message:${id}`

/** An app can post without a sender's name. A dash in its place names nobody. */
const nameOf = (request: Request): string | null => (/\p{L}/u.test(request.item.sender) ? request.item.sender : null)

/** A long thread is judged by its end, and a long mail by its start. */
const tail = (text: string, limit: number) => (text.length > limit ? `…${text.slice(-limit)}` : text)
const head = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}…` : text)

export function askOfMessage(request: Request): Ask {
  const { item, context } = request
  return {
    id: messageId(item.id),
    version: item.version,
    conversation: request.conversation,
    from: nameOf(request),
    where: [item.source, item.contextLabel, item.kind === 'dm' ? 'private message' : null].filter(Boolean).join(', '),
    at: item.requestLocal ?? item.receivedLocal,
    evidence: context
      ? {
          earlier: tail(context.prior, 1500),
          messages: context.messages.slice(-12).map((message) => ({ ...message, body: head(message.body, 2500) })),
        }
      : item.summary,
  }
}

/** The day's list already marks a message as time-sensitive. After a day it has waited anyway. */
const timeSensitive = ({ urgency, receivedLocal }: Request['item'], now: ZonedDateTime): boolean =>
  urgency === 'high' && receivedLocal.slice(0, 10) >= now.plainDateTime.plainDate.addDays(-1).ymd

/**
 * One ask can arrive more than once: a reminder, a second person in the same thread, the same thing sent
 * again elsewhere. The model gives those one sentence, and they are one row. Two people asking alike in
 * different places stay two.
 */
export function askedOnce(requests: Request[], readings: ReadonlyMap<string, Reading>): Request[][] {
  const says = ({ item }: Request) => {
    const reading = readings.get(messageId(item.id))
    return reading && reading.kind !== 'none' ? reading.line : null
  }
  const groups: Request[][] = []
  for (const request of requests) {
    const line = says(request)
    const { source, sender } = request.item
    const group =
      line &&
      groups.find(
        (others) =>
          says(others[0]!) === line &&
          others.some(
            ({ conversation, item }) =>
              conversation === request.conversation || (item.source === source && item.sender === sender),
          ),
      )
    if (group) group.push(request)
    else groups.push([request])
  }
  return groups
}

/** The row for one ask. Its newest message is the one to answer. Its first says who asked, and gives it its address. */
export function messageRow(
  requests: Request[],
  readings: ReadonlyMap<string, Reading>,
  { now, linkOf }: { now: ZonedDateTime; linkOf: LinkOf },
): Need {
  const newestFirst = requests.toSorted((a, b) => b.item.receivedAt.localeCompare(a.item.receivedAt))
  const [{ item }, ...repeats] = newestFirst as [Request, ...Request[]]
  const first = newestFirst.at(-1)!
  const reading = readings.get(messageId(item.id))
  const from = nameOf(first) ?? 'Someone'
  const base = {
    id: messageId(first.item.id),
    version: item.version,
    via: item.source,
    type: 'message' as const,
    message: item,
    time: { label: 'Received', at: item.requestLocal ?? item.receivedLocal },
    ...(repeats.length ? { repeats: repeats.map(({ item: { id, version } }) => ({ id, version })) } : {}),
  }
  if (!reading || reading.kind === 'none') {
    // Without a reading the message speaks for itself, cut to a line.
    const text = head(item.summary.replace(/\s+/g, ' '), 110) || 'sent you a message'
    const line = sentence(reading?.line ?? '{from}: {text}', { fill: { from, text }, linkOf })
    return { ...base, kind: 'response', line, urgent: !reading && timeSensitive(item, now) }
  }
  const { kind, answers } = reading
  // The model names the one who asked when several people sent it.
  const senders = requests.flatMap((each) => nameOf(each) ?? [])
  const [due] = requests.flatMap((each) => readings.get(messageId(each.item.id))?.due ?? []).sort()
  return {
    ...base,
    kind,
    line: sentence(reading.line, { fill: { from }, also: [...reading.people, ...senders], linkOf }),
    ...dueFields(due, now),
    urgent: pressing(due, now) || requests.some((each) => timeSensitive(each.item, now)),
    ...(answers.length ? { answers } : {}),
  }
}
