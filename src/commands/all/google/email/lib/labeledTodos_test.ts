import { Buffer } from 'node:buffer'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import * as path from 'node:path'
import { GoogleClient } from '#lib/google/client.ts'
import { saveAccountTokens } from '#lib/google/tokens.ts'
import { planSections } from '#lib/nbfs/listBlocks.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { outputFile } from '#shared/fs/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { addLabeledEmails } from './labeledTodos.ts'
import type { LabeledEmail, TodoWriter } from './todoWording.ts'

const DAY = new PlainDate('2031-03-16')
const LINE = 'Send Jane pricing feedback on the Atlas proposal.'
const link = (thread: string) => `https://mail.google.com/mail/?authuser=jane%40example.com#all/${thread}`
const item = (thread: string, line = LINE) => `[${line}](${link(thread)})`

/** A mailbox that keeps its labels between checks, and a notebook to file into. */
async function withMailbox(
  run: (h: {
    threads: Map<string, { id: string; labelIds: string[] }[]>
    labels: Map<string, string>
    /** Threads Gmail will not open */
    unreadable: Set<string>
    config: { DIR_BASE: string; DIR_STATE: string; DIR_TIME: string }
    check: (options?: { write?: TodoWriter; category?: 'Professional' | 'Personal' }) => Promise<string[]>
    lists: () => Promise<Record<string, string[]>>
  }) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp('/tmp/sky-email-todos-test-')
  const config = { DIR_BASE: root, DIR_STATE: path.join(root, 'state'), DIR_TIME: path.join(root, 'time') }
  const labels = new Map([
    ['INBOX', 'INBOX'],
    ['todo', 'Sky/Todo'],
    ['reminder', 'Sky/Reminder'],
  ])
  const threads = new Map<string, { id: string; labelIds: string[] }[]>()
  const unreadable = new Set<string>()
  const secrets = new TestSecretsProvider()
  await saveAccountTokens(secrets, 'jane@example.com', { refreshToken: 'rt', accessToken: 'at', scopes: [] })
  const client = new GoogleClient({
    secrets,
    email: 'jane@example.com',
    client: { clientId: 'id', clientSecret: 'secret' },
    fetchFn: (async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input))
      const sent = init?.body ? JSON.parse(String(init.body)) : undefined
      if (url.pathname.endsWith('/labels')) {
        if (!sent) return Response.json({ labels: [...labels].map(([id, name]) => ({ id, name, type: 'user' })) })
        labels.set(`new-${sent.name}`, sent.name)
        return Response.json({ id: `new-${sent.name}`, name: sent.name })
      }
      if (url.pathname.endsWith('/threads')) {
        const wanted = url.searchParams.get('labelIds')!
        const found = [...threads].filter(([, mail]) => mail.some(({ labelIds }) => labelIds.includes(wanted)))
        return Response.json({ threads: found.map(([id]) => ({ id })) })
      }
      const [, id, modify] = url.pathname.match(/\/threads\/([^/]+)(\/modify)?$/) ?? []
      const mail = threads.get(id)!
      if (modify) {
        for (const message of mail)
          message.labelIds = message.labelIds.filter((label) => !sent.removeLabelIds.includes(label))
        return Response.json({})
      }
      if (unreadable.has(id)) return new Response('{}', { status: 400 })
      return Response.json({
        messages: mail.map(({ id: messageId, labelIds }) => ({
          id: messageId,
          threadId: id,
          labelIds,
          internalDate: '1931500800000',
          payload: {
            mimeType: 'text/plain',
            headers: [{ name: 'From', value: 'Jane Doe <jane.doe@example.com>' }],
            body: { data: Buffer.from('Please look at this.').toString('base64url') },
          },
        })),
      })
    }) as typeof fetch,
  })
  try {
    await run({
      threads,
      labels,
      unreadable,
      config,
      check: ({ write = async () => LINE, category = 'Professional' } = {}) =>
        addLabeledEmails({ client, category, config, day: DAY, write, output: { log: () => {} } }),
      lists: async () => {
        const contents = await readFile(path.join(config.DIR_TIME, dayFile(DAY)), 'utf8').catch(() => '')
        return Object.fromEntries(
          planSections(contents).flatMap(({ title, rows }) => {
            const items = rows.map(({ raw }) => raw).filter(Boolean)
            return items.length > 0 ? [[title, items]] : []
          }),
        )
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('labeled emails go on the matching list and stay in the inbox', async () => {
  await withMailbox(async ({ threads, check, lists }) => {
    threads.set('a1', [{ id: 'm1', labelIds: ['INBOX', 'todo'] }])
    threads.set('b2', [{ id: 'm2', labelIds: ['INBOX', 'reminder'] }])
    threads.set('c3', [{ id: 'm3', labelIds: ['INBOX', 'todo', 'reminder'] }])
    const problems = await check({ category: 'Personal' })
    assert({
      given: 'a Sky/Todo email, a Sky/Reminder email and one with both labels, in a personal mailbox',
      should: 'add each to its list with a link that opens it in Gmail',
      actual: [problems, await lists()],
      expected: [[], { 'Personal Todos': [item('a1'), item('c3')], Reminders: [item('b2'), item('c3')] }],
    })
    assert({
      given: 'emails that are now on the day',
      should: 'take off only the labels that asked for it',
      actual: [...threads.values()].flat().map(({ labelIds }) => labelIds),
      expected: [['INBOX'], ['INBOX'], ['INBOX']],
    })
  })
})

test('an email that cannot be read or worded keeps its label, and the others still go through', async () => {
  await withMailbox(async ({ threads, unreadable, check, lists }) => {
    threads.set('a1', [{ id: 'unreadable', labelIds: ['todo'] }])
    threads.set('b2', [{ id: 'unworded', labelIds: ['todo'] }])
    threads.set('c3', [{ id: 'fine', labelIds: ['todo'] }])
    unreadable.add('a1')
    const problems = await check({
      write: async ({ marked }) => {
        if (marked.id === 'unworded') throw new Error('Synthetic model outage')
        return LINE
      },
    })
    assert({
      given: 'one email Gmail will not open and one the model cannot word',
      should: 'name both problems, add neither, keep both labeled, and still add the third',
      actual: [
        problems.length,
        problems[1],
        [...threads.values()].flat().map(({ labelIds }) => labelIds),
        await lists(),
      ],
      expected: [
        2,
        'jane@example.com, Sky/Todo: Synthetic model outage',
        [['todo'], ['todo'], []],
        { 'Professional Todos': [item('c3')] },
      ],
    })
    unreadable.clear()
    assert({
      given: 'the next check, with both working again',
      should: 'add the two that were waiting',
      actual: [await check(), await lists()],
      expected: [[], { 'Professional Todos': [item('c3'), item('a1'), item('b2')] }],
    })
  })
})

test('an email that cannot be saved keeps its label', async () => {
  await withMailbox(async ({ config, threads, check }) => {
    // A file where the days belong, so no day can be written.
    await outputFile(config.DIR_TIME, 'not a folder')
    threads.set('a1', [{ id: 'm1', labelIds: ['INBOX', 'todo'] }])
    const problems = await check()
    assert({
      given: 'a notebook that cannot take the item',
      should: 'report it and leave the label on, so the next check tries again',
      actual: [problems.length, threads.get('a1')![0].labelIds],
      expected: [1, ['INBOX', 'todo']],
    })
  })
})

test('the line is written about the newest message that was labeled', async () => {
  await withMailbox(async ({ threads, check, lists }) => {
    threads.set('a1', [
      { id: 'first', labelIds: ['todo'] },
      { id: 'read-when-labeled', labelIds: ['INBOX', 'todo'] },
      { id: 'came-later', labelIds: ['INBOX'] },
    ])
    const asked: LabeledEmail[] = []
    await check({
      write: async (email) => {
        asked.push(email)
        return 'Review the [Atlas] plan_v2'
      },
    })
    assert({
      given: 'a labeled thread that got a reply afterwards',
      should: 'point at the message being read when it was labeled, with the whole thread around it',
      actual: asked.map(({ mailbox, marked, thread }) => [mailbox, marked.id, thread.map(({ id }) => id)]),
      expected: [['jane@example.com', 'read-when-labeled', ['first', 'read-when-labeled', 'came-later']]],
    })
    assert({
      given: 'a line holding characters Markdown would read as formatting',
      should: 'keep them as plain text inside the link',
      actual: await lists(),
      expected: { 'Professional Todos': [item('a1', 'Review the \\[Atlas\\] plan\\_v2')] },
    })
  })
})

test('Sky creates a label the mailbox lacks', async () => {
  await withMailbox(async ({ threads, labels, check, lists }) => {
    labels.clear()
    await check()
    const created = [...labels.values()]
    labels.delete('new-Sky/Todo')
    threads.set('a1', [{ id: 'm1', labelIds: ['new-Sky/Reminder'] }])
    await check()
    assert({
      given: 'a mailbox without the labels, then one of them deleted in Gmail',
      should: 'create both, create the deleted one again, and keep the other working',
      actual: [created, [...labels.values()], await lists()],
      expected: [['Sky/Todo', 'Sky/Reminder'], ['Sky/Reminder', 'Sky/Todo'], { Reminders: [item('a1')] }],
    })
  })
})
