import { assert, test } from '#test'
import type { GoogleClient } from './client.ts'
import { gmailReply } from './reply.ts'

interface Mail {
  from: string
  to: string
  cc?: string
  sent?: boolean
}

/** A mail account with one thread, answering the way Gmail's API does. */
function mailbox(mails: Mail[]): GoogleClient {
  const messages = mails.map(({ from, to, cc, sent }, at) => ({
    id: `m${at + 1}`,
    threadId: 't1',
    labelIds: [sent ? 'SENT' : 'INBOX'],
    payload: {
      headers: Object.entries({
        From: from,
        To: to,
        ...(cc ? { Cc: cc } : {}),
        Subject: 'Harbor Hall',
        'Message-ID': `<${at + 1}@example.com>`,
      }).map(([name, value]) => ({ name, value })),
    },
  }))
  return { email: 'sam@example.com', getJson: async () => ({ id: 't1', messages }) } as unknown as GoogleClient
}

const SAM = 'Sam Owner <sam@example.com>'
const JANE = 'Jane Doe <jane@example.com>'
const JOHN = 'John Smith <john@example.com>'
const source = { account: 'sam@example.com', threadId: 't1' }
const reach = (mails: Mail[], recipient?: string, messageId?: string) =>
  gmailReply(mailbox(mails), { ...source, messageId }, recipient).then(
    ({ reply, inReplyTo }) => [reply.to, reply.messageId, reply.subject, inReplyTo],
    () => 'refused',
  )

test('gmailReply() answers whoever wrote', async () => {
  const both = [
    { from: SAM, to: `${JANE}, ${JOHN}`, sent: true },
    { from: JOHN, to: SAM },
    { from: JANE, to: SAM },
  ]
  assert({
    given: 'a thread two people wrote in',
    should: 'answer the one who was named, by name or address, and guess nobody',
    actual: [await reach(both, 'John Smith'), await reach(both, 'jane@example.com'), await reach(both, 'Alex Roe')],
    expected: [
      ['john@example.com', 'm2', 'Re: Harbor Hall', '<2@example.com>'],
      ['jane@example.com', 'm3', 'Re: Harbor Hall', '<3@example.com>'],
      'refused',
    ],
  })
})

test('gmailReply() follows up with someone who has not answered', async () => {
  const alone = [{ from: SAM, to: JANE, sent: true }]
  assert({
    given: 'a mail to one person, still unanswered',
    should: 'write to that person again, under the same subject',
    actual: [await reach(alone, 'Jane'), await reach(alone, 'jane@example.com', 'm1')],
    expected: [
      ['jane@example.com', 'm1', 'Re: Harbor Hall', '<1@example.com>'],
      ['jane@example.com', 'm1', 'Re: Harbor Hall', '<1@example.com>'],
    ],
  })
  const answered = [
    { from: SAM, to: JOHN, cc: JANE, sent: true },
    { from: JOHN, to: SAM },
  ]
  assert({
    given: 'a mail to two people that only the other one answered',
    should: 'write to the one who was named, before and after the review',
    actual: [await reach(answered, 'Jane Doe'), await reach(answered, 'jane@example.com', 'm1')],
    expected: [
      ['jane@example.com', 'm1', 'Re: Harbor Hall', '<1@example.com>'],
      ['jane@example.com', 'm1', 'Re: Harbor Hall', '<1@example.com>'],
    ],
  })
  const unclear = [{ from: SAM, to: `${JANE}, ${JOHN}`, sent: true }]
  assert({
    given: 'a mail to two people that nobody answered, and no name',
    should: 'refuse to pick one',
    actual: [await reach(unclear), await reach(unclear, 'Alex Roe'), await reach(unclear, undefined, 'm1')],
    expected: ['refused', 'refused', 'refused'],
  })
})
