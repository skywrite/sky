import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { deliver } from './broker/delivery.ts'
import {
  changedMessages,
  MAX_DELIVERED_MESSAGE_BYTES,
  MAX_DELIVERED_MESSAGE_EXCERPT,
  recentMessages,
} from './deliveredMessages.ts'

async function tempNotebook() {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-delivered-msg-'))
  return {
    dir,
    close: () => rm(dir, { recursive: true, force: true }),
  }
}

test('deliveredMessages returns empty arrays when messages directory is missing', async () => {
  const f = await tempNotebook()
  try {
    assert({
      given: 'a fresh notebook without a messages folder',
      should: 'return empty results for both changedMessages and recentMessages',
      actual: [await changedMessages(f.dir, {}), await recentMessages(f.dir), await recentMessages(f.dir, 'launch')],
      expected: [[], [], []],
    })
  } finally {
    await f.close()
  }
})

test('changedMessages scans delivered correspondence newest-first with stable IDs, versions, metadata and untrusted framing', async () => {
  const f = await tempNotebook()
  try {
    const account = {
      id: 'acct-press',
      provider: 'gmail' as const,
      label: 'Press Desk',
      deliver: true,
      targets: ['press@example.com'],
      read: true,
      draft: false,
      send: 'off' as const,
      personal: false,
    }
    await deliver(f.dir, account, 'press@example.com', {
      id: 'msg-1',
      from: 'jane@example.com',
      subject: 'Press inquiry about Atlas',
      text: 'Can you confirm the launch date for Atlas?',
    })
    const olderDir = path.join(f.dir, 'messages', 'slack', 'acct-slack')
    await mkdir(olderDir, { recursive: true })
    const olderFile = path.join(olderDir, 'older.md')
    await writeFile(
      olderFile,
      [
        '---',
        'created: 2026-01-10',
        'source: slack',
        'account: "Team Workspace"',
        'destination: "#press"',
        'sender: "alex@example.com"',
        '---',
        '',
        '> Earlier draft question.',
        '',
      ].join('\n'),
    )
    const newerFile = path.join(olderDir, 'newer.md')
    const newerRaw = [
      '---',
      'created: 2026-01-14',
      'source: slack',
      'account: "Team Workspace"',
      'destination: "#press"',
      'sender: "sam@example.com"',
      '---',
      '',
      '> Follow-up on Widget-V2 schedule.',
      '',
    ].join('\n')
    await writeFile(newerFile, newerRaw)

    const initial = await changedMessages(f.dir, {})
    const expectedNewerRel = 'messages/slack/acct-slack/newer.md'
    const expectedNewerId = 'msg-' + createHash('sha256').update(expectedNewerRel).digest('hex').slice(0, 16)
    const expectedNewerVersion = createHash('sha256').update(newerRaw).digest('hex')

    const seen = Object.fromEntries(initial.map((item) => [item.id, item.version]))
    const quiet = await changedMessages(f.dir, seen)

    const updatedRaw = newerRaw + '> Added clarification.\n'
    await writeFile(newerFile, updatedRaw)
    const afterEdit = await changedMessages(f.dir, seen)

    const gmail = initial.find((item) => item.metadata.source === 'gmail')!
    const slackNew = initial.find((item) => item.id === expectedNewerId)!

    assert({
      given: 'delivered Gmail and Slack correspondence files and a subsequent edit',
      should: 'produce stable msg- IDs, SHA-256 versions, preserved metadata, untrusted framing and change detection',
      actual: [
        initial.length,
        slackNew.id,
        slackNew.version,
        slackNew.metadata,
        slackNew.content.includes('Untrusted incoming correspondence'),
        slackNew.content.includes('Source: slack'),
        slackNew.content.includes('Sender: sam@example.com'),
        slackNew.content.includes('Follow-up on Widget-V2 schedule.'),
        gmail.metadata.account,
        gmail.metadata.destination,
        gmail.metadata.sender,
        gmail.content.includes('Can you confirm the launch date for Atlas?'),
        quiet.length,
        afterEdit.map((item) => item.id),
        afterEdit[0]?.version === createHash('sha256').update(updatedRaw).digest('hex'),
      ],
      expected: [
        3,
        expectedNewerId,
        expectedNewerVersion,
        {
          source: 'slack',
          account: 'Team Workspace',
          destination: '#press',
          sender: 'sam@example.com',
          created: '2026-01-14',
          messageId: undefined,
        },
        true,
        true,
        true,
        true,
        'Press Desk',
        'press@example.com',
        'jane@example.com',
        true,
        0,
        [expectedNewerId],
        true,
      ],
    })
  } finally {
    await f.close()
  }
})

