import { spyOn } from 'bun:test'
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import * as models from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { supervise } from './loop.ts'

function step(id: string, toolName: string, input: unknown) {
  return {
    stream: simulateReadableStream<LanguageModelV4StreamPart>({
      chunks: [
        { type: 'stream-start', warnings: [] },
        { type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) },
        {
          type: 'finish',
          finishReason: { unified: 'tool-calls', raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
        },
      ],
    }),
  }
}

test('The maintenance supervisor must observe a diagnosis and a verified repair in separate steps', async () => {
  for (const verified of [true, false]) {
    const delegate = 'delegate_to_terminal_agent'
    const repair = { mode: 'repair', objective: 'Restore the missing tool.' }
    const model = new MockLanguageModelV4({
      doStream: [
        step('a', delegate, repair),
        step('b', 'inspect_update', {}),
        step('c', delegate, repair),
        step('d', delegate, { mode: 'inspect', objective: 'Identify the missing tool.' }),
        step('e', 'request_update_retry', { summary: 'Premature.' }),
        step('f', delegate, { ...repair, context: 'The missing tool was identified.' }),
        step('g', 'request_update_retry', { summary: 'Ready for retry.' }),
        step('h', 'ask_owner', { summary: 'Verification incomplete.' }),
      ],
    })
    const select = spyOn(models, 'aiModel').mockReturnValue({ model })
    const actions: string[] = []
    try {
      const result = await supervise({
        identity: { name: 'Atlas', role: 'Writer' },
        signal: new AbortController().signal,
        inspect: async () => {
          actions.push('status')
          return { message: 'The local tool is missing.' }
        },
        delegate: async ({ mode }) => {
          actions.push(mode)
          return {
            outcome: 'completed',
            report: 'Checked.',
            evidence: ['Inspected the installed tools.'],
            changes: [],
            checks: mode === 'inspect' || verified ? ['Checked the version.'] : [],
            outstanding: [],
          }
        },
      })
      const prompts = model.doStreamCalls.map((call) => JSON.stringify(call.prompt))
      assert({
        given: verified ? 'successful checks' : 'a success claim with no checks',
        should: 'reason from observed evidence, refuse shortcuts and stop after the decision',
        actual: [
          select.mock.calls.map(([role]) => role),
          actions,
          prompts[0]?.includes('The local tool is missing.'),
          prompts[2]?.includes('The local tool is missing.'),
          result.action,
          prompts.length,
        ],
        expected: [
          ['reasoning'],
          ['status', 'inspect', 'repair'],
          false,
          true,
          verified ? 'retry' : 'owner',
          verified ? 7 : 8,
        ],
      })
    } finally {
      select.mockRestore()
    }
  }
})
