import { spyOn } from 'bun:test'
import * as path from 'node:path'
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { captureWorkstream } from '#lib/workstreams/capture.ts'
import type { CaptureRequest } from '#lib/workstreams/captureTypes.ts'
import * as models from '#shared/ai/models.ts'
import ChatContext from '#shared/models/Chat/ChatContext/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { fixture } from '../collections/fixture.ts'
import { interviewContext } from '../collections/purpose.ts'
import { CollectionStore } from '../collections/store.ts'
import { projectChatEvidence } from './projectChat.ts'

const today = new PlainDate('2031-01-18')
const signal = new AbortController().signal
const request: CaptureRequest = {
  intent: 'Launch the Beacon pilot.',
  documents: { include: [], exclude: [] },
  answers: [{ field: 'situation', question: 'What changed?', answer: 'Check the latest reply.' }],
}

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

test('project setup rechecks recent correspondence and follows up with Chat research', async () => {
  const f = await fixture()
  const store = new CollectionStore(f.owner)
  const recent = 'time/2031/W03/01-18/actions/messages/slack_Jane-to-team_Next-Steps.md'
  const background = 'library/Context.md'
  const update = 'library/Update.md'
  const evidence = 'library/Revised.md'
  const quote = 'The final offer includes the training session.'
  const events: string[] = []
  const chat = () =>
    new ChatContext({
      today,
      days: 7,
      baseDir: f.owner.base,
      fetchContext: async () => [],
      producers: {
        produceInitialQuery: async () => {
          events.push('initial')
          return { ok: true, value: { query: 'initial', paths: [path.join(f.owner.base, background)] } }
        },
        evolveQueries: async (message) => {
          events.push(message)
          return { ok: true, value: { queries: ['initial', 'latest'], changed: true } }
        },
        executeQuery: async () => ({ ok: true, value: { paths: [path.join(f.owner.base, update)] } }),
      },
    })
  try {
    for (let i = 0; i < 21; i++)
      await f.owner.put('library/Beacon-' + i + '.md', '---\ntitle: Beacon pilot ' + i + '\n---\n\nOlder plan.')
    await f.owner.put(recent, '---\ntitle: Next steps\ndate: 2031-01-18\n---\n\nNew terms for Beacon are ready.')
    await f.owner.put(background, '# Contract\n\nRevised terms.')
    await f.owner.put(update, '# Correspondence\n\nA newer offer is on file.')
    await f.owner.put(evidence, '# Offer\n\n' + quote)
    const initial = await interviewContext(store, request)
    const context = await projectChatEvidence(request, initial, chat(), signal, async (question) => {
      events.push(question)
      return { paths: [evidence, '../outside.md', 'agents/Private.md'], limited: false }
    })
    const proof = (await initial.readPaths!([evidence], 'offer', 1)).sources[0]!
    const model = new MockLanguageModelV4({
      doStream: [
        step('one', 'ai_research', { question: 'Check the revised offer.' }),
        step('two', 'propose_project', {
          title: 'Beacon pilot',
          outcome: null,
          understanding: quote,
          horizon: null,
          horizonEvidence: null,
          situationKnown: true,
          question: null,
          sourceIds: [proof.id],
          evidence: [{ id: proof.id, reason: 'Includes training.', quote }],
        }),
      ],
    })
    const resolved = spyOn(models, 'resolveProfile').mockReturnValue({ model })
    try {
      const result = await captureWorkstream(request, context, today, signal)
      const prompt = JSON.stringify(model.doStreamCalls[1]?.prompt)
      assert({
        given: 'older title matches, a current body mention and a decision in another document',
        should: 'use actual ChatContext and ChatEngine turns and only accept a quote from the original',
        actual: [
          initial.sources.some((s) => s.path === recent),
          context.sources.some((s) => s.path === background),
          context.sources.some((s) => s.path === update),
          events,
          prompt.includes(quote),
          prompt.includes('What changed?'),
          prompt.includes('Check the latest reply.'),
          result.sources.map((s) => [s.path, s.quote, s.revision]),
          model.doStreamCalls[0]!.tools?.map((t) => t.name).sort(),
        ],
        expected: [
          true,
          true,
          true,
          ['initial', 'Check the latest reply.', 'Check the revised offer.'],
          true,
          true,
          true,
          [[evidence, quote, proof.revision]],
          ['ai_research', 'propose_project'],
        ],
      })
    } finally {
      resolved.mockRestore()
    }
    const denied = { ...request, documents: { include: [], exclude: [background, recent, update] } }
    let delegated = false
    const filtered = await projectChatEvidence(
      denied,
      await interviewContext(store, denied),
      chat(),
      signal,
      async () => {
        delegated = true
        return { paths: [update], limited: false }
      },
    )
    const more = await filtered.research!('Find newer terms.')
    assert({
      given: 'the user has excluded recent material',
      should: 'honor exclusions during retrieval and avoid unfiltered delegation',
      actual: [
        delegated,
        [...filtered.sources, ...more.sources].some((s) => denied.documents.exclude.includes(s.path)),
      ],
      expected: [false, false],
    })
  } finally {
    await f.close()
  }
})
