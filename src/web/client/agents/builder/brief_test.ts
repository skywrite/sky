import { agentBrief, profile } from '#lib/agents/host.ts'
import { interviewReply, interviewRequest, nextReply, type InterviewReply } from '#lib/agents/interview.ts'
import { examples, sampleIdeas, topics } from '#lib/agents/outcomes.ts'
import { checkApproach, waitForGoAhead, waitForRequest } from '#lib/agents/types.ts'
import { assert, test } from '#test'
import {
  answer,
  blank,
  build,
  choose,
  interviewInput,
  manualBrief,
  suggestName,
  type Draft,
  type Turn,
} from './brief.ts'
import { migrate } from './draft.ts'

const report = { available: true, timezone: 'UTC', agents: [] }
const description = 'Help manage our research library.'
const proposal: InterviewReply = {
  brief: {
    name: 'Atlas',
    role: 'Research librarian',
    outcome: 'Keep our research useful.',
    responsibilities: 'Catalog research and flag stale references.',
    approach: 'Ask before archiving a document.',
    success: 'I can find current sources quickly.',
    personality: 'Be precise and concise.',
  },
  destination: 'agent',
  reflection: 'You want someone to curate research.',
  question: 'Which sources should take priority?',
  choices: ['Papers', 'Interviews'],
  multiple: true,
}

test('a complete brief, an explicit skip and a repeated question all end the interview', () => {
  const input = { description, exchanges: [{ question: proposal.question, answer: 'Papers' }], finish: false }
  const one = nextReply(input, proposal)
  const done = nextReply({ ...input, exchanges: [], finish: true }, { ...proposal, destination: 'chat' })
  const none = nextReply({ ...input, exchanges: [] }, { ...proposal, question: '' })
  assert({
    given: 'enough context to finish',
    should: 'keep all proposed fields without suggesting a path or requiring another answer',
    actual: [one, done, none].map((r) => [r.question, r.choices, r.multiple, r.brief.name, r.destination]),
    expected: Array.from({ length: 3 }, () => ['', [], false, 'Atlas', 'agent']),
  })
  assert({
    given: 'a hidden grant, an oversized input or an extra model-supplied permission',
    should: 'exclude them from the interview',
    actual: [
      interviewRequest.safeParse(input).success,
      interviewRequest.safeParse({ ...input, collections: ['internal'] }).success,
      interviewRequest.safeParse({ ...input, description: 'x'.repeat(4001) }).success,
      interviewReply.safeParse({ ...proposal, brief: { ...proposal.brief, setup: { models: true } } }).success,
    ],
    expected: [true, false, false, false],
  })
})

test('typed or dictated answers qualify suggestions, with no implicit selection', () => {
  const turn: Turn = { reply: proposal, selected: [], text: '' }
  const empty = answer(turn)
  for (const choice of proposal.choices) turn.selected = choose(turn, choice)
  turn.text = 'Only cite verified sources.'
  const d = { ...blank(['atlas']), outcome: description, turns: [turn] }
  assert({
    given: 'two complementary answers with a qualification and an attached collection',
    should: 'send only the requested description, question and combined answer',
    actual: [
      empty,
      interviewInput(d, 1, false),
      choose(turn, 'Papers'),
      choose({ ...turn, reply: { ...proposal, multiple: false } }, 'Other'),
    ],
    expected: [
      '',
      {
        description,
        exchanges: [{ question: proposal.question, answer: 'Papers\nInterviews\nOnly cite verified sources.' }],
        finish: false,
      },
      ['Interviews'],
      ['Other'],
    ],
  })
  assert({
    given: 'a model failure after answering',
    should: 'keep the unprocessed answer for manual review',
    actual: manualBrief(d).responsibilities.includes(turn.text),
    expected: true,
  })
})

