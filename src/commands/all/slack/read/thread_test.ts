import { spyOn } from 'bun:test'
import { getAIChatToolOptions } from '#commands/lib/AIChatTool.ts'
import { runToolCommand } from '#commands/lib/chat/notebookTools.ts'
import CommandContext from '#commands/lib/core/CommandContext.ts'
import CommandService from '#commands/lib/core/CommandService.ts'
import * as config from '#config'
import { assert, test } from '#test'
import { slackConnection } from '../lib/agentSlack.ts'
import type { SlackThreadResult } from './lib/readThread.ts'
import { parseThreadTarget } from './lib/targets.ts'
import SlackReadThread from './thread.ts'

const workspace = 'https://atlas.slack.com'
const channel = 'C0ATLAS0001'
const rootTs = '1700000000.000100'
const replyTs = '1700000000.000101'
const latestTs = '1700000020.000100'
const threadId = 'message-slack-C0ATLAS0001-1700000000-000100'
const rootLink = `${workspace}/archives/${channel}/p1700000000000100`
const replyLink = `${workspace}/archives/${channel}/p1700000000000101?thread_ts=${rootTs}&cid=${channel}`

const opening = { ts: rootTs, text: 'Which release is ready, <@U0JOHN0001>?', user: 'U0JANE0001' }
const reply = { ts: replyTs, thread_ts: rootTs, text: 'Atlas is ready.', user: 'U0JOHN0001' }

async function withSlack(
  respond: (method: string, body: URLSearchParams, signal: AbortSignal) => Response | Promise<Response>,
  run: (scope: {
    call: (input: Record<string, unknown>, signal?: AbortSignal) => ReturnType<typeof runToolCommand>
    requests: { method: string; body: URLSearchParams }[]
    selectors: () => (string | undefined)[]
    failures: () => string[]
  }) => Promise<void>,
) {
  const tasks = new CommandService(CommandContext.test(config))
  const command = spyOn(CommandService.prototype, 'get').mockResolvedValue(SlackReadThread)
  const creds = spyOn(slackConnection, 'credentials').mockResolvedValue({
    workspace,
    token: 'mock-slack-token',
    cookie: 'mock-slack-cookie',
  })
  const failure = spyOn(slackConnection, 'reportFailure').mockResolvedValue(undefined)
  const requests: { method: string; body: URLSearchParams }[] = []
  const fetchSlack = spyOn(globalThis, 'fetch').mockImplementation((async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.origin !== workspace || init?.method !== 'POST' || !(init.body instanceof URLSearchParams) || !init.signal)
      throw new Error('Unexpected Slack request')
    const method = url.pathname.slice('/api/'.length)
    requests.push({ method, body: init.body })
    return respond(method, init.body, init.signal)
  }) as typeof fetch)
  const entry = {
    commandName: SlackReadThread.description.name!,
    toolName: 'slack_read_thread',
    needsApproval: getAIChatToolOptions(SlackReadThread)?.needsApproval,
  }
  try {
    await run({
      call: (input, signal) => runToolCommand(tasks, entry, input, { signal }),
      requests,
      selectors: () => creds.mock.calls.map(([selector]) => selector),
      failures: () => failure.mock.calls.map(([, reason]) => reason),
    })
  } finally {
    fetchSlack.mockRestore()
    failure.mockRestore()
    creds.mockRestore()
    command.mockRestore()
  }
}

