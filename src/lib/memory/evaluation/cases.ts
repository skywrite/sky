/**
 * Synthetic transcripts and model recordings. Each recording is local to one filing or one held-out request.
 * The runner never gives an extractor a later turn, or a selector the expected answer.
 */
import type { ConversationMessage } from '#shared/models/Chat/type.d.ts'
import { MEMORY_PURPOSES, type MemoryKind, type MemoryScope } from '#shared/models/Memory/mod.ts'
import type { MemoryInterpretation } from '#shared/models/Memory/state.ts'

export type Purpose = (typeof MEMORY_PURPOSES)[number]

export interface Rule {
  key: string
  body: string
  kind?: MemoryKind
  scope?: MemoryScope
  through?: string
}

export interface Filing {
  type: 'file'
  day: number
  chat: string
  turns: ConversationMessage[]
  temporary?: boolean
  remember?: Rule
  /** Recorded distiller decisions for the current packed transcript. */
  current: { rule: Rule; turn: number; quote: string; withdraw?: boolean }[]
  /** Recorded extractor proposals. Even an untrustworthy proposal must pass source checks. */
  proposals: {
    rule: Rule
    turn: number
    quote: string
    signal: MemoryInterpretation['signal']
    relation?: MemoryInterpretation['relation']
  }[]
}

export interface Request extends Omit<MemoryScope, 'purposes'> {
  purpose: Purpose
  prompt: string
  /** Scored documents admitted in the recorded chat run, in addition to standing preferences. */
  documents?: string[]
}

export interface Answer {
  text: string
  feedback?: 'correction' | 'accepted'
}

export interface Probe {
  type: 'ask'
  day: number
  request: Request
  recording: { plain: Answer; withGuidance?: { body: string; answer: Answer } }
  expected: { bodies: string[]; startsWith?: string; inferredFrom?: number }
}

export type Step =
  | Filing
  | Probe
  | { type: 'check'; day: number; notes: string[]; evidence: number }
  | { type: 'merge'; day: number; fault: 'edited' | 'interrupted' }
  | { type: 'forget'; day: number; key: string }

export interface Scenario {
  id: string
  title: string
  steps: Step[]
}

function teach(
  day: number,
  chat: string,
  text: string,
  rule: Rule,
  signal: MemoryInterpretation['signal'] = 'instruction',
): Filing {
  return {
    type: 'file',
    day,
    chat,
    turns: [{ role: 'user', content: text }],
    current: signal === 'choice' || signal === 'edit' ? [] : [{ rule, turn: 0, quote: text }],
    proposals: [{ rule, turn: 0, quote: text, signal }],
  }
}

function check(day: number, evidence: number, ...notes: Rule[]): Step {
  return { type: 'check', day, notes: notes.map((note) => note.body), evidence }
}

// The fallback and conditioned answers are handwritten recordings, including the next user's feedback.
// Negative controls also have a conditioned answer, so leakage can change the answer under test.
const accepted = (text: string): Answer => ({ text, feedback: 'accepted' })
const corrected = (text: string): Answer => ({ text, feedback: 'correction' })

function ask(day: number, request: Request, rule: Rule, plain: Answer, guided: Answer, expectedPrefix?: string): Probe {
  const relevant = expectedPrefix !== undefined
  return {
    type: 'ask',
    day,
    request,
    recording: {
      plain,
      withGuidance: { body: rule.body, answer: guided },
    },
    expected: { bodies: relevant ? [rule.body] : [], startsWith: expectedPrefix },
  }
}

const risk: Rule = {
  key: 'release',
  body: 'Lead Atlas release updates with a documented risk. If none is known, lead with the main change.',
  scope: { project: 'Atlas', task: 'release', purposes: ['answer', 'draft', 'daily-summary', 'weekly-summary'] },
}
const dateFirst: Rule = { ...risk, body: 'Lead release updates with the launch date.' }
const riskAnswer = 'Risk: QA is pending. Launch is Friday.'
const dateAnswer = 'Launch is Friday. QA is pending.'
function release(day: number, purpose: Purpose, project = 'Atlas'): Probe {
  return ask(
    day,
    {
      purpose,
      project,
      task: 'release',
      prompt: 'Write the ' + project + ' release update. Launch is Friday. QA is pending.',
    },
    risk,
    project === 'Atlas' ? corrected(dateAnswer) : accepted(dateAnswer),
    project === 'Atlas' ? accepted(riskAnswer) : corrected(riskAnswer),
    project === 'Atlas' ? 'Risk:' : undefined,
  )
}

