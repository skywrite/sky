import type { ModelMessage } from 'ai'
import { refusalMessage } from '#shared/models/Chat/ChatEngine/repetitionGuard.ts'
import { assert, test } from '#test'
import type { ToolRun } from './mod.ts'
import { toolFilePath } from './toolFilePath.ts'
import { recordToolExecution, restoreToolRuns, toolRunsFromMessages } from './toolRuns.ts'

test('Slack reads reuse only matching conversation and attachment names in the same workspace', () => {
  const runs: ToolRun[] = []
  const start = (toolName: string, toolCallId: string, input: unknown) =>
    recordToolExecution(runs, 1, {
      type: 'tool-execution-start',
      toolName,
      toolCallId,
      started: 100,
      phase: 'running',
      input,
    })
  const finish = (run: ToolRun, output: unknown) =>
    recordToolExecution(runs, 1, {
      type: 'tool-execution-end',
      toolName: run.tool,
      toolCallId: run.callId!,
      finished: 200,
      output,
    })
  const workspace = 'https://atlas.slack.com'
  const channelId = 'C0ATLAS0001'
  const image = { slackFile: 'F0ATLAS0001', workspace }
  const channel = start('slack_read_channel', 'channel', { workspace, channel: channelId })
  finish(channel, {
    workspace,
    channelId,
    conversationType: 'channel',
    channelName: 'atlas',
    messages: [{ replies: [{ attachments: [{ name: 'Draft.png', read_image: image }] }] }],
  })
  const thread = start('slack_read_thread', 'thread', {
    thread: `${workspace}/archives/${channelId}/p1700000000000100`,
  })
  const batch = start('read_image', 'batch', { images: [image, { path: 'Update.png' }] })
  const other = start('read_image', 'other', { images: [{ ...image, workspace: 'https://example.slack.com' }] })
  assert({
    given: 'a thread link, a batch from an inline reply, and a different workspace with the same file ID',
    should: 'name only matching references and keep the exact parameters',
    actual: [channel.subject, thread.subject, batch.subject, other.subject, batch.input],
    expected: [
      '#atlas',
      '#atlas',
      '2 images · Draft.png',
      image.slackFile,
      { images: [image, { path: 'Update.png' }] },
    ],
  })
  finish(batch, { images: [{ slack: { name: 'Final.png' } }, { path: 'Update.png' }] })
  const restored = restoreToolRuns(runs.map((run) => ({ ...run, subject: 'old ID' })))
  const document = start('read_file', 'document', { slackFile: 'F0ATLAS0002', workspace })
  finish(document, { path: '/mock/saved.pdf', slack: { name: 'Launch Plan.pdf' } })
  assert({
    given: 'a verified name and an older snapshot with raw subjects',
    should: 'prefer original filenames and retain the saved path for inspection',
    actual: [
      batch.subject,
      restored?.[0]?.subject,
      restored?.[2]?.subject,
      document.subject,
      toolFilePath(document.tool, document.input, document.output, '/mock'),
    ],
    expected: [
      '2 images · Final.png',
      '#atlas',
      '2 images · Final.png',
      'Launch Plan.pdf',
      { absolute: '/mock/saved.pdf', label: 'Launch Plan.pdf' },
    ],
  })
})

test('Slack DM subjects from retained tool history use exact identities', () => {
  function dm(id: string, channelName?: string) {
    const call = { toolName: 'slack_read_dm', toolCallId: 'dm' }
    const value = {
      conversationType: 'dm',
      ...(channelName ? { channelName } : {}),
      messages: [
        { userId: 'U0SELF00001', author: 'John Roe', replies: [{ userId: 'U0JANE00001', author: 'Jane Doe' }] },
      ],
    }
    return toolRunsFromMessages([
      { role: 'assistant', content: [{ ...call, type: 'tool-call', input: { dm: id } }] },
      { role: 'tool', content: [{ ...call, type: 'tool-result', output: { type: 'json', value } }] },
    ])[0]?.subject
  }
  assert({
    given: 'a group label, a user ID, and an unknown conversation whose first message is mine',
    should: 'list participants without repeating DM and never guess from the first sender',
    actual: [dm('G0ATLAS0001', 'DM with Jane Doe, Pat Doe'), dm('U0JANE00001'), dm('D0OTHER0001')],
    expected: ['Jane Doe, Pat Doe', 'Jane Doe', 'D0OTHER0001'],
  })
})