test('Slack thread references identify the same channel and parent without reading the notebook', () => {
  assert({
    given: 'Sky IDs, Slack client links, a reply permalink and a timestamp with its channel',
    should: 'determine the channel and parent timestamp and keep the workspace selector when supplied',
    actual: [
      parseThreadTarget(threadId),
      parseThreadTarget(`#${threadId}`),
      parseThreadTarget(`${channel}-${rootTs}`),
      parseThreadTarget(rootTs, channel),
      parseThreadTarget(replyLink),
      parseThreadTarget(`${workspace}/messages/${channel}/p1700000000000101?thread_ts=${rootTs}&skip_today=1`),
      parseThreadTarget(replyLink.replace(workspace, 'https://app.slack.com')),
      parseThreadTarget(`https://app.slack.com/client/T0ATLAS0001/C0ANOTHER1/thread/${channel}-${rootTs}`),
      parseThreadTarget(`slack://channel?team=T0ATLAS0001&id=${channel}&message=${rootTs}`),
      parseThreadTarget(rootTs),
      parseThreadTarget(`https://example.com/archives/${channel}/p1700000000000100`),
    ],
    expected: [
      { channelId: channel, ts: rootTs },
      { channelId: channel, ts: rootTs },
      { channelId: channel, ts: rootTs },
      { channelId: channel, ts: rootTs },
      { channelId: channel, ts: rootTs, workspace },
      { channelId: channel, ts: rootTs, workspace },
      { channelId: channel, ts: rootTs, workspace: undefined },
      { channelId: channel, ts: rootTs, workspace: 'T0ATLAS0001' },
      { channelId: channel, ts: rootTs, workspace: 'T0ATLAS0001' },
      undefined,
      undefined,
    ],
  })
})

test('slack_read_thread fetches fresh replies and resolves mentions on every chat call', async () => {
  const latest = {
    ...reply,
    ts: latestTs,
    text: 'The release is deployed.',
    files: [{ name: 'Atlas.txt', permalink: `${workspace}/files/U0JOHN0001/F0ATLAS0001` }],
  }
  let posted = false
  await withSlack(
    (method, body) => {
      if (method === 'conversations.replies')
        return Response.json({ ok: true, messages: [reply, opening, ...(posted ? [latest] : [])] })
      if (method === 'users.info')
        return Response.json({
          ok: true,
          user: { profile: { real_name: body.get('user') === opening.user ? 'Jane Doe' : 'John Roe' } },
        })
      throw new Error('Unexpected Slack method')
    },
    async ({ call, requests, selectors }) => {
      const first = await call({ thread: replyLink })
      posted = true
      const second = await call({ thread: replyLink })
      const messages = (second as unknown as SlackThreadResult).messages
      assert({
        given: 'a reply link and a message posted after the earlier chat read',
        should: 'read the parent and new Slack reply immediately, in order, with resolved names, mentions, and links',
        actual: {
          success: [first.success, second.success],
          readOnly: getAIChatToolOptions(SlackReadThread)?.needsApproval === false,
          counts: [(first as unknown as SlackThreadResult).messages.length, messages.length],
          root: second.link,
          threadId: second.threadId,
          messages: messages.map(({ author, text, link }) => [author, text, link]),
          attachments: messages.at(-1)?.attachments,
          queried: requests
            .filter(({ method }) => method === 'conversations.replies')
            .map(({ body }) => [body.get('channel'), body.get('ts')]),
          selectors: selectors(),
          methods: [...new Set(requests.map(({ method }) => method))],
        },
        expected: {
          success: [true, true],
          readOnly: true,
          counts: [2, 3],
          root: rootLink,
          threadId,
          messages: [
            ['Jane Doe', 'Which release is ready, @John Roe?', rootLink],
            ['John Roe', reply.text, replyLink],
            [
              'John Roe',
              latest.text,
              `${workspace}/archives/${channel}/p1700000020000100?thread_ts=${rootTs}&cid=${channel}`,
            ],
          ],
          attachments: [
            {
              id: 'F0ATLAS0001',
              name: 'Atlas.txt',
              link: latest.files[0].permalink,
              read_file: { slackFile: 'F0ATLAS0001', workspace },
            },
          ],
          queried: [
            [channel, rootTs],
            [channel, rootTs],
          ],
          selectors: [workspace, workspace],
          methods: ['conversations.replies', 'users.info'],
        },
      })
    },
  )
})

