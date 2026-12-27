import { createSecret } from '#lib/secrets/marshal.ts'
import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { decisionModel } from '#shared/ai/decisions.ts'
import type { AIUsageRecord } from '#shared/ai/usageLog.ts'
import type { ConversationMessage } from '#shared/models/Chat/type.d.ts'
import { assert, test } from '#test'
import { contextPreflight } from './preflight.ts'

function judge(noul: number) {
  const bodies: Record<string, unknown>[] = []
  const fetchFn = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    bodies.push(body)
    const question = Object.keys(body.questions as object)[0]!
    const answer = {
      model: 'jev-1.13.0',
      answers: { [question]: { type: 'noul', noul } },
      usage: { input_tokens: 80, output_tokens: 0 },
    }
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  let tick = 0
  const model = decisionModel('default', {
    secrets: new TestSecretsProvider({ 'typesafe/main': createSecret('tsk-test') }),
    fetch: fetchFn,
  })
  // The usage record goes to this sink, never to the real usage log.
  const records: AIUsageRecord[] = []
  return {
    bodies,
    records,
    preflight: contextPreflight(model, { now: () => (tick += 45), sink: (r) => void records.push(r) }),
  }
}

const RECENT: ConversationMessage[] = [
  { role: 'user', content: 'What did the Atlas meeting decide?' },
  { role: 'assistant', content: 'x'.repeat(900) },
  { role: 'user', content: 'Who owns the follow-up?' },
  { role: 'assistant', content: 'Jane Doe owns it.' },
]

test('the preflight sends the message with the recent turns trimmed, and reads a low probability as a skip', async () => {
  const low = judge(0.04)
  const verdict = await low.preflight('Make that shorter.', RECENT, { assembled: false })
  const state = low.bodies[0]?.state as { message: string; recent_turns: { who: string; said: string }[] }
  assert({
    given: 'a message with four recent turns, one of them long, and a judge at 4%',
    should: 'send the message and the turns as person/sky with each trimmed, and skip with the timing',
    actual: {
      message: state.message,
      who: state.recent_turns.map((turn) => turn.who),
      trimmed: state.recent_turns.map((turn) => turn.said.length),
      question: Object.keys((low.bodies[0]?.questions as object) ?? {}),
      verdict,
      recorded: low.records.map((r) => [r.provider, r.model, r.input]),
    },
    expected: {
      message: 'Make that shorter.',
      who: ['person', 'sky', 'person', 'sky'],
      trimmed: [34, 705, 23, 17],
      question: ['needs_notebook'],
      verdict: { needsNotebook: 0.04, skipped: true, question: 'needs_notebook', model: 'jev-1.13.0', ms: 45 },
      recorded: [['typesafe', 'jev-1.13.0', 80]],
    },
  })
})

test('long recent replies keep both the opening topic and closing proposal without trailing Sources lists', async () => {
  const check = judge(0.85)
  const opening = 'Summary of the attached Atlas proposal draft.'
  const proposal = "Want me to pull yesterday's Atlas meeting notes from your notebook to check the dates?"
  const sources = Array.from({ length: 12 }, (_, i) => `- https://example.com/reference-${i + 1}`).join('\n')
  const recent: ConversationMessage[] = [
    { role: 'user', content: 'Review this draft.' },
    {
      role: 'assistant',
      content: `${opening}\n\n${'Detail sentence about the rollout scope. '.repeat(25)}\n\n${proposal}\n\nSources:\n${sources}`,
    },
  ]
  await check.preflight('Yes, go ahead.', recent, { assembled: false })
  const state = check.bodies[0]?.state as { recent_turns: { who: string; said: string }[] }
  const excerpt = state.recent_turns[1]?.said ?? ''
  assert({
    given: 'a long assistant reply ending in a proposal followed by a trailing Sources list',
    should: 'retain both the opening topic and the closing proposal while keeping the excerpt bounded',
    actual: {
      hasOpening: excerpt.startsWith(opening),
      hasProposal: excerpt.endsWith(proposal),
      hasEllipsis: excerpt.includes('\n...\n'),
      hasSources: excerpt.includes('https://example.com/reference-'),
      bounded: excerpt.length <= 705,
    },
    expected: {
      hasOpening: true,
      hasProposal: true,
      hasEllipsis: true,
      hasSources: false,
      bounded: true,
    },
  })
})

test('the preflight skips below 20% before a reading and below 30% once context is available', async () => {
  const probabilities = [0.19, 0.2, 0.27, 0.29, 0.3, 0.91]
  const skips = (assembled: boolean) =>
    Promise.all(
      probabilities.map(async (probability) => {
        const verdict = await judge(probability).preflight('Shorten the Atlas outline.', RECENT, { assembled })
        return verdict?.skipped
      }),
    )
  assert({
    given: 'the same probabilities before and after a notebook reading, including both boundaries',
    should: 'reuse existing context below 30% while keeping the first-reading threshold at 20%',
    actual: [await skips(false), await skips(true)],
    expected: [
      [true, false, false, false, false, false],
      [true, true, true, true, false, false],
    ],
  })
})

test('after a reading, the preflight asks whether the message needs anything more', async () => {
  const before = judge(0.5)
  const after = judge(0.07)
  await before.preflight('What did the Atlas meeting decide?', [], { assembled: false })
  const verdict = await after.preflight('Yep, draft it.', RECENT, { assembled: true })
  const questionOf = (body: Record<string, unknown> | undefined) => {
    const questions = (body?.questions ?? {}) as Record<string, { instructions: string }>
    const [name] = Object.keys(questions)
    return [name, questions[name]?.instructions.includes('additional notebook records beyond')]
  }
  assert({
    given: 'a first turn with nothing assembled, then a follow-up after the notebook was read',
    should:
      'ask whether the notebook is needed at all, then whether anything more is needed, and say which on the verdict',
    actual: [questionOf(before.bodies[0]), questionOf(after.bodies[0]), verdict],
    expected: [
      ['needs_notebook', false],
      ['needs_more', true],
      { needsNotebook: 0.07, skipped: true, question: 'needs_more', model: 'jev-1.13.0', ms: 45 },
    ],
  })
})

test('the preflight includes task resources without treating clipped conversation as the full history', async () => {
  const check = judge(0.05)
  const task = {
    title: 'Collect example documents',
    outcome: 'Checked files and an updated checklist.',
    status: 'paused',
    note: 'Continue after the receipt is available.',
    nextSteps: ['Inspect the receipt', 'Update the checklist'],
    resources: [{ label: 'Collected files', location: '/mock/Desktop/Atlas/Downloaded' }],
  }
  await check.preflight('Continue; the receipt is in the folder.', RECENT, { assembled: true, task })
  const state = check.bodies[0]?.state as Record<string, unknown>
  assert({
    given: 'an active task whose known folder and pending actions are absent from the recent excerpts',
    should: 'provide that task separately to the retrieval judge',
    actual: state.task_context,
    expected: task,
  })
})