test('web search batches show the query count and subject even when a filter comes first', () => {
  const runs: ToolRun[] = []
  const call = { toolName: 'web_search', toolCallId: 'search' }
  const input = { recency: 'day', query: ['Atlas launch', 'Widget launch'] }
  const output = { success: false, code: 'rate_limited', error: 'Try again later.' }
  recordToolExecution(runs, 1, { ...call, type: 'tool-execution-start', phase: 'running', started: 100, input })
  const live = recordToolExecution(runs, 1, { ...call, type: 'tool-execution-end', finished: 200, output })
  const [restored] = toolRunsFromMessages([
    { role: 'assistant', content: [{ ...call, type: 'tool-call', input }] },
    { role: 'tool', content: [{ ...call, type: 'tool-result', output: { type: 'json', value: output } }] },
  ])
  assert({
    given: 'a rate-limited search in a live and resumed chat',
    should: 'identify the batch and show a failure in both places',
    actual: [live, restored].map((run) => [run?.subject, run?.status]),
    expected: [
      ['2 queries · Atlas launch', 'error'],
      ['2 queries · Atlas launch', 'error'],
    ],
  })
})

test('a refused read is a failure during the turn and when restored from earlier versions', () => {
  const error = refusalMessage('read_file')
  const runs: ToolRun[] = []
  const event = { toolName: 'read_file', toolCallId: 'third' }
  const failed = recordToolExecution(runs, 1, {
    ...event,
    type: 'tool-execution-end',
    finished: 100,
    output: { success: false, error },
  })
  const legacy = restoreToolRuns([{ ...failed, status: 'success', output: error }])
  const history = toolRunsFromMessages([
    { role: 'assistant', content: [{ ...event, type: 'tool-call', input: { path: 'Atlas.png' } }] },
    { role: 'tool', content: [{ ...event, type: 'tool-result', output: { type: 'json', value: error } }] },
  ])
  const batch = recordToolExecution(runs, 1, {
    type: 'tool-execution-start',
    toolName: 'read_image',
    toolCallId: 'compare',
    phase: 'running',
    started: 200,
    input: { images: [{ path: '/mock/Atlas.png' }, { path: '/mock/Update.png' }] },
  })
  const slackBatch = recordToolExecution(runs, 1, {
    type: 'tool-execution-start',
    toolName: 'read_image',
    toolCallId: 'slack-charts',
    phase: 'running',
    started: 210,
    input: {
      images: [
        { slackFile: 'F0ATLAS0001', workspace: 'https://atlas.slack.com' },
        { slackFile: 'F0ATLAS0002', workspace: 'https://atlas.slack.com' },
      ],
    },
  })
  assert({
    given:
      'a structured refusal, an old successful status with the same refusal, and local and Slack image comparisons',
    should: 'mark every refusal as failed and show the batch size and first image on each comparison',
    actual: [failed.status, legacy?.[0]?.status, history[0]?.status, batch.subject, slackBatch.subject],
    expected: ['error', 'error', 'error', '2 images · Atlas.png', '2 images · F0ATLAS0001'],
  })
})

test('a failed Ghostwriter call keeps the last attempted model and effort after reload', () => {
  const writerModel = { model: 'gemini-4-neon', effort: 'high' } as const
  const runs: ToolRun[] = [
    { tool: 'me_voice', callId: 'draft', at: 1, started: 100, lines: [], status: null, writerModel },
  ]
  const run = recordToolExecution(runs, 1, {
    type: 'tool-execution-end',
    toolName: 'me_voice',
    toolCallId: 'draft',
    finished: 200,
    output: { success: false, error: 'Output limit reached.' },
  })
  assert({
    given: 'a failed draft without a result model',
    should: 'keep the reported identity in the thread and in recovery',
    actual: [run.writerModel, restoreToolRuns(runs)?.[0]?.writerModel],
    expected: [writerModel, writerModel],
  })
})

