import * as path from 'node:path'
import { readTextFile } from '#shared/fs/mod.ts'
import DecisionDocument from '#shared/models/Decision/mod.ts'
import { assert, test } from '#test'
import ZonedDateTime from '#universal/dates/nbdt/ZonedDateTime/mod.ts'

const __dirname = new URL('.', import.meta.url).pathname
const DIR_FIXTURES = path.join(__dirname, 'fixtures')

test(`DecisionDocument.fromMarkdown() with pending decision fixture`, async () => {
  const given = 'Parse Decision from fixture file'
  const markdown = await readTextFile(path.join(DIR_FIXTURES, 'basic-decision.md'))
  const d = DecisionDocument.fromMarkdown(markdown)

  assert({
    given,
    should: 'parse name correctly',
    expected: 'hire-sarah-vp-engineering',
    actual: d.name,
  })

  assert({
    given,
    should: 'parse identified date correctly',
    expected: '2026-01-15',
    actual: d.identified?.date,
  })

  assert({
    given,
    should: 'parse identified time correctly',
    expected: '10:30',
    actual: d.identified?.time,
  })

  assert({
    given,
    should: 'parse identified timezone correctly',
    expected: 'America/Chicago',
    actual: d.identified?.timezone,
  })

  assert({
    given,
    should: 'have no decided date (pending)',
    expected: undefined,
    actual: d.decided,
  })

  assert({
    given,
    should: 'be pending',
    expected: true,
    actual: d.isPending,
  })

  assert({
    given,
    should: 'parse tags correctly',
    expected: 'hiring; leadership',
    actual: String(d.tags),
  })

  assert({
    given,
    should: 'parse rel correctly',
    expected: true,
    actual: d.rel.has('acme/sarah'),
  })
})

test(`DecisionDocument.fromMarkdown() with decided decision fixture`, async () => {
  const given = 'Parse decided Decision from fixture file'
  const markdown = await readTextFile(path.join(DIR_FIXTURES, 'decided-decision.md'))
  const d = DecisionDocument.fromMarkdown(markdown)

  assert({
    given,
    should: 'parse name correctly',
    expected: 'q1-pricing-strategy',
    actual: d.name,
  })

  assert({
    given,
    should: 'have decided date',
    expected: '2026-01-19',
    actual: d.decided?.date,
  })

  assert({
    given,
    should: 'have decided time',
    expected: '14:00',
    actual: d.decided?.time,
  })

  assert({
    given,
    should: 'not be pending',
    expected: false,
    actual: d.isPending,
  })
})

test(`Decision roundtrip`, async () => {
  const markdown = await readTextFile(path.join(DIR_FIXTURES, 'basic-decision.md'))
  const decision = DecisionDocument.fromMarkdown(markdown)

  assert({
    given: 'fromMarkdown -> toMarkdown',
    should: 'produce identical markdown',
    expected: markdown,
    actual: decision.toMarkdown(),
  })
})

test(`DecisionDocument.create()`, () => {
  const given = 'Create Decision with props'
  const identified = new ZonedDateTime('2026-01-20 09:00', 'America/Chicago')
  const d = DecisionDocument.create({
    name: 'test-decision',
    identified,
    title: 'Test Decision Title',
    context: 'Some context here.',
    tags: 'test; example',
    rel: ['acme/person1'],
  })

  assert({
    given,
    should: 'have correct name',
    expected: 'test-decision',
    actual: d.name,
  })

  assert({
    given,
    should: 'have identified date',
    expected: '2026-01-20',
    actual: d.identified?.date,
  })

  assert({
    given,
    should: 'have identified timezone',
    expected: 'America/Chicago',
    actual: d.identified?.timezone,
  })

  assert({
    given,
    should: 'be pending (no decided)',
    expected: true,
    actual: d.isPending,
  })

  assert({
    given,
    should: 'have created date',
    expected: true,
    actual: d.created !== undefined,
  })

  assert({
    given,
    should: 'have tags',
    expected: 'test; example',
    actual: String(d.tags),
  })

  assert({
    given,
    should: 'have rel',
    expected: true,
    actual: d.rel.has('acme/person1'),
  })
})

