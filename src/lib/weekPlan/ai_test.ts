import { assert, test } from '#test'
import { PlainDate, Week } from '#universal/dates/nbdt/mod.ts'
import { buildComposePrompt, buildProposePrompt, cleanProposal, composeBody, describeRead } from './ai.ts'

const WEEK = Week.parse('2031-W11')
const TODAY = new PlainDate('2031-03-11')
const CONTEXT = {
  sections: [
    { title: "Last week's plan (2031-W10)", body: 'plan' },
    { title: "Last week's summary (2031-W10)", body: 'summary' },
    { title: 'goals/Run-A-Marathon', body: 'goal' },
    { title: 'time/next-professional.md', body: 'next' },
    { title: '2031-03-03 Mon — journal/01_morning.md', body: 'journal' },
    { title: '2031-03-03 Mon — most important: MI1_Atlas.md', body: 'mi' },
    { title: '2031-03-03 Mon — summary', body: 'day' },
    { title: '2031-03-04 Tue — day.md (no summary)', body: 'day' },
    { title: '2031-03-11 Tue (today) — journal/01_morning.md', body: 'journal' },
  ],
  manifest: [],
}
const STACK = { week: '2031-W06', priorities: [{ text: 'Atlas launch readiness', why: ['- WHY: the date is fixed'] }] }
const decision = (name: string) => ({ name, path: `/notebook/decisions/${name}`, body: `# ${name}\n` })

test('week plan proposal - the ask comes first and the notebook last', () => {
  const prompt = buildProposePrompt({
    week: WEEK,
    today: TODAY,
    stack: STACK,
    input: { direction: ' Travel Thursday and Friday. ' },
    pending: [decision('Renew-The-Lease.md')],
    inForce: [decision('No-Weekend-Email.md')],
    context: CONTEXT,
  })
  assert({
    given: 'a stack from five weeks back, a direction, one open decision and one in force',
    should: 'name the week and the day, carry each of them, and end with the notebook',
    actual: [
      prompt.startsWith('Target: the plan for 2031-W11 (Mon 2031-03-10 – Sun 2031-03-16).\nToday is Tue 2031-03-11.'),
      prompt.includes('== DIRECTION FROM THE OWNER ==\nTravel Thursday and Friday.'),
      prompt.includes(
        "== LAST PLAN'S PRIORITY STACK (written for 2031-W06) ==\n1. Atlas launch readiness\n   - WHY: the date is fixed",
      ),
      prompt.includes('=== OPEN DECISION: Renew-The-Lease.md ==='),
      prompt.includes('=== DECISION IN FORCE: No-Weekend-Email.md ==='),
      prompt.indexOf('== NOTEBOOK CONTEXT ==') > prompt.indexOf('== DECISIONS =='),
      prompt.endsWith('<<< 2031-03-11 Tue (today) — journal/01_morning.md >>>\njournal'),
    ],
    expected: [true, true, true, true, true, true, true],
  })
})

test('week plan proposal - confirmed priorities replace the old stack and are marked final', () => {
  const prompt = buildProposePrompt({
    week: WEEK,
    today: TODAY,
    stack: STACK,
    input: { priorities: [{ text: 'Hire the ops lead', why: 'The team is stretched.' }] },
    pending: [],
    inForce: [],
    context: { sections: [], manifest: [] },
  })
  assert({
    given: 'priorities the person already confirmed, on a rethink',
    should: 'send those as final and leave the last plan’s stack out',
    actual: [
      prompt.includes(
        '== PRIORITIES THE OWNER HAS CONFIRMED ==\nThese are final. Return them unchanged, list nothing as dropped, and propose goals against them.\n1. Hire the ops lead\n   - WHY: The team is stretched.',
      ),
      prompt.includes("LAST PLAN'S PRIORITY STACK"),
      prompt.includes('== DECISIONS ==\n(none)'),
      prompt.endsWith('(no notebook context available)'),
    ],
    expected: [true, false, true, true],
  })
})