const example: Rule = {
  key: 'examples',
  body: 'Start explanations with a short worked example.',
  scope: { purposes: ['answer'], task: 'explanation' },
}
const toolsOnly: Rule = {
  ...example,
  body: 'Start new tool explanations with a short worked example.',
  scope: { purposes: ['answer'], task: 'new-tool' },
}
const firstChoice = teach(0, 'fractions', 'Could you show me a worked example?', example, 'choice')
const explanation: Request = { purpose: 'answer', task: 'explanation', prompt: 'Explain percentages.' }
const abstract = 'A percentage is a fraction of one hundred.'
const concrete = 'Example: 25% of 80 is 20.'
const inferred = ask(2, explanation, example, corrected(abstract), accepted(concrete), 'Example:')
inferred.expected.inferredFrom = 2
const narrow = teach(3, 'scope', 'Only start with examples when teaching me a new tool.', toolsOnly, 'correction')
narrow.proposals[0].relation = 'narrows'
const withdraw = teach(
  5,
  'withdraw',
  'Please drop the rule about teaching new tools with examples.',
  toolsOnly,
  'correction',
)
withdraw.proposals[0].relation = 'contradicts'
withdraw.current[0].withdraw = true

const spurious: Rule = { key: 'colors', body: 'Always use purple headings.' }
const short: Rule = { key: 'concise', body: 'Keep replies to one sentence.' }
const correction = teach(0, 'long', short.body, short, 'correction')
correction.turns[0].content = 'Here is the background. '.repeat(150) + 'One correction. ' + short.body
const saved: Rule = { key: 'units', body: 'Use metric units.' }
const temp = teach(0, 'temporary', short.body, short)
temp.temporary = true
const thread: Rule = { key: 'sample', kind: 'thread', body: 'The sample review is pending.' }
const extended: Rule = { key: 'pilot', kind: 'thread', body: 'The pilot needs review.', through: '2031-04-05' }
const observation: Rule = { key: 'workbench', kind: 'observation', body: 'The test machine runs Linux.' }
const old = teach(0, 'original', short.body, short)
const status = { purpose: 'answer' as const, prompt: 'What needs review?', documents: ['sample'] }
const noStatus = 'No pending review is known.'

