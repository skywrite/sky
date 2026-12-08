import { serializeSummaryContext } from '#commands/all/summary/lib/contextRecord.ts'
import { dayDir, weekDir } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { Week } from '#universal/dates/nbdt/mod.ts'
import { parseWeekReview } from './review.ts'

const week = Week.parse('2031-W11')
const file = 'time/2031/W11/summary.md'
const [monday, tuesday] = week.days

test('the weekly reader keeps the original and revised goals, changes and the captured days', () => {
  const content =
    [
      '## Big Accomplishments',
      '### Atlas can run independently',
      'The first team finished three requests using [the guide][guide].\n**Days:** 2031-03-10, 2031-03-11, 2031-03-24',
      '## Against the Plan',
      '| Goal | Result | Actual | Target | Revised target | Unit | Evidence | Days |\n|---|---|---|---|---|---|---|---|\n| Start the pilot | Met revised target | 3 | 5 | 3 | requests | Two short of the original target. | 2031-03-10 |\n| Prepare the export | Deferred | — | — | — | — | The draft is ready. | — |',
      '## What Changed',
      '| Change | Before | After | Reason | Days |\n|---|---|---|---|---|\n| Scope | Five requests | Three | Test the handoff. | 2031-03-10 |',
      '## Daily Highlights',
      '### 2031-03-10 — Independent intake',
      '- **Atlas.** The guide reached the team.',
      '### 2031-03-11 — A missing day',
      '- This text has no recorded input.',
      '[guide]: Guide.md',
    ].join('\n\n') +
    serializeSummaryContext({
      scope: 'week',
      budget: 1,
      kept: [{ path: 'time/' + dayDir(monday) + '/summary.md', kind: 'daily-summary', tokens: 1 }],
      skipped: [],
    })
  const laterDay = { date: tuesday, path: '', body: '## Day at a Glance\n\nA day added later.', rel: [] }
  const result = parseWeekReview(content, file, week, [laterDay])
  const handwritten = parseWeekReview(
    '## Daily Highlights\n\n### 2031-03-10 — A studio day\n\n- The first bowl came home.',
    file,
    week,
    [laterDay],
  )
  assert({
    given: 'a measured goal that changed, a milestone and a daily added after generation',
    should: 'retain the two targets, avoid a fabricated milestone percentage, and link only captured evidence',
    actual: [
      result.accomplishments[0].title,
      result.accomplishments[0].dates,
      result.accomplishments[0].html,
      result.goals.map((g) => [g.actual, g.target, g.revised, g.result]),
      result.changes[0],
      result.days.length,
      result.days.filter((d) => d.included).map((d) => d.title),
      result.days[0].html.includes('The guide reached the team.'),
      result.days[1].html,
      handwritten.days.filter((day) => day.included).map((day) => day.date),
    ],
    expected: [
      'Atlas can run independently',
      [monday.ymd],
      '<p>The first team finished three requests using <a href="/explorer/time/2031/W11/Guide.md" rel="noreferrer">the guide</a>.</p>',
      [
        [3, 5, 3, 'Met revised target'],
        [null, null, null, 'Deferred'],
      ],
      { title: 'Scope', before: 'Five requests', after: 'Three', reason: 'Test the handoff.', dates: [monday.ymd] },
      7,
      ['Independent intake'],
      true,
      '',
      [monday.ymd],
    ],
  })
})

test('a week across New Year keeps daily links in the day’s own year and omits goals for a priorities-only plan', () => {
  const boundary = Week.parse('2031-W01')
  const date = boundary.start
  const input = {
    date,
    path: `/notebook/time/${dayDir(date)}/summary.md`,
    body: '## Day at a Glance\n\nYou reviewed [the studio notes](Studio.md).',
    rel: [],
  }
  const captured = serializeSummaryContext({
    scope: 'week',
    budget: 1,
    kept: [{ path: `${date.ymd}/summary.md`, kind: 'daily-summary', tokens: 1 }],
    skipped: [],
  })
  const review = parseWeekReview(
    '## Against the Plan\n\n**Priorities:** Ceramics occupied Monday.' + captured,
    `time/${weekDir(boundary.startInYear)}/summary.md`,
    boundary,
    [input],
  )
  assert({
    given: 'an opening in the prior calendar year and a plan containing only priorities',
    should: 'resolve relative links against the actual day and leave the goals panel out',
    actual: [
      review.days[0].included,
      review.days[0].html.includes(`/explorer/time/${dayDir(date)}/Studio.md`),
      review.goalsHtml,
    ],
    expected: [true, true, ''],
  })
})

test('older and custom weeklies open without regeneration', () => {
  const input = {
    date: monday,
    path: '',
    body: '## Day at a Glance\n\n### A quiet studio morning\n\nYou brought a bowl home.\n\n## Meaningful Moments\n\n### A finished bowl\n\nYou saw the blue glaze.',
    rel: [],
  }
  const review = parseWeekReview(
    '## Week at a Glance\n\nA quieter week.\n\n## What Moved Forward\n\n### Ceramics\n\n- The first bowl came home.\n\n## Against the Plan\n\n**Goals**\n\n- ✓ Finish the bowl.\n\n**Plan drift:** The firing moved to Monday.',
    file,
    week,
    [input],
  )
  const custom = parseWeekReview('# My week\n\nA personal format.\n\n<script>bad()</script>', file, week, [])
  const empty = parseWeekReview('---\ntitle: Weekly summary\n---\n', file, week, [])
  const ledgerOnly = parseWeekReview('## Open Loops\n\n**Owed to Jane**\n\n- The draft guide.', file, week, [])
  assert({
    given: 'a legacy summary, a custom document and an empty saved file',
    should: 'read the old goal text and daily moments, render custom prose safely, and allow an empty reader',
    actual: [
      review.accomplishments[0].title,
      review.goalsHtml.includes('Finish the bowl.'),
      review.changesHtml.includes('firing moved'),
      review.days[0].moments[0].title,
      custom.documentHtml?.includes('A personal format.'),
      custom.documentHtml?.includes('<script>'),
      empty.documentHtml,
      empty.goalsHtml,
      ledgerOnly.documentHtml,
    ],
    expected: ['Ceramics', true, true, 'A finished bowl', true, false, '', '', null],
  })
})
