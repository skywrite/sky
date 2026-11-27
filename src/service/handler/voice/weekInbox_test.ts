import { assert, test } from '#test'
import { PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { type InboxThread, weekInboxNote } from './weekInbox.ts'

const at = (date: string, time: string) =>
  new ZonedDateTime(new PlainDateTime({ date, time }), 'America/Chicago').epochMilliseconds

test("this week's inbox becomes one note of senders and subjects, and a slow read is not waited on", async () => {
  const threads: InboxThread[] = [
    { account: 'jane@example.com', subject: 'Atlas contract draft', from: 'Joe Smith', at: at('2026-03-11', '23:30') },
    { account: 'jane@example.com', subject: 'Widget-V2 numbers', from: 'Jane Roe', at: 0 },
  ]
  const slow = () => new Promise<InboxThread[]>((resolve) => setTimeout(() => resolve(threads), 200))
  assert({
    given:
      'two threads (one late at night, one without a date), none with an account not read, and a read slower than its deadline',
    should:
      "list each with its day in the notebook's zone, say when there are none and what was not read, and give up on the slow read",
    actual: [
      await weekInboxNote(async () => ({ threads, skipped: [] }), { timezone: 'America/Chicago' }),
      await weekInboxNote(async () => ({ threads: [], skipped: ['joe@example.com'] }), { timezone: 'America/Chicago' }),
      await weekInboxNote(async () => ({ threads: await slow(), skipped: [] }), {
        timezone: 'America/Chicago',
        deadlineMs: 20,
      }),
      await weekInboxNote(() => Promise.reject(new Error('No Google accounts')), { timezone: 'America/Chicago' }),
    ],
    expected: [
      'The newest inbox threads of the last 7 days (up to 20), newest first: who wrote in and the subject only. Read a thread with google_email_read before saying what it says.\n- 2026-03-11 · Joe Smith · Atlas contract draft\n- date unknown · Jane Roe · Widget-V2 numbers',
      'No inbox threads in the last 7 days. Not read: joe@example.com.',
      undefined,
      undefined,
    ],
  })
})