test('Concurrent calls of the same tool retain their own parameters, results, and failures', () => {
  const runs: ToolRun[] = []
  recordToolExecution(runs, 1, {
    type: 'tool-execution-start',
    phase: 'preparing',
    toolName: 'me_voice',
    toolCallId: 'first',
    started: 1000,
  })
  recordToolExecution(runs, 1, {
    type: 'tool-execution-start',
    phase: 'running',
    toolName: 'me_voice',
    toolCallId: 'first',
    started: 2000,
    input: {
      action: 'draft',
      meaning: 'Draft one.',
      context: 'A familiar colleague.',
      nested: { apiKey: 'synthetic-secret' },
    },
  })
  recordToolExecution(runs, 1, {
    type: 'tool-execution-start',
    phase: 'running',
    toolName: 'me_voice',
    toolCallId: 'second',
    started: 3000,
    input: { meaning: 'Draft two.' },
  })
  recordToolExecution(runs, 1, {
    type: 'tool-execution-end',
    toolName: 'me_voice',
    toolCallId: 'second',
    finished: 4000,
    error: 'Timed out',
  })
  recordToolExecution(runs, 1, {
    type: 'tool-execution-end',
    toolName: 'me_voice',
    toolCallId: 'first',
    finished: 5000,
    output: { success: true, draft: 'Ready.' },
  })
  const restored = restoreToolRuns(JSON.parse(JSON.stringify(runs)))!
  assert({
    given: 'overlapping calls that finish in reverse order',
    should: 'retain the complete inspectable input and correlate results by call ID through recovery',
    actual: restored.map(({ callId, input, output, error, started, finished, status, subject }) => ({
      callId,
      input,
      output,
      error,
      started,
      finished,
      status,
      subject,
    })),
    expected: [
      {
        callId: 'first',
        input: {
          action: 'draft',
          meaning: 'Draft one.',
          context: 'A familiar colleague.',
          nested: { apiKey: '[redacted]' },
        },
        output: { success: true, draft: 'Ready.' },
        error: undefined,
        started: 1000,
        finished: 5000,
        status: 'success',
        subject: 'Draft one.',
      },
      {
        callId: 'second',
        input: { meaning: 'Draft two.' },
        output: undefined,
        error: 'Timed out',
        started: 3000,
        finished: 4000,
        status: 'error',
        subject: 'Draft two.',
      },
    ],
  })
})

test('Older recovery history supplies input and output without inventing timing', () => {
  const messages: ModelMessage[] = [
    { role: 'user', content: 'Draft an update.' },
    {
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId: 'first', toolName: 'me_voice', input: { meaning: 'Ready.' } }],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'first',
          toolName: 'me_voice',
          output: { type: 'json', value: { success: true, draft: 'Ready.' } },
        },
      ],
    },
    { role: 'assistant', content: 'Ready.' },
    { role: 'user', content: 'Revise it.' },
    {
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId: 'second', toolName: 'me_voice', input: { meaning: 'Almost ready.' } }],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'second',
          toolName: 'me_voice',
          output: { type: 'json', value: { success: false, error: 'Model unavailable' } },
        },
      ],
    },
  ]
  const runs = toolRunsFromMessages(messages)
  const unfinished = toolRunsFromMessages(messages.slice(0, 2))
  assert({
    given: 'a retained call without a completion result',
    should: 'keep its input without claiming successful execution',
    actual: [unfinished[0].status, Boolean(unfinished[0].error), unfinished[0].input],
    expected: ['error', true, { meaning: 'Ready.' }],
  })
  assert({
    given: 'a pre-existing recovery snapshot with full provider history',
    should: 'attach each exchange to the right reply and retain failure outcomes',
    actual: runs.map(({ at, input, output, status, finished }) => ({ at, input, output, status, finished })),
    expected: [
      {
        at: 1,
        input: { meaning: 'Ready.' },
        output: { success: true, draft: 'Ready.' },
        status: 'success',
        finished: undefined,
      },
      {
        at: 3,
        input: { meaning: 'Almost ready.' },
        output: { success: false, error: 'Model unavailable' },
        status: 'error',
        finished: undefined,
      },
    ],
  })
})