test(`DecisionDocument.create() with minimal props`, () => {
  const given = 'Create Decision with minimal props'
  const d = DecisionDocument.create({ name: 'minimal-decision' })

  assert({
    given,
    should: 'have name',
    expected: 'minimal-decision',
    actual: d.name,
  })

  assert({
    given,
    should: 'have identified (defaults to now)',
    expected: true,
    actual: d.identified !== undefined,
  })

  assert({
    given,
    should: 'be pending',
    expected: true,
    actual: d.isPending,
  })
})

test(`Decision.toMarkdown()`, () => {
  const given = 'Create Decision and render to markdown'
  const d = DecisionDocument.create({
    name: 'markdown-test',
    title: 'Markdown Test Decision',
    context: 'Testing context.',
  })
  const md = d.toMarkdown()

  assert({
    given,
    should: 'include yaml frontmatter',
    expected: true,
    actual: md.includes('---'),
  })

  assert({
    given,
    should: 'include name field',
    expected: true,
    actual: md.includes('name: markdown-test'),
  })

  assert({
    given,
    should: 'include identified field',
    expected: true,
    actual: md.includes('identified:'),
  })

  assert({
    given,
    should: 'include markdown heading',
    expected: true,
    actual: md.includes('# Markdown Test Decision'),
  })

  assert({
    given,
    should: 'include context content',
    expected: true,
    actual: md.includes('Testing context.'),
  })

  assert({
    given,
    should: 'include Outcome section',
    expected: true,
    actual: md.includes('## Outcome'),
  })
})

test(`Decision.decide()`, () => {
  const given = 'Create pending decision and decide it'
  const d = DecisionDocument.create({ name: 'decide-test' })

  assert({
    given,
    should: 'start as pending',
    expected: true,
    actual: d.isPending,
  })

  const decidedAt = new ZonedDateTime('2026-01-25 15:00', 'America/Chicago')
  const decidedDoc = d.decide(decidedAt)

  assert({
    given,
    should: 'no longer be pending after decide',
    expected: false,
    actual: decidedDoc.isPending,
  })

  assert({
    given,
    should: 'have decided date',
    expected: '2026-01-25',
    actual: decidedDoc.decided?.date,
  })

  assert({
    given,
    should: 'have decided time',
    expected: '15:00',
    actual: decidedDoc.decided?.time,
  })

  assert({
    given,
    should: 'preserve original name',
    expected: 'decide-test',
    actual: decidedDoc.name,
  })
})

test(`DecisionDocument.formatZonedDateTime()`, () => {
  const given = 'Format ZonedDateTime for YAML'
  const zdt = new ZonedDateTime('2026-01-15 10:30', 'America/Chicago')
  const formatted = DecisionDocument.formatZonedDateTime(zdt)

  assert({
    given,
    should: 'include timezone in brackets',
    expected: true,
    actual: formatted.includes('[America/Chicago]'),
  })

  assert({
    given,
    should: 'include date',
    expected: true,
    actual: formatted.includes('2026-01-15'),
  })

  assert({
    given,
    should: 'include time',
    expected: true,
    actual: formatted.includes('10:30'),
  })
})

test(`DecisionDocument.create() stamps created/updated from the identified date`, () => {
  const given = 'Create Decision with an explicit identified datetime'
  const identified = new ZonedDateTime('2026-03-05 09:15', 'America/Chicago')
  const d = DecisionDocument.create({ name: 'stamp-test', identified, title: 'Stamp Test' })

  assert({
    given,
    should: 'stamp created from identified, not the system clock',
    expected: '2026-03-05',
    actual: d.created?.ymd,
  })

  assert({
    given,
    should: 'stamp updated from identified as well',
    expected: '2026-03-05',
    actual: d.updated?.ymd,
  })
})