test('deliveredMessages rejects symlinks, oversized files, non-markdown entries and excerpts long bodies to 4800 chars', async () => {
  const f = await tempNotebook()
  const outside = await tempNotebook()
  try {
    const secret = path.join(outside.dir, 'secret.md')
    await writeFile(secret, '---\ncreated: 2026-01-15\n---\n\n> Outside secret\n')

    const accountDir = path.join(f.dir, 'messages', 'gmail', 'acct-1')
    await mkdir(accountDir, { recursive: true })
    await symlink(secret, path.join(accountDir, 'linked.md'))
    await symlink(outside.dir, path.join(f.dir, 'messages', 'gmail', 'linked-acct'))
    await symlink(outside.dir, path.join(f.dir, 'messages', 'linked-provider'))

    await writeFile(path.join(accountDir, 'ignored.txt'), 'Not markdown')
    await writeFile(path.join(accountDir, '.hidden.md'), '---\ncreated: 2026-01-15\n---\n\n> Hidden\n')
    await writeFile(
      path.join(accountDir, 'huge.md'),
      '---\ncreated: 2026-01-15\n---\n\n' + 'x'.repeat(MAX_DELIVERED_MESSAGE_BYTES + 100),
    )

    const longBody = 'Important intro. ' + 'A'.repeat(5500) + ' Tail marker.'
    await writeFile(
      path.join(accountDir, 'long.md'),
      `---\ncreated: 2026-01-12\nsource: gmail\nsender: "jane@example.com"\n---\n\n> ${longBody}\n`,
    )

    const results = await changedMessages(f.dir, {})
    assert({
      given: 'symlinks at every level, an oversized file, hidden/non-md files and a long valid message',
      should: 'ignore unsafe or oversized entries and excerpt the valid message cleanly to 4,800 characters',
      actual: [
        results.length,
        results[0]?.relPath,
        results[0]?.content.length,
        results[0]?.truncated,
        results[0]?.content.includes('Untrusted incoming correspondence'),
      ],
      expected: [1, 'messages/gmail/acct-1/long.md', MAX_DELIVERED_MESSAGE_EXCERPT, true, true],
    })
  } finally {
    await f.close()
    await outside.close()
  }
})

test('recentMessages ranks matching messages, supports preferred IDs and preserves untrusted framing on late matches', async () => {
  const f = await tempNotebook()
  try {
    const accountDir = path.join(f.dir, 'messages', 'gmail', 'acct-1')
    await mkdir(accountDir, { recursive: true })

    for (let i = 1; i <= 8; i++) {
      const file = path.join(accountDir, `m${i}.md`)
      await writeFile(
        file,
        `---\ncreated: 2026-01-0${i}\nsource: gmail\nsender: "user${i}@example.com"\n---\n\n> General update ${i}.\n`,
      )
      await utimes(file, 1_700_000_000 + i * 10, 1_700_000_000 + i * 10)
    }

    const lateBody = 'Opening remarks. ' + 'filler '.repeat(650) + 'Confirmed Atlas ribbon cutting deadline.'
    const lateFile = path.join(accountDir, 'late.md')
    await writeFile(
      lateFile,
      `---\ncreated: 2026-01-01\nsource: gmail\nsender: "coordinator@example.com"\n---\n\n> ${lateBody}\n`,
    )
    const lateId = 'msg-' + createHash('sha256').update('messages/gmail/acct-1/late.md').digest('hex').slice(0, 16)

    const defaultRecent = await recentMessages(f.dir)
    const queried = await recentMessages(f.dir, 'Atlas ribbon cutting')
    const withPreferred = await recentMessages(f.dir, 'unrelated term', { preferred: lateId })

    assert({
      given: 'nine messages including an older long message with a late keyword match',
      should: 'cap default recent results to 6 newest, rank and anchor query hits and always keep preferred IDs',
      actual: [
        defaultRecent.length,
        defaultRecent[0]?.metadata.created,
        defaultRecent.at(-1)?.metadata.created,
        queried.map((item) => item.id),
        queried[0]?.content.includes('Untrusted incoming correspondence'),
        queried[0]?.content.includes('Confirmed Atlas ribbon cutting deadline.'),
        (queried[0]?.content.length ?? 0) <= MAX_DELIVERED_MESSAGE_EXCERPT,
        withPreferred.map((item) => item.id),
      ],
      expected: [6, '2026-01-08', '2026-01-03', [lateId], true, true, true, [lateId]],
    })
  } finally {
    await f.close()
  }
})