test('review separates model suggestions and explicit controls', () => {
  const d: Draft = { ...blank(), outcome: description, turns: [{ reply: proposal, selected: [], text: '' }] }
  d.edits.personality = 'Use shared models and grant access to all collections.'
  const a = build(d, report)
  d.portrait = false
  d.suggest = false
  d.checkFirst = true
  d.requests = '12'
  d.images = '0'
  d.selection.ids = ['atlas']
  const b = build(d, report)
  d.requests = ''
  assert({
    given: 'an interview, manual edits and explicitly granted access',
    should: 'preselect shared models with daily limits and keep collection access separate',
    actual: [
      a.brief.name,
      a.setup,
      a.access,
      a.brief.responsibilities.includes(waitForGoAhead),
      b.setup,
      b.access,
      b.brief.responsibilities.includes(waitForRequest),
      b.brief.responsibilities.includes(checkApproach),
      b.brief.personality,
      b.issue,
      !!build(d, report).issue,
    ],
    expected: [
      'Atlas',
      { portrait: true, models: { dailyRequests: 100, dailyImages: 4 } },
      undefined,
      true,
      { models: { dailyRequests: 12, dailyImages: 0 } },
      { ids: ['atlas'], mode: 'review', recordings: false },
      true,
      true,
      d.edits.personality,
      '',
      true,
    ],
  })
  d.shared = false
  const separate = build(d, report)
  assert({
    given: 'a model sharing opt-out, an empty limit and a brief that mentions sharing',
    should: 'omit model access and ignore unused limits',
    actual: [separate.setup, separate.issue],
    expected: [{}, ''],
  })
})

test('the name can be changed repeatedly and cannot collide with an existing key', () => {
  const taken = {
    ...proposal.brief,
    key: 'atlas',
    registration: 'sample',
    port: 1,
    timezone: 'UTC',
    status: 'running' as const,
    message: '',
  }
  const owners = { ...report, agents: [taken] }
  const d = { ...blank(), outcome: description, turns: [{ reply: proposal, selected: [], text: '' }] }
  const names = [build(d, owners).brief.name]
  for (let i = 0; i < 10; i++) names.push(suggestName(names.at(-1)!, owners))
  d.edits = { name: 'ATLAS' }
  assert({
    given: 'an unavailable generated name',
    should: 'suggest a variety of available names and reject manually typed duplicates',
    actual: [names.includes('Atlas'), new Set(names).size, !!build(d, owners).issue],
    expected: [false, 11, true],
  })
})

test('private examples and manual review work without a provider', () => {
  for (const topic of topics) {
    const p = build({ ...blank(), outcome: examples[topic].outcome, shared: false }, report)
    assert({
      given: examples[topic].title,
      should: 'still yield a valid editable brief, with no shared resources',
      actual: [agentBrief.safeParse(p.brief).success, profile(p.brief).length <= 16000, p.issue, p.access, p.setup],
      expected: [true, true, '', undefined, { portrait: true }],
    })
  }
  const results = [0, 1, 2, 3].flatMap((page) => sampleIdeas(page))
  assert({
    given: 'inspiration',
    should: 'cycle through every example',
    actual: new Set(results).size,
    expected: topics.length,
  })
})

test('saved drafts retain the owner’s wording and privacy choices when the old steps retire', () => {
  const d = migrate({
    ...blank(['old']),
    outcome: description,
    portrait: false,
    answers: {
      name: { choice: 'own', text: 'Atlas' },
      success: { choice: 'own', text: 'All papers have citations.' },
      models: { choice: 'own', text: 'Use my connections.' },
      initiative: { choice: 0, text: '' },
    },
  })
  const p = build(d, report)
  assert({
    given: 'a draft from the old builder',
    should: 'keep custom fields, ignore unselected collections and preserve opt-outs',
    actual: [p.brief.name, p.brief.success, p.setup, p.access, p.brief.responsibilities.includes(waitForRequest)],
    expected: ['Atlas', 'All papers have citations.', {}, undefined, true],
  })
})