test(`DecisionDocument - a first step, actioned once it is done and open again when undone`, () => {
  const decided = new ZonedDateTime('2026-03-05 09:15', 'America/Chicago')
  const d = DecisionDocument.create({
    name: 'Ship-Widget',
    decision: 'Ship it.',
    decided,
    firstStep: ' Tell the team ',
  })
  const actioned = d.markActioned(new ZonedDateTime('2026-03-06 16:40', 'America/Chicago'))
  assert({
    given: 'a made call with a first step, then that step done, then undone',
    should: 'wait on the step, record when it was done right after it, and wait again once it is undone',
    actual: [
      d.firstStep,
      d.awaitingFirstStep,
      actioned.actioned?.date,
      actioned.awaitingFirstStep,
      /\nfirstStep: Tell the team\nactioned: 2026-03-06/.test(actioned.toMarkdown()),
      actioned.reopenFirstStep().awaitingFirstStep,
      DecisionDocument.create({ name: 'Keep-It', decision: 'Keep it.', decided }).awaitingFirstStep,
      DecisionDocument.create({ name: 'Open-One', firstStep: 'Ask Jane' }).awaitingFirstStep,
    ],
    expected: ['Tell the team', true, '2026-03-06', false, true, true, false, false],
  })
})

test(`DecisionDocument.create() with a made call is born decided`, () => {
  const given = 'Create Decision carrying the decision text and decided time'
  const when = new ZonedDateTime('2026-03-05 09:15', 'America/Chicago')
  const d = DecisionDocument.create({
    name: 'ship-widget',
    identified: when,
    decided: when,
    title: 'Ship Widget',
    decision: 'Widget ships flagged off.',
  })

  assert({
    given,
    should: 'not be pending',
    expected: false,
    actual: d.isPending,
  })

  assert({
    given,
    should: 'stamp decided from the provided time',
    expected: '2026-03-05',
    actual: d.decided?.date,
  })

  assert({
    given,
    should: 'fill the Decision section',
    expected: true,
    actual: d.toMarkdown().includes('Widget ships flagged off.'),
  })
})

test('DecisionDocument: a decision in force is made, not pending, and carries the flag only when set', () => {
  const inForce = DecisionDocument.fromMarkdown(
    '---\nname: No-Friday-Releases\ndecided: 2026-01-12T09:00:00-06:00[America/Chicago]\ninForce: true\n---\n\n# No releases on Fridays',
  )
  const flagOnly = DecisionDocument.fromMarkdown('---\nname: Quit-Coffee\ninForce: true\n---\n\n# Quit coffee')
  const done = DecisionDocument.fromMarkdown(
    '---\nname: Ship-Widget\ndecided: 2026-01-12T09:00:00-06:00[America/Chicago]\n---\n\n# Ship Widget',
  )
  const open = DecisionDocument.fromMarkdown('---\nname: Choose-Vendor\ninForce: yes please\n---\n\n# Choose a vendor')

  assert({
    given:
      'a decision in force, one flagged by hand with no decided date, a done one, and an open one with a stray value',
    should: 'read in force only from `inForce: true`, and never call an in-force decision pending',
    actual: [inForce, flagOnly, done, open].map((d) => [d.name, d.inForce, d.isPending]),
    expected: [
      ['No-Friday-Releases', true, false],
      ['Quit-Coffee', true, false],
      ['Ship-Widget', false, false],
      ['Choose-Vendor', false, true],
    ],
  })

  const created = (inForce: boolean) =>
    DecisionDocument.create({
      name: 'No-Friday-Releases',
      identified: new ZonedDateTime('2026-01-12 09:00', 'America/Chicago'),
      decided: new ZonedDateTime('2026-01-12 09:00', 'America/Chicago'),
      decision: 'No releases on Fridays.',
      inForce,
    }).toMarkdown()

  assert({
    given: 'the same made decision created in force and not',
    should: 'write the flag after decided in the first, and no flag at all in the second',
    actual: [/\ndecided: .+\ninForce: true\ncreated: /.test(created(true)), created(false).includes('inForce')],
    expected: [true, false],
  })
})