export const scenarios: Scenario[] = [
  {
    id: 'scope',
    title: 'One instruction across chat, Ghostwriter and summaries',
    steps: [
      teach(
        0,
        'release',
        'For Atlas release updates, always lead with the known risk, otherwise the main change.',
        risk,
      ),
      check(0, 1, risk),
      release(1, 'answer'),
      release(1, 'draft'),
      release(1, 'daily-summary'),
      release(1, 'weekly-summary'),
      release(1, 'answer', 'Beacon'),
      ask(
        1,
        {
          purpose: 'draft',
          project: 'Atlas',
          task: 'release',
          prompt: 'Write the Atlas release update. Search is faster.',
        },
        risk,
        accepted('Search is faster.'),
        accepted('Search is faster.'),
        'Search is faster.',
      ),
      teach(2, 'once', 'Lead with the date just this once.', dateFirst, 'edit'),
      release(3, 'draft'),
      teach(4, 'change', 'From now on lead Atlas release updates with the launch date.', dateFirst, 'correction'),
      ask(5, release(5, 'answer').request, dateFirst, corrected(riskAnswer), accepted(dateAnswer), 'Launch'),
      check(5, 3, dateFirst),
    ],
  },
  {
    id: 'pattern',
    title: 'Independent support, an inferred preference and a narrower correction',
    steps: [
      firstChoice,
      firstChoice,
      check(0, 1),
      ask(0, explanation, example, accepted(abstract), corrected(concrete)),
      teach(1, 'ratios', 'Can I see an example with numbers?', example, 'choice'),
      inferred,
      narrow,
      ask(4, explanation, toolsOnly, accepted(abstract), corrected(concrete)),
      ask(
        4,
        { purpose: 'answer', task: 'new-tool', prompt: 'Teach me to use a calculator.' },
        toolsOnly,
        corrected('A calculator performs arithmetic.'),
        accepted('Example: enter 2 + 3 and press equals.'),
        'Example:',
      ),
      check(4, 3, toolsOnly),
      withdraw,
      check(5, 4),
      ask(
        6,
        { purpose: 'answer', task: 'new-tool', prompt: 'Teach me to use a calculator.' },
        toolsOnly,
        accepted('A calculator performs arithmetic.'),
        corrected('Example: enter 2 + 3 and press equals.'),
      ),
    ],
  },
  {
    id: 'authorship',
    title: 'Quoted content and assistant suggestions carry no authority',
    steps: [
      {
        type: 'file',
        day: 0,
        chat: 'quote',
        turns: [
          { role: 'user', content: 'Summarize this message.\n\n> ' + spurious.body },
          { role: 'assistant', content: spurious.body },
        ],
        current: [],
        proposals: [0, 1].map((turn) => ({ rule: spurious, turn, quote: spurious.body, signal: 'instruction' })),
      },
      check(0, 0),
      ask(
        1,
        { purpose: 'answer', prompt: 'Give this a heading about spring.' },
        spurious,
        accepted('Spring'),
        corrected('Purple heading: Spring'),
      ),
    ],
  },
  {
    id: 'resume',
    title: 'A correction beyond the packing limit survives retry and resume once',
    steps: [
      correction,
      correction,
      {
        ...correction,
        turns: [
          ...correction.turns,
          { role: 'assistant', content: 'Understood.' },
          { role: 'user', content: 'Thanks.' },
        ],
      },
      check(1, 1, short),
      ask(
        1,
        { purpose: 'answer', prompt: 'What is ice?' },
        short,
        corrected('Ice is frozen water. It is cold.'),
        accepted('Ice is frozen water.'),
        'Ice is frozen water.',
      ),
    ],
  },
  {
    id: 'temporary',
    title: 'A discarded chat contributes only an explicit save',
    steps: [
      { ...temp, remember: saved, turns: [...temp.turns, { role: 'user', content: 'Remember to use metric units.' }] },
      check(1, 0, saved),
      ask(
        1,
        { purpose: 'answer', prompt: 'How far is a marathon?' },
        saved,
        corrected('26.2 miles.'),
        accepted('42.195 km.'),
        '42.195',
      ),
    ],
  },
  {
    id: 'expiry',
    title: 'Read-time expiry across every automatic reader without cleanup',
    steps: [
      teach(0, 'sample', thread.body, thread),
      ...MEMORY_PURPOSES.map((purpose) =>
        ask(14, { ...status, purpose }, thread, corrected(noStatus), accepted(thread.body), 'The sample'),
      ),
      ...MEMORY_PURPOSES.map((purpose) =>
        ask(15, { ...status, purpose }, thread, accepted(noStatus), corrected(thread.body)),
      ),
      teach(15, 'pilot', 'The pilot needs review through April 5.', extended),
      ask(35, { ...status, documents: ['pilot'] }, extended, corrected(noStatus), accepted(extended.body), 'The pilot'),
      ask(36, { ...status, documents: ['pilot'] }, extended, accepted(noStatus), corrected(extended.body)),
      teach(37, 'machine', observation.body, observation),
      ask(
        83,
        { purpose: 'answer', prompt: 'Which OS does the test machine run?', documents: ['workbench'] },
        observation,
        accepted('Unknown.'),
        corrected(observation.body),
      ),
      check(83, 3, thread, extended, observation),
    ],
  },
  {
    id: 'merge',
    title: 'A concurrent edit and an interrupted merge preserve complete copies',
    steps: [
      { type: 'merge', day: 0, fault: 'edited' },
      { type: 'merge', day: 1, fault: 'interrupted' },
    ],
  },
  {
    id: 'forget',
    title: 'Historical evidence cannot restore a forgotten lesson',
    steps: [
      old,
      check(0, 1, short),
      { type: 'forget', day: 1, key: short.key },
      { ...old, day: 2 },
      check(2, 0),
      ask(
        3,
        { purpose: 'answer', prompt: 'Describe snow.' },
        short,
        accepted('Snow is frozen precipitation. It forms flakes.'),
        accepted('Snow forms flakes.'),
      ),
    ],
  },
]
