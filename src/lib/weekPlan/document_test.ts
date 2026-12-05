import { parseWeekPlan } from '#service/handler/week/plan.ts'
import { assert, test } from '#test'
import { Week } from '#universal/dates/nbdt/mod.ts'
import {
  cleanPlanBody,
  hasMarkup,
  isPlanBody,
  isWrittenPlan,
  planLine,
  renderPlanBody,
  renderPlanFile,
  todoLines,
} from './document.ts'

const WEEK = Week.parse('2031-W11')

const BODY = renderPlanBody({
  summary: 'Ship the Atlas checklist.\nKeep the mornings for writing.',
  priorities: [
    { text: 'Atlas launch readiness', why: 'The launch date is fixed.' },
    { text: 'Hire the ops lead', why: '' },
  ],
  goals: [
    { category: 'Professional', text: 'Sign off the Atlas checklist', why: 'The launch depends on it.', own: false },
    { category: 'Personal', text: 'Walk on five mornings', why: '', own: true },
    {
      category: 'Professional',
      text: 'Decide whether to renew the vendor contract',
      why: 'It lapses Friday.',
      own: false,
    },
  ],
})

const STUB = `---
created: 2031-03-10
updated: 2031-03-10
---

# 2031-W11: Week Plan

## Goals

### To do

- Call Jane Doe about the lease
<!-- sky-week-capture:abc123 -->

- Book the dentist
<!-- sky-week-capture:def456 -->
`

test('week plan document - the body is the chosen lines in the shape week.md has always had', () => {
  assert({
    given: 'two priorities and three goals, some without a reason',
    should: 'number the priorities, group the goals by life, and write a WHY only where there is one',
    actual: BODY,
    expected: [
      '## Summary',
      '',
      'Ship the Atlas checklist. Keep the mornings for writing.',
      '',
      '## Priorities',
      '',
      '1. Atlas launch readiness',
      '   - WHY: The launch date is fixed.',
      '2. Hire the ops lead',
      '',
      '## Goals',
      '',
      '### Professional',
      '',
      '- Sign off the Atlas checklist',
      '  - WHY: The launch depends on it.',
      '- Decide whether to renew the vendor contract',
      '  - WHY: It lapses Friday.',
      '',
      '### Personal',
      '',
      '- Walk on five mornings',
    ].join('\n'),
  })
})

test('week plan document - a week with nothing chosen for one life keeps both headings', () => {
  const body = renderPlanBody({ summary: '', priorities: [], goals: [] })
  assert({
    given: 'no summary, no priorities, no goals',
    should: 'still be a plan body with both goal headings',
    actual: [body, isPlanBody(body)],
    expected: ['## Summary\n\n## Priorities\n\n## Goals\n\n### Professional\n\n\n### Personal', true],
  })
})

test('week plan document - the saved file is what the week page and the check-in already read', () => {
  const file = renderPlanFile(WEEK, '2031-03-11', {
    summaryLine: 'Atlas ships: the checklist and the hire',
    body: BODY,
  })
  const plan = parseWeekPlan(file)
  assert({
    given: 'a reviewed plan saved on a Tuesday',
    should: 'carry code-stamped dates, the week heading, and parse back to the same lines',
    actual: {
      head: file.split('\n').slice(0, 7),
      summary: plan.summary,
      priorities: plan.priorities,
      goals: plan.goals.map((goal) => `${goal.category}: ${goal.text}`),
      written: isWrittenPlan(file),
      end: file.endsWith('- Walk on five mornings\n'),
    },
    expected: {
      head: [
        '---',
        'created: 2031-03-11',
        'updated: 2031-03-11',
        'summary: "Atlas ships: the checklist and the hire"',
        '---',
        '',
        '# 2031-W11: Week Plan',
      ],
      summary: 'Atlas ships: the checklist and the hire',
      priorities: ['Atlas launch readiness', 'Hire the ops lead'],
      goals: [
        'Professional: Sign off the Atlas checklist',
        'Professional: Decide whether to renew the vendor contract',
        'Personal: Walk on five mornings',
      ],
      written: true,
      end: true,
    },
  })
})

test('week plan document - quick additions are not a plan, and ride into the one that is written', () => {
  const file = renderPlanFile(WEEK, '2031-03-11', { summaryLine: '', body: BODY }, STUB)
  assert({
    given: 'a week.md that only holds two lines added from the page',
    should: 'leave the week plannable, then keep both lines and the day the file was created',
    actual: {
      stubWritten: isWrittenPlan(STUB),
      kept: todoLines(STUB),
      created: file.match(/^created: .*$/m)?.[0],
      updated: file.match(/^updated: .*$/m)?.[0],
      summary: file.match(/^summary: .*$/m)?.[0],
      tail: file.split('\n').slice(-10),
      goals: parseWeekPlan(file).goals.map((goal) => `${goal.category}: ${goal.text}`),
    },
    expected: {
      stubWritten: false,
      kept: [
        '- Call Jane Doe about the lease',
        '<!-- sky-week-capture:abc123 -->',
        '',
        '- Book the dentist',
        '<!-- sky-week-capture:def456 -->',
      ],
      created: 'created: 2031-03-10',
      updated: 'updated: 2031-03-11',
      summary: 'summary: Week plan for 2031-W11',
      tail: [
        '- Walk on five mornings',
        '',
        '### To do',
        '',
        '- Call Jane Doe about the lease',
        '<!-- sky-week-capture:abc123 -->',
        '',
        '- Book the dentist',
        '<!-- sky-week-capture:def456 -->',
        '',
      ],
      goals: [
        'Professional: Sign off the Atlas checklist',
        'Professional: Decide whether to renew the vendor contract',
        'Personal: Walk on five mornings',
        'To do: Call Jane Doe about the lease',
        'To do: Book the dentist',
      ],
    },
  })
})

test('week plan document - anything a person wrote makes the file a plan', () => {
  assert({
    given: 'a hand-written note under the heading, a priorities list, and an empty file',
    should: 'treat the first two as written plans and the last as none',
    actual: [
      isWrittenPlan('# 2031-W11: Week Plan\n\nKeep it light this week.\n'),
      isWrittenPlan(`${STUB}\n## Priorities\n\n1. Atlas\n`),
      isWrittenPlan('---\ncreated: 2031-03-10\n---\n\n# 2031-W11: Week Plan\n'),
    ],
    expected: [true, true, false],
  })
})

test('week plan document - lines are plain single lines, and markup is named', () => {
  assert({
    given: 'a typed line with a list marker and a break, a WHY prefix, and HTML',
    should: 'flatten the first two and flag only real markup',
    actual: [
      planLine('  - [ ] call\n the auditors  '),
      planLine('WHY: the board asked'),
      planLine('2) Renew the lease'),
      hasMarkup('Ship <b>Atlas</b>'),
      hasMarkup('<!-- hidden -->'),
      hasMarkup('Keep weight < 200 and sleep > 7'),
      cleanPlanBody('\r\n## Summary\r\n\r\nOne.\r\n'),
    ],
    expected: ['call the auditors', 'the board asked', 'Renew the lease', true, true, false, '## Summary\n\nOne.'],
  })
})
