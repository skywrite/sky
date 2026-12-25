import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type { GmailMessage } from '#lib/google/mod.ts'
import type { GmailInboxClient } from '#lib/needsResponse/gmailInbox.ts'
import { type ActionKind, dayActionDir } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { type EvidenceOptions, gatherEvidence } from './evidence.ts'

const today = new PlainDate('2026-01-08')

async function notebook(
  files: [kind: ActionKind, day: string, name: string, text: string][],
  run: (gather: (over?: Partial<EvidenceOptions>) => ReturnType<typeof gatherEvidence>) => Promise<void>,
) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-waiting-evidence-'))
  try {
    for (const [kind, day, name, text] of files) {
      const file = path.join(root, 'time', dayActionDir(kind, new PlainDate(day)), name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, text)
    }
    await run((over) =>
      gatherEvidence({
        notebook: root,
        timeDir: path.join(root, 'time'),
        today,
        timezone: 'UTC',
        days: 14,
        ownerNames: ['Sam Owner'],
        ownerAddresses: ['sam@example.com'],
        ...over,
      }),
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const slack = (channel: string, link: string, ...said: [time: string, who: string, words: string][]) =>
  [
    `---\nmedium: Slack\n${channel}from: ${said[0]![1]}\nlink: ${link}\ntz: UTC\n---`,
    ...said.map(([time, who, words]) => `## ${time} - ${who}\n\n${words}`),
  ].join('\n\n')

test('gatherEvidence() reads the conversations the owner is in', () =>
  notebook(
    [
      [
        'message',
        '2026-01-07',
        '09-15_slack_Jane.md',
        slack(
          'channel: "#atlas"\n',
          'https://example.slack.com/archives/C111/p1767777300000100',
          ['2026-01-07 09:15', 'Sam Owner', 'Can you get the NDA signed?'],
          ['2026-01-07 09:40', 'Jane Doe', 'Yes, by Friday.'],
        ),
      ],
      [
        'message',
        '2026-01-07',
        '10-00_slack_Alex.md',
        slack('channel: "#random"\n', 'https://example.slack.com/archives/C222/p1767780000000100', [
          '2026-01-07 10:00',
          'Alex Roe',
          'Lunch is here!',
        ]),
      ],
    ],
    async (gather) => {
      const { talks, failed } = await gather()
      assert({
        given: 'a thread the owner wrote in, and a channel they only read',
        should: 'keep the first, line by line',
        actual: [
          talks.map(({ source, about, place, lines }) => [
            source,
            about,
            place?.oneToOne,
            lines.map(({ at, who, mine, words, file }) => [at, who, mine, words, file?.split('/').at(-1)]),
          ]),
          failed,
        ],
        expected: [
          [
            [
              'Slack',
              '#atlas',
              false,
              [
                ['2026-01-07 09:15', 'Sam Owner', true, 'Can you get the NDA signed?', '09-15_slack_Jane.md'],
                ['2026-01-07 09:40', 'Jane Doe', false, 'Yes, by Friday.', '09-15_slack_Jane.md'],
              ],
            ],
          ],
          [],
        ],
      })
      const [first] = talks
      assert({
        given: 'a message in Slack',
        should: 'know its own address, for the note that answers it',
        actual: first!.lines.every(({ link }) => link?.startsWith('https://example.slack.com/archives/C111/p')),
        expected: true,
      })
      const again = await gather()
      assert({
        given: 'the same files again',
        should: 'give every line the same key, so none is read twice',
        actual: again.talks.flatMap(({ lines }) => lines.map(({ key }) => key)),
        expected: talks.flatMap(({ lines }) => lines.map(({ key }) => key)),
      })
    },
  ))

test('gatherEvidence() reads what meeting notes leave open', () =>
  notebook(
    [
      [
        'meeting',
        '2026-01-07',
        '14-00_Zoom_Sam-Owner-Jane-Doe_Planning.md',
        `---\nmedium: Zoom\nwho: Jane Doe\n---\n\n# Planning\n\n## Summary\n\nThey met.\n\n## Weather\n\nIt rained.\n\n## Action Items\n\n- Jane sends the NDA by Friday\n`,
      ],
    ],
    async (gather) => {
      const [notes] = (await gather()).talks
      assert({
        given: 'notes with action items',
        should: 'keep who does what, and leave out the rest',
        actual: [
          notes!.source,
          notes!.lines[0]!.at,
          notes!.lines[0]!.words.includes('Jane sends the NDA by Friday'),
          notes!.lines[0]!.words.includes('rained'),
        ],
        expected: ['Meeting', '2026-01-07 14:00', true, false],
      })
    },
  ))

const mail = (id: string, from: GmailMessage['from'], to: GmailMessage['to'], text: string, labelIds: string[]) =>
  ({
    id,
    threadId: 't1',
    labelIds,
    from,
    to,
    subject: 'Harbor Hall',
    date: new Date(`2026-01-0${id} 09:00Z`),
    text,
    snippet: text,
  }) as unknown as GmailMessage
const SAM = { name: 'Sam Owner', address: 'sam@example.com' }
const JANE = { name: 'Jane Doe', address: 'jane@example.com' }
const JOHN = { address: 'john@example.com' }

function gmail(threads: Record<string, GmailMessage[]>, broken: string[] = []) {
  const opened: string[] = []
  const searches: string[] = []
  const client: GmailInboxClient = {
    listAccounts: async () => ['sam@example.com', ...broken],
    listThreads: async (account, { q }) => {
      if (broken.includes(account)) throw new Error('401')
      searches.push(q)
      return Object.keys(threads).map((id) => ({ id, historyId: `h-${id}` }))
    },
    getThread: async (_account, id) => {
      opened.push(id)
      return threads[id]!
    },
  }
  return { client, opened, searches }
}

test('gatherEvidence() reads the mail the owner wrote', () =>
  notebook([], async (gather) => {
    const { client, opened } = gmail(
      {
        t1: [
          mail('5', SAM, [JANE, JOHN], 'When can we have the contract?', ['SENT']),
          mail('6', JANE, [SAM], 'Friday.', ['INBOX']),
          mail('7', SAM, [JANE], 'Not sent yet', ['DRAFT']),
        ],
      },
      ['other@example.com'],
    )
    const { talks, mail: marks, failed } = await gather({ gmail: client })
    assert({
      given: 'a thread with an answer and a draft, and an account out of reach',
      should: 'keep what was sent, who is in it, and name the account it missed',
      actual: [
        talks.map(({ id, about, mail: thread, lines }) => [
          id,
          about,
          thread?.others,
          lines.map(({ who, mine, words }) => [who, mine, words]),
        ]),
        marks,
        failed,
      ],
      expected: [
        [
          [
            'Email:sam@example.com:t1',
            '“Harbor Hall”, with Jane Doe, john@example.com',
            [JANE, { name: undefined, address: 'john@example.com' }],
            [
              ['Sam Owner', true, 'When can we have the contract?'],
              ['Jane Doe', false, 'Friday.'],
            ],
          ],
        ],
        { 'Email:sam@example.com:t1': 'h-t1' },
        [
          {
            source: 'Gmail',
            says: 'Sky couldn’t read Gmail for other@example.com.',
            href: '/settings/connections/google',
          },
        ],
      ],
    })
    const again = await gather({ gmail: client, mail: marks })
    assert({
      given: 'a thread without anything new',
      should: 'not be opened again',
      actual: [again.talks, opened],
      expected: [[], ['t1']],
    })
  }))

test('gatherEvidence() finds an answer wherever it arrives', () =>
  notebook(
    [
      [
        'message',
        '2026-01-07',
        '10-00_slack_Alex.md',
        slack('channel: "#random"\n', 'https://example.slack.com/archives/C222/p1767780000000100', [
          '2026-01-07 10:00',
          'Alex Roe',
          'Here is the budget.',
        ]),
      ],
    ],
    async (gather) => {
      const people = Array.from({ length: 50 }, (_, at) => `Person ${at + 1}`)
      const { client, searches } = gmail({ t9: [mail('7', JANE, [SAM], 'The NDA, signed.', ['INBOX'])] })
      const without = await gather()
      const talks = new Set(['Slack:thread:https://example.slack.com:C222:1767780000.000100'])
      const found = await gather({ gmail: client, owed: { talks, people } })
      assert({
        given: 'a thread in which only the answer is new, and a mail that starts a thread of its own',
        should: 'read both once something is owed there',
        actual: [without.talks.length, found.talks.map(({ source, lines }) => [source, lines.at(-1)!.words])],
        expected: [
          0,
          [
            ['Slack', 'Here is the budget.'],
            ['Gmail', 'The NDA, signed.'],
          ],
        ],
      })
      assert({
        given: 'fifty people who owe something',
        should: 'ask Gmail for all of them, a few at a time',
        actual: [
          searches.length,
          searches[0]!.startsWith('newer_than:14d {in:sent from:"Person 1" '),
          people.every((who) => searches.some((q) => q.includes(`from:"${who}"`))),
        ],
        expected: [2, true, true],
      })
    },
  ))

test('gatherEvidence() goes back to a thread it could not open', () =>
  notebook([], async (gather) => {
    const { client } = gmail({ t1: [mail('5', SAM, [JANE], 'When can we have the contract?', ['SENT'])] })
    const getThread = () => Promise.reject(new Error('503'))
    const { mail: marks, failed } = await gather({ gmail: { ...client, getThread } })
    assert({
      given: 'a thread Gmail could not open',
      should: 'not count as read',
      actual: [marks, failed.length],
      expected: [{}, 1],
    })
  }))
