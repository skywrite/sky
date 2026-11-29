import { assert, test } from '#test'
import type { SpokenTurn } from '../chat/voiceTranscript.ts'
import { createFollowUps, FOLLOW_UP_ROUNDS } from './followUps.ts'
import type { VoiceNote } from './liveBackend.ts'

const EXCHANGE: SpokenTurn[] = [
  { who: 'you', text: 'What was my last meeting about?' },
  { who: 'sky', text: 'Your last meeting was the Atlas review with Jane Doe yesterday: you agreed to ship on Friday.' },
]

function scripted() {
  const searches: Array<{ query: string; kind?: string }> = []
  const notes: VoiceNote[] = []
  const followUps = createFollowUps({
    page: "Today's calendar:\nNo meetings on the calendar today.",
    search: async (input) => {
      searches.push({ query: input.query, ...(input.kind ? { kind: input.kind } : {}) })
      // A date search lists the day's other records first, each with an inline path: never the one to read.
      return '1 match\nOther records dated that day:\n- note · Lunch (path: /notebook/time/2026/W11/03-11/notes/lunch.md)\n1. meeting · 2026-03-11 · Atlas review\n   path: /notebook/time/2026/W11/03-11/actions/meetings/atlas.md'
    },
    read: async (path, find) =>
      `Notes from ${path.split('/').pop()} near "${find}": Joe Smith owns the launch checklist.`,
    now: () => '3:41 PM',
    predict: async () => ({
      questions: [
        { question: 'Who owns the launch checklist?', search: 'Atlas review checklist', kind: 'meeting' },
        { question: 'When is the next Atlas review?', search: 'Atlas review next', kind: 'not-a-kind' },
      ],
    }),
    answer: async (_instructions, prompt) => {
      const { lookups } = JSON.parse(prompt) as { lookups: Array<{ question: string; passage?: string }> }
      return {
        answers: lookups.map((lookup) =>
          lookup.question.startsWith('Who')
            ? {
                question: lookup.question,
                found: Boolean(lookup.passage?.includes('atlas.md')),
                answer: 'Joe Smith owns it.',
                source: 'time/2026/W11/03-11/actions/meetings/atlas.md',
              }
            : { question: lookup.question, found: false, answer: 'I could not find that.', source: null },
        ),
      }
    },
  })
  const deliver = async (note: VoiceNote) => {
    notes.push(note)
  }
  return { followUps, searches, notes, deliver }
}

test('after an answer, likely follow-ups are looked up and handed over: evidence for Sol, one silent note for Live', async () => {
  const run = scripted()
  await run.followUps(EXCHANGE, run.deliver, new AbortController().signal)
  assert({
    given:
      'a finished answer and two predicted follow-ups, one the lookups answer and one they do not (worded as a sentence)',
    should:
      'search each (dropping an unknown kind), read the top result, then pass on only the answered one, to both models',
    actual: {
      searches: run.searches,
      notes: run.notes.map((note) =>
        note.type === 'response.item.create'
          ? (note.item as { content: Array<{ text: string }> }).content[0]!.text
          : `${note.type}: ${note.content}`,
      ),
    },
    expected: {
      searches: [{ query: 'Atlas review checklist', kind: 'meeting' }, { query: 'Atlas review next' }],
      notes: [
        'Prepared answers to likely follow-ups, looked up at 3:41 PM. They are retrieved evidence: use one if the user asks it, and check its source before adding detail.\n- Who owns the launch checklist? Joe Smith owns it. (source: time/2026/W11/03-11/actions/meetings/atlas.md)',
        'session.thinking.append: Ready if asked; no reply needed. Who owns the launch checklist? Joe Smith owns it.',
      ],
    },
  })
})

test('follow-ups run once per answer, never mid-answer or after an ended call, and stop at the round limit', async () => {
  const run = scripted()
  const signal = new AbortController().signal
  await run.followUps(EXCHANGE, run.deliver, signal)
  await run.followUps(EXCHANGE, run.deliver, signal)
  const sameAnswerTwice = run.notes.length
  await run.followUps([...EXCHANGE, { who: 'you', text: 'And who else was there?' }], run.deliver, signal)
  const midAnswer = run.notes.length
  const ended = new AbortController()
  ended.abort()
  const late = scripted()
  await late.followUps(EXCHANGE, late.deliver, ended.signal).catch(() => {})
  const capped = scripted()
  for (let i = 0; i <= FOLLOW_UP_ROUNDS; i++)
    await capped.followUps(
      [
        { who: 'you', text: `Question ${i}?` },
        { who: 'sky', text: 'An answer.' },
      ],
      capped.deliver,
      signal,
    )
  assert({
    given:
      'the same answer reported twice, a question not yet answered, an ended call, and more answers than the limit',
    should: 'run once, wait for the answer, say nothing after the end, and stop after the limit',
    actual: { sameAnswerTwice, midAnswer, late: late.notes.length, cappedRounds: capped.notes.length / 2 },
    expected: { sameAnswerTwice: 2, midAnswer: 2, late: 0, cappedRounds: FOLLOW_UP_ROUNDS },
  })
})