test('week plan proposal - what comes back is made safe to show and to save', () => {
  const proposal = cleanProposal({
    priorities: [
      { text: ' Atlas launch\nreadiness ', why: 'WHY: the date is fixed', origin: 'kept' },
      { text: 'atlas launch readiness', why: 'again', origin: 'new' },
      { text: '', why: 'nothing', origin: 'new' },
    ],
    dropped: [
      { text: 'Atlas launch readiness', why: 'listed twice' },
      { text: 'Close the Q4 books', why: 'The quarter closed.' },
    ],
    goals: [
      {
        category: 'Professional',
        text: '- Sign off the Atlas checklist',
        stamp: 'Due Thursday.',
        why: 'ok',
        pick: true,
      },
      { category: 'Professional', text: 'Sign off the Atlas checklist', stamp: 'again', why: 'dup', pick: false },
      { category: 'Personal', text: 'Walk <b>daily</b>', stamp: 'Streak', why: 'html', pick: true },
      {
        category: 'Personal',
        text: 'Atlas launch readiness',
        stamp: 'Year goal',
        why: 'a goal may share a priority’s words',
        pick: false,
      },
    ],
  })
  assert({
    given: 'a line break, a repeated priority, an empty line, a repeated goal and a goal with HTML',
    should: 'flatten, drop the repeats and the unsafe line, and keep the rest in order',
    actual: proposal,
    expected: {
      priorities: [{ text: 'Atlas launch readiness', why: 'the date is fixed', origin: 'kept' }],
      dropped: [{ text: 'Close the Q4 books', why: 'The quarter closed.' }],
      goals: [
        {
          category: 'Professional',
          text: 'Sign off the Atlas checklist',
          stamp: 'Due Thursday',
          why: 'ok',
          pick: true,
        },
        {
          category: 'Personal',
          text: 'Atlas launch readiness',
          stamp: 'Year goal',
          why: 'a goal may share a priority’s words',
          pick: false,
        },
      ],
    },
  })
})

test('week plan proposal - what Sky read is said in a person’s words', () => {
  assert({
    given: 'a gather with a weekly summary, two days, two journals, a task, a goal, lists and decisions',
    should: 'give one line per kind of source, with honest counts',
    actual: [
      describeRead({ context: CONTEXT, pending: 1, inForce: 2, stackFrom: '2031-W06' }),
      describeRead({ context: { sections: [], manifest: [] }, pending: 0, inForce: 0 }),
    ],
    expected: [
      [
        'Last week’s summary',
        '2 days: 1 summary, 1 read from the day file',
        '2 journal entries',
        '1 Most important task',
        'Your 1 goal',
        'Your 1 open decision',
        '2 decisions still in force',
        'Your schedule, next lists and commitments',
        'The last plan you wrote, for week 6',
      ],
      [],
    ],
  })
})

const CHOICES = {
  priorities: [{ text: 'Atlas launch readiness', why: 'The date is fixed.' }],
  goals: [
    {
      category: 'Professional' as const,
      text: 'Sign off the Atlas checklist',
      why: 'The launch depends on it.',
      own: false,
    },
    { category: 'Professional' as const, text: 'call auditors re q1', why: '', own: true },
    { category: 'Personal' as const, text: 'dentist', why: '', own: true },
  ],
  direction: 'Keep Friday light.',
}

test('week plan writer - it sees only the chosen lines, with the typed ones numbered', () => {
  assert({
    given: 'one chosen goal, two typed ones and a direction',
    should: 'list the chosen lines as final and number only what the person typed',
    actual: buildComposePrompt(WEEK, TODAY, CHOICES),
    expected: [
      'The plan is for 2031-W11 (Mon 2031-03-10 – Sun 2031-03-16).',
      'Today is Tue 2031-03-11.',
      '',
      '== PRIORITIES, IN ORDER ==',
      '1. Atlas launch readiness',
      '   - WHY: The date is fixed.',
      '',
      '== GOALS THE OWNER CHOSE ==',
      '- [Professional] Sign off the Atlas checklist',
      '  - WHY: The launch depends on it.',
      '',
      '== LINES THE OWNER TYPED ==',
      '1. [Professional] call auditors re q1',
      '2. [Personal] dentist',
      '',
      '== DIRECTION FROM THE OWNER ==',
      'Keep Friday light.',
    ].join('\n'),
  })
})

test('week plan writer - chosen lines stay as chosen, typed lines take their tidied words', () => {
  const plan = composeBody(CHOICES, {
    summaryLine: ' Atlas ships, and the auditors get their call ',
    summary: 'Atlas ships this week.\nThe auditors get their call.',
    tidied: [
      { number: 1, text: 'Call the auditors about Q1.', why: '' },
      { number: 7, text: 'A line nobody typed', why: 'ignored' },
    ],
  })
  assert({
    given:
      'a tidy rewrite ending in a period for the first typed line, none for the second, and one for a line that does not exist',
    should: 'use the rewrite without its period, keep the untouched line as typed, and never touch a chosen line',
    actual: plan,
    expected: {
      summaryLine: 'Atlas ships, and the auditors get their call',
      body: [
        '## Summary',
        '',
        'Atlas ships this week. The auditors get their call.',
        '',
        '## Priorities',
        '',
        '1. Atlas launch readiness',
        '   - WHY: The date is fixed.',
        '',
        '## Goals',
        '',
        '### Professional',
        '',
        '- Sign off the Atlas checklist',
        '  - WHY: The launch depends on it.',
        '- Call the auditors about Q1',
        '',
        '### Personal',
        '',
        '- dentist',
      ].join('\n'),
    },
  })
})
