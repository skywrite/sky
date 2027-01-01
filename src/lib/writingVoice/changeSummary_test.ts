import { assert, test } from '#test'
import { assembleOrganizedRules, describeRulesDiff, insertLessonsIntoRules } from './changeSummary.ts'

test('describeRulesDiff names updated, added, and removed scopes concretely', () => {
  const before = `# Writing rules

- **Sign-offs:** Close external emails with "Best," and your first name.
- **Slack:** Keep updates brief.`

  const after = `# Writing rules

- **Sign-offs:** Close colleague emails with "Thanks," and your first name.
- **Slack:** Keep updates brief.
- **Scheduling emails:** Offer two concrete time slots.`

  const desc = describeRulesDiff(before, after)
  assert({
    given: 'a manual Style Guide edit refining one rule and adding another',
    should: 'produce a concrete scope-level title, word-delta summary, and specific highlights',
    actual: [
      desc.title,
      desc.summary.includes('1 added, 1 refined'),
      desc.highlights.some((h) => h.startsWith('Updated Sign-offs:')),
      desc.highlights.some((h) => h.startsWith('Added Scheduling emails:')),
    ],
    expected: ['Updated Sign-offs; added Scheduling emails', true, true, true],
  })
})

test('insertLessonsIntoRules places matching lessons under existing headings without disturbing other sections', () => {
  const organized = `# Writing rules

## Email

- **Openings:** Start with the decision.

## Slack & Short Messages

- **Brevity:** Keep messages to 1-2 sentences.
`
  const next = insertLessonsIntoRules(organized, [
    { scope: 'Follow-up emails', text: 'Avoid filler openers.' },
    { scope: 'Slack channels', text: 'Skip greetings and sign-offs.' },
    { scope: 'Presentations', text: 'Keep slides scannable.' },
  ])
  const emailIdx = next.indexOf('## Email')
  const followUpIdx = next.indexOf('Follow-up emails')
  const slackHeadingIdx = next.indexOf('## Slack & Short Messages')
  const slackLessonIdx = next.indexOf('Slack channels')
  const presIdx = next.indexOf('Presentations')
  assert({
    given: 'an organized guide with Email and Slack headings plus three lessons (two matching, one unmatched)',
    should: 'insert matched lessons into their sections and append the unmatched lesson at the end',
    actual: [
      emailIdx < followUpIdx && followUpIdx < slackHeadingIdx,
      slackHeadingIdx < slackLessonIdx && slackLessonIdx < presIdx,
    ],
    expected: [true, true],
  })
})

test('assembleOrganizedRules renders clean headings and optional kept dropped rules', () => {
  const md = assembleOrganizedRules(
    {
      title: 'Grouped under Core Voice and Email',
      summary: 'Merged duplicate rules.',
      sections: [
        {
          heading: 'Core Voice',
          rules: [
            { kind: 'kept', text: '**Directness:** Lead with the point.', changeNote: 'Kept as written.', sources: [] },
          ],
        },
      ],
      dropped: [{ original: 'Adapt tone to medium.', reason: 'Covered by section rules.' }],
    },
    ['Adapt tone to medium.'],
  )
  assert({
    given: 'an organize plan with one section and one explicitly kept dropped rule',
    should: 'format # Writing rules, ## Core Voice, and ## General cleanly',
    actual: [
      md.includes('## Core Voice'),
      md.includes('- **Directness:** Lead with the point.'),
      md.includes('## General\n\n- Adapt tone to medium.'),
    ],
    expected: [true, true, true],
  })
})
