import { assert, test } from '#test'
import { PlainDateTime, When } from '#universal/dates/nbdt/mod.ts'
import MomentDocument from './mod.ts'

test('MomentDocument.create writes canonical when frontmatter and round-trips attachments and ranges', () => {
  const doc = MomentDocument.create({
    summary: 'Kite afternoon at the park',
    when: new PlainDateTime('2026-06-14 15:30'),
    who: 'Jane Doe, Sam Park',
    where: 'places/US/CA/San-Francisco',
    tags: 'Family/Outdoors',
    attachments: [
      { file: '2026-06-14_15-32_Red-kite.jpg', rel: ['Jane Doe'], caption: 'Wind picked up right before sunset.' },
    ],
    body: 'First try got it above the trees.',
  })
  const rangeDoc = MomentDocument.create({
    summary: 'Harbor dinner',
    when: When.fromYaml('2026-06-14 14:20 - 16:05'),
  })

  const md = doc.toMarkdown()
  const parsed = MomentDocument.fromMarkdown(md)
  const parsedRange = MomentDocument.fromMarkdown(rangeDoc.toMarkdown())

  assert({
    given: 'a created MomentDocument with single time, range time, people, place, tags, photo, and body',
    should: 'round-trip canonical When values, summary, who, where, tags, attachments, and body cleanly',
    actual: {
      summary: parsed.summary,
      when: parsed.yaml['when'],
      parsedWhen: parsed.when?.toYaml(),
      rangeWhen: parsedRange.yaml['when'],
      rangeDuration: parsedRange.when?.durationMinutes,
      type: parsed.yaml['type'],
      who: parsed.who,
      where: parsed.where,
      tags: String(parsed.tags),
      attachments: parsed.attachments,
      hasBody: parsed.markdown.includes('First try got it above the trees.'),
    },
    expected: {
      summary: 'Kite afternoon at the park',
      when: '2026-06-14 15:30',
      parsedWhen: '2026-06-14 15:30',
      rangeWhen: '2026-06-14 14:20 - 16:05',
      rangeDuration: 105,
      type: 'Moment',
      who: 'Jane Doe, Sam Park',
      where: 'places/US/CA/San-Francisco',
      tags: 'Family/Outdoors',
      attachments: [
        { file: '2026-06-14_15-32_Red-kite.jpg', rel: ['Jane Doe'], caption: 'Wind picked up right before sunset.' },
      ],
      hasBody: true,
    },
  })
})