test('Recovery marks an unfinished tool as interrupted', () => {
  const restored = restoreToolRuns([
    { tool: 'me_voice', callId: 'first', at: 1, started: 1000, lines: [], status: null, input: { meaning: 'Ready.' } },
  ])!
  assert({
    given: 'a service restart during a tool call',
    should: 'keep the input and stop the running indicator without claiming success',
    actual: [restored[0].status, Boolean(restored[0].error), restored[0].input],
    expected: ['error', true, { meaning: 'Ready.' }],
  })
})

test("A Google tool's run carries the account its result reports", () => {
  /** A call's [account, subject] once it has ended. */
  const ended = (tool: string, input: unknown, output: unknown) => {
    const runs: ToolRun[] = []
    recordToolExecution(runs, 1, {
      type: 'tool-execution-start',
      phase: 'running',
      toolName: tool,
      toolCallId: 'c',
      started: 1,
      input,
    })
    recordToolExecution(runs, 1, { type: 'tool-execution-end', toolName: tool, toolCallId: 'c', finished: 2, output })
    return [runs[0]!.account, runs[0]!.subject]
  }

  assert({
    given: 'a file read that named no account, once the result says which account opened it',
    should: 'keep the account beside the subject the call already had',
    actual: ended(
      'google_read',
      { target: 'https://docs.google.com/document/d/abc/edit' },
      { success: true, account: 'jane@atlas.example' },
    ),
    expected: ['jane@atlas.example', 'docs.google.com/document/d/abc/edit'],
  })

  assert({
    given: 'a call whose subject only names its account by a part of it, and an inbox listing over two mailboxes',
    should: 'let the full address stand alone, and say how many accounts a listing covered',
    actual: [
      ended('google_email_draft_new', { account: 'atlas', body: 'Hello Jane' }, { account: 'jane@atlas.example' }),
      ended(
        'google_email_inbox_view',
        { label: 'INBOX' },
        { accounts: [{ account: 'jane@atlas.example' }, { account: 'jane@example.com' }] },
      ),
    ],
    expected: [
      ['jane@atlas.example', undefined],
      ['2 accounts', 'INBOX'],
    ],
  })

  assert({
    given: 'a failed Google call, and another tool whose result happens to carry accounts',
    should: 'name no account and leave both subjects as the call gave them',
    actual: [
      ended('google_read', { target: 'abc' }, { success: false, error: 'not found' }),
      ended('calendar_schedule', { request: 'Lunch Friday' }, { accounts: ['jane@atlas.example', 'jane@example.com'] }),
    ],
    expected: [
      [undefined, 'abc'],
      [undefined, 'Lunch Friday'],
    ],
  })

  const history: ModelMessage[] = [
    { role: 'user', content: 'Read the plan' },
    {
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId: 'c', toolName: 'google_read', input: { target: 'abc' } }],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'c',
          toolName: 'google_read',
          output: { type: 'json', value: { success: true, account: 'jane@atlas.example' } },
        },
      ],
    },
  ]
  const rebuilt = toolRunsFromMessages(history)
  assert({
    given: 'an older snapshot that only kept the provider history, and a run saved and read back',
    should: 'name the account on the rebuilt run, and keep it through a restart',
    actual: [
      rebuilt.map((run) => [run.account, run.subject]),
      restoreToolRuns(JSON.parse(JSON.stringify(rebuilt)))?.map((run) => run.account),
    ],
    expected: [[['jane@atlas.example', 'abc']], ['jane@atlas.example']],
  })
})