test('slack_read_thread follows the permalink of a bare reply when Slack needs its parent', async () => {
  await withSlack(
    (method, body) => {
      if (method === 'chat.getPermalink') return Response.json({ ok: true, permalink: replyLink })
      if (method === 'users.info') return Response.json({ ok: false, error: 'user_not_found' })
      return Response.json(
        body.get('ts') === rootTs ? { ok: true, messages: [opening, reply] } : { ok: false, error: 'thread_not_found' },
      )
    },
    async ({ call, requests }) => {
      const result = await call({ thread: replyLink.split('?')[0] })
      assert({
        given: 'a Slack link with just the reply timestamp and unavailable name lookups',
        should: 'recover the parent from Slack and keep the text with Slack user IDs',
        actual: {
          success: result.success,
          link: result.link,
          authors: (result as unknown as SlackThreadResult).messages.map((row) => row.author),
          retrieval: requests.filter(({ method }) => method !== 'users.info').map(({ method }) => method),
        },
        expected: {
          success: true,
          link: rootLink,
          authors: [opening.user, reply.user],
          retrieval: ['conversations.replies', 'chat.getPermalink', 'conversations.replies'],
        },
      })
    },
  )
})

test('slack_read_thread continues after the last delivered message without clipping a reply', async () => {
  const plainOpening = { ts: rootTs, text: 'Which release is ready?', user: 'U0JANE0001' }
  const longReply = { ...reply, text: 'Release notes. '.repeat(2000) }
  const latest = { ...reply, ts: latestTs, text: 'Review notes. '.repeat(2000) }
  const finalTs = '1700000030.000100'
  const final = { ...reply, ts: finalTs, text: 'Confirmed.' }
  await withSlack(
    (method, body) => {
      if (method !== 'conversations.replies') return Response.json({ ok: false, error: 'missing_scope' })
      const after = body.get('oldest')
      return Response.json(
        after === latestTs
          ? { ok: true, messages: [final] }
          : {
              ok: true,
              messages: [plainOpening, longReply, latest],
              response_metadata: { next_cursor: 'another-page' },
            },
      )
    },
    async ({ call, requests }) => {
      const first = (await call({ thread: threadId })) as unknown as SlackThreadResult
      const second = (await call(first.next!)) as unknown as SlackThreadResult
      const third = (await call(second.next!)) as unknown as SlackThreadResult
      assert({
        given: 'a thread spanning both the chat result budget and a Slack page',
        should: 'deliver each message once and in full across continuations',
        actual: {
          complete: [first.complete, second.complete, third.complete],
          messages: [...first.messages, ...second.messages, ...third.messages].map(({ text }) => text),
          after: requests
            .filter(({ method }) => method === 'conversations.replies')
            .map(({ body }) => body.get('oldest')),
        },
        expected: {
          complete: [false, false, true],
          messages: [plainOpening.text, longReply.text, latest.text, final.text],
          after: [null, replyTs, latestTs],
        },
      })
    },
  )
})

test('slack_read_thread explains unavailable private threads and distinguishes Stop from a connection failure', async () => {
  const abort = new AbortController()
  let reading = false
  await withSlack(
    (_method, _body, signal) => {
      if (!reading) return Response.json({ ok: false, error: 'not_in_channel' })
      abort.abort()
      signal.throwIfAborted()
      throw new Error('Stop did not reach Slack')
    },
    async ({ call, failures }) => {
      const denied = await call({ thread: threadId })
      reading = true
      const stopped = await call({ thread: threadId }, abort.signal)
      assert({
        given: 'a private thread the account cannot read and a later read stopped by the chat host',
        should: 'explain both failures and leave connection state alone',
        actual: {
          denied: denied.success === false && String(denied.error).includes('lacks permission'),
          stopped: stopped.error,
          failures: failures(),
        },
        expected: { denied: true, stopped: 'Slack read stopped.', failures: [] },
      })
    },
  )
})
