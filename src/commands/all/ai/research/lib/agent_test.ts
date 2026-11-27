import { jsonSchema, simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { assert, test } from '#test'
import { runSourceAgent } from './agent.ts'

const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
}

function step(parts: unknown[], unified: 'tool-calls' | 'stop') {
  return {
    // The provider stream is synthetic; the real SDK runs the loop.
    stream: simulateReadableStream<any>({
      chunks: [
        { type: 'stream-start', warnings: [] },
        ...parts,
        { type: 'finish', finishReason: { unified, raw: undefined }, usage: USAGE },
      ],
    }),
  }
}

const options = { instructions: ['Research rules.'], tools: {}, mission: 'Research question: Who is Jane Doe?' }

test('a research agent stopped mid-report says it was stopped', async () => {
  const controller = new AbortController()
  let providerSignal: AbortSignal | undefined
  const model = new MockLanguageModelV3({
    doStream: async ({ abortSignal }) => {
      providerSignal = abortSignal
      return {
        stream: new ReadableStream({
          start(stream) {
            stream.enqueue({ type: 'stream-start', warnings: [] })
            stream.enqueue({ type: 'text-start', id: 'report' })
            stream.enqueue({ type: 'text-delta', id: 'report', delta: 'Jane Doe is' })
            abortSignal?.addEventListener('abort', () => stream.error(abortSignal.reason), { once: true })
          },
        }),
      }
    },
  })
  const run = await runSourceAgent({
    ...options,
    model: { model, maxRetries: 0 },
    maxSteps: 6,
    signal: controller.signal,
    onEvent: (event) => {
      if (event.type === 'text-delta') controller.abort()
    },
  })
  assert({
    given: 'the caller stops the run while the agent is writing its report',
    should: 'end the provider stream and mark the partial text stopped, never as a finished report',
    actual: { aborted: providerSignal?.aborted, stopped: run.stopped, text: run.text },
    expected: { aborted: true, stopped: true, text: 'Jane Doe is\n\n*Response stopped.*' },
  })
})

test('a research agent at its step cap is cut short and still writes its report', async () => {
  const model = new MockLanguageModelV3({
    doStream: [
      step([{ type: 'tool-call', toolCallId: 'c1', toolName: 'probe', input: '{}' }], 'tool-calls'),
      step(
        [
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: 'Found one meeting; the rest is unsearched.' },
          { type: 'text-end', id: 't' },
        ],
        'stop',
      ),
    ],
  })
  const run = await runSourceAgent({
    ...options,
    model: { model, maxRetries: 0 },
    maxSteps: 1,
    tools: {
      probe: {
        inputSchema: jsonSchema({ type: 'object', properties: {} }),
        execute: async () => ({ matched: 1 }),
      },
    },
  })
  assert({
    given: 'an agent that spends its only tool step',
    should: 'report what the closing step wrote, marked cut short at the step cap',
    actual: run,
    expected: { text: 'Found one meeting; the rest is unsearched.', stopped: false, cutShort: 'steps' },
  })
})
