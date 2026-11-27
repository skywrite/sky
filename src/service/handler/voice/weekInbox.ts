/**
 * The last week's inbox for the voice backend: the newest threads' senders and subjects, so "did anyone email me
 * about X" can often be answered without a search. It is read once a call has started and handed to Sol as a
 * note: call setup never waits for Gmail, and a slow read is given up rather than waited on.
 */
import { gmailClientsToList } from '#commands/all/google/email/lib/resolveGmailClient.ts'
import { clip } from '#commands/lib/voice/page.ts'
import { getThread, listThreads } from '#lib/google/mod.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'

export interface InboxThread {
  account: string
  subject: string
  /** Who wrote in: the newest message not sent from the account itself */
  from: string
  /** The newest message's time, in epoch milliseconds; 0 when unknown */
  at: number
}

/** How many inbox threads a call starts with */
export const WEEK_INBOX_LIMIT = 20

export interface InboxRead {
  threads: InboxThread[]
  /** Accounts that could not be read */
  skipped: string[]
}

/** The last week's inbox threads across the owner's accounts, newest first. Each thread is its own request, a few at a time. */
export async function gmailWeekThreads(secrets: SecretsProvider, limit = WEEK_INBOX_LIMIT): Promise<InboxRead> {
  const listing = await gmailClientsToList({ secrets })
  const threads: InboxThread[] = []
  const skipped = listing.skipped.map((entry) => entry.account)
  await Promise.all(
    listing.clients.map(async (client) => {
      const refs = await listThreads(client, { q: 'in:inbox newer_than:7d', limit })
      for (let i = 0; i < refs.length; i += 4) {
        const batch = await Promise.all(
          refs.slice(i, i + 4).map((ref) => getThread(client, ref.id, { format: 'metadata' }).catch(() => [])),
        )
        for (const messages of batch) {
          const newest = messages.at(-1)
          if (!newest) continue
          // After the owner replies, the newest message is theirs: name who wrote in instead.
          const own = client.email.toLowerCase()
          const wrote = messages.findLast((message) => message.from?.address?.toLowerCase() !== own) ?? messages[0]
          threads.push({
            account: client.email,
            subject: messages[0]?.subject || '(no subject)',
            from: wrote?.from?.name || wrote?.from?.address || '(unknown)',
            at: Number(newest.date) || 0,
          })
        }
      }
    }),
  )
  return { threads: threads.sort((a, b) => b.at - a.at).slice(0, limit), skipped }
}

/** The day a thread's newest message came in, in the notebook's zone. */
function dayOf(at: number, timezone: string): string {
  if (!at) return 'date unknown'
  try {
    return Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(timezone).toPlainDate().toString()
  } catch {
    return 'date unknown'
  }
}

/**
 * The inbox as a note for the voice backend, or undefined when it could not be read within `deadlineMs`
 * (the read itself cannot be cancelled; its late answer is simply not used).
 */
export async function weekInboxNote(
  read: () => Promise<InboxRead>,
  options: { timezone: string; deadlineMs?: number },
): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const found = await Promise.race([
    read().catch(() => undefined),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), options.deadlineMs ?? 8000)
    }),
  ])
  clearTimeout(timer)
  if (!found) return undefined
  const unread = found.skipped.length ? ` Not read: ${found.skipped.join(', ')}.` : ''
  if (!found.threads.length) return `No inbox threads in the last 7 days.${unread}`
  const accounts = new Set(found.threads.map((thread) => thread.account)).size
  const lines = found.threads.map(
    (thread) =>
      `- ${dayOf(thread.at, options.timezone)} · ${clip(thread.from, 60)} · ${clip(thread.subject, 120)}${accounts > 1 ? ` (${thread.account})` : ''}`,
  )
  return `The newest inbox threads of the last 7 days (up to ${WEEK_INBOX_LIMIT}), newest first: who wrote in and the subject only. Read a thread with google_email_read before saying what it says.${unread}\n${lines.join('\n')}`
}