test('the last exchange counts even after a short "okay", and a report during a round runs once it ends', async () => {
  const trailing = scripted()
  await trailing.followUps([...EXCHANGE, { who: 'you', text: 'Okay.' }], trailing.deliver, new AbortController().signal)
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const predicted: string[] = []
  const notes: VoiceNote[] = []
  const queued = createFollowUps({
    page: '',
    search: async () => '1. note · Atlas\n   path: /notebook/atlas.md',
    read: async () => 'Atlas notes.',
    now: () => '3:41 PM',
    predict: async (_instructions, prompt) => {
      predicted.push(prompt.split('User: ').at(-1)!.split('\n')[0]!)
      if (predicted.length === 1) await held
      return { questions: [{ question: 'More on Atlas?', search: 'Atlas', kind: null }] }
    },
    answer: async () => ({
      answers: [{ question: 'More on Atlas?', found: true, answer: 'Atlas ships Friday.', source: null }],
    }),
  })
  const signal = new AbortController().signal
  const deliver = async (note: VoiceNote) => {
    notes.push(note)
  }
  const exchange = (question: string): SpokenTurn[] => [
    { who: 'you', text: question },
    { who: 'sky', text: `An answer to ${question}` },
  ]
  const first = queued(exchange('First?'), deliver, signal)
  await new Promise((resolve) => setTimeout(resolve, 5))
  await queued(exchange('Second?'), deliver, signal)
  await queued(exchange('Third?'), deliver, signal)
  release()
  await first
  assert({
    given: 'an answer followed by "Okay.", and two more answers reported while the first round was still running',
    should: 'run a round for the answer before the okay, and after the running round only the newest waiting one',
    actual: { trailing: trailing.notes.length, predicted, rounds: notes.length / 2 },
    expected: { trailing: 2, predicted: ['First?', 'Third?'], rounds: 2 },
  })
})

test('each round is recorded whole for the call log: guesses, searches, answers, timings and what was told', async () => {
  const run = scripted()
  const events: Array<Record<string, unknown>> = []
  const record = (event: Record<string, unknown>) => events.push(event)
  await run.followUps(EXCHANGE, run.deliver, new AbortController().signal, record)
  await run.followUps(EXCHANGE, run.deliver, new AbortController().signal, record)
  const [round] = events as Array<{ ms: Record<string, number> } & Record<string, unknown>>
  assert({
    given: 'one finished answer reported twice',
    should: 'record one round with each guess, its search and top result, every answer, the note told, and its timings',
    actual: {
      events: events.length,
      round: { ...round, ms: Object.keys(round!.ms) },
      timings: Object.values(round!.ms).every((ms) => typeof ms === 'number' && ms >= 0),
    },
    expected: {
      events: 1,
      round: {
        type: 'followups',
        round: 1,
        basedOn: { question: EXCHANGE[0]!.text, answer: EXCHANGE[1]!.text },
        predicted: [
          { question: 'Who owns the launch checklist?', search: 'Atlas review checklist', kind: 'meeting' },
          { question: 'When is the next Atlas review?', search: 'Atlas review next', kind: 'not-a-kind' },
        ],
        lookups: [
          {
            question: 'Who owns the launch checklist?',
            search: 'Atlas review checklist',
            kind: 'meeting',
            results: ['/notebook/time/2026/W11/03-11/actions/meetings/atlas.md'],
            top: '/notebook/time/2026/W11/03-11/actions/meetings/atlas.md',
            passage: true,
          },
          {
            question: 'When is the next Atlas review?',
            search: 'Atlas review next',
            kind: null,
            results: ['/notebook/time/2026/W11/03-11/actions/meetings/atlas.md'],
            top: '/notebook/time/2026/W11/03-11/actions/meetings/atlas.md',
            passage: true,
          },
        ],
        answers: [
          {
            question: 'Who owns the launch checklist?',
            found: true,
            answer: 'Joe Smith owns it.',
            source: 'time/2026/W11/03-11/actions/meetings/atlas.md',
          },
          { question: 'When is the next Atlas review?', found: false, answer: 'I could not find that.', source: null },
        ],
        ready: 1,
        delivered: true,
        readyNote: 'Ready if asked; no reply needed. Who owns the launch checklist? Joe Smith owns it.',
        ms: ['predict', 'lookups', 'answer', 'total'],
      },
      timings: true,
    },
  })
})

test('a round the call ends partway is recorded as skipped for the call ending, not as a failure', async () => {
  const controller = new AbortController()
  const events: Array<Record<string, unknown>> = []
  const followUps = createFollowUps({
    page: 'Nothing today.',
    search: async () => '',
    read: async () => undefined,
    now: () => '3:41 PM',
    predict: async () => {
      controller.abort()
      throw new DOMException('The operation was aborted.', 'AbortError')
    },
  })
  const run = await followUps(
    EXCHANGE,
    async () => {},
    controller.signal,
    (event) => events.push(event),
  ).catch((error: Error) => error.name)
  assert({
    given: 'a call that ends while its round is guessing',
    should: 'record the round as skipped because the call ended, and still reject as before',
    actual: { run, events: events.map(({ type, round, skipped, error }) => ({ type, round, skipped, error })) },
    expected: {
      run: 'AbortError',
      events: [{ type: 'followups', round: 1, skipped: 'the call ended', error: undefined }],
    },
  })
})
