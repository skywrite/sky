import * as path from 'node:path'
import type CommandContext from '#commands/lib/core/CommandContext.ts'
import type { BufferedOutput } from '#commands/lib/output/BufferedOutput.ts'
import { outputFile } from '#shared/fs/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { commandArgs, withGmail } from '../../lib/testGmail.ts'
import Sync from './sync.ts'

const args = {
  account: undefined,
  label: 'Sky/Follow',
  limit: 25,
  pick: false,
  noAutoTag: true,
  noAutoRel: true,
  noEditor: true,
}

/** A mailbox with nothing to follow and nothing labeled. `refusesLabels` makes Gmail turn down new ones. */
function mailbox(refusesLabels = false) {
  const labels = [{ id: 'follow', name: 'Sky/Follow', type: 'user' }]
  /** The label each thread listing asked for, in order */
  const listed: string[] = []
  const respond = (url: URL, init?: RequestInit) => {
    if (url.pathname.endsWith('/labels')) {
      if (init?.method !== 'POST') return { labels }
      if (refusesLabels) return new Response('{}', { status: 400 })
      const { name } = JSON.parse(String(init.body))
      labels.push({ id: name, name, type: 'user' })
      return { id: name, name }
    }
    if (url.pathname.endsWith('/threads')) listed.push(url.searchParams.get('labelIds') ?? '')
    return {}
  }
  return { labels, listed, respond }
}

/** The follow work reads the notebook's clock, which needs a day that has started. */
async function sync(context: CommandContext, pick = false) {
  const today = PlainDate.today()
  await outputFile(
    path.join(context.config.DIR_TIME, dayFile(today)),
    `---\ndate: ${today.ymd}\nstarted: 07:00\ntz: UTC\n---\n\n# **${today.ymd}**\n`,
  )
  return new Sync().run(commandArgs(context, { ...args, pick }))
}

test('the follow sync also looks for emails labeled Sky/Todo and Sky/Reminder', async () => {
  const gmail = mailbox()
  await withGmail(gmail.respond, async (context) => {
    const result = await sync(context)
    assert({
      given: 'a sync of a mailbox that has never been checked for the two labels',
      should: 'create both, look under each, and do its follow work',
      actual: [result.ok, gmail.labels.map(({ name }) => name), gmail.listed],
      expected: [true, ['Sky/Follow', 'Sky/Todo', 'Sky/Reminder'], ['Sky/Todo', 'Sky/Reminder', 'follow']],
    })
  })
})

test('a problem with the two labels does not stop the follow sync', async () => {
  const gmail = mailbox(true)
  await withGmail(gmail.respond, async (context) => {
    const result = await sync(context)
    assert({
      given: 'Gmail refusing to create the labels',
      should: 'say which mailbox could not be finished and still sync what is followed',
      actual: [result.ok, gmail.listed, (context.output as BufferedOutput).hasLog('Could not finish jane@example.com')],
      expected: [true, ['follow'], true],
    })
  })
})

test('picking one thread by hand leaves labeled emails alone', async () => {
  const gmail = mailbox()
  await withGmail(gmail.respond, async (context) => {
    const result = await sync(context, true)
    assert({
      given: 'a --pick run',
      should: 'neither create the labels nor look under them',
      actual: [result.ok, gmail.labels.map(({ name }) => name), gmail.listed],
      expected: [true, ['Sky/Follow'], ['follow']],
    })
  })
})
