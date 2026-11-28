import * as path from 'node:path'
import type CommandService from '#commands/lib/core/CommandService.ts'
import { CommandResult } from '#commands/mod.ts'
import type { DocumentPageFetcher } from '#shared/models/AI/DocumentPages/client.ts'
import { type DocumentPageRequest, documentPage } from '#shared/models/AI/DocumentPages/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { digestCrowdedMeetings, meetingDigest } from './meetingDigest.ts'
import { createResearchTools } from './tools.ts'

const BASE = '/notebook'
const DAY = 'time/2026/W10/03-02/actions/meetings'
const PRICING = `${DAY}/09-00_Zoom_Jane-Doe-Joe-Smith_Atlas-Pricing.md`
const HIRING = `${DAY}/14-00_Zoom_Jane-Doe_Widget-V2-Hiring.md`
const PERSON = 'people/2026/ja/Jane-Doe.md'

const HEAD = (title: string) =>
  [
    '---',
    'who: Jane Doe, Joe Smith',
    'medium: Zoom',
    '---',
    '',
    `# ${title}`,
    '',
    '## Time/Date',
    '2026-03-02',
    '',
    '## Attendees',
    '- Jane Doe',
    '- Joe Smith',
    '',
    '## Meeting Summary',
    'Jane and Joe set Atlas pricing and moved the launch.',
  ].join('\n')

const CLOSING = [
  '## Decisions',
  '- Atlas launches on 2026-04-01.',
  '',
  '## Action Items (others)',
  '- Joe Smith: send the revised price sheet by Friday.',
  '',
  '## Loose Ends',
  '- Whether the enterprise tier includes support.',
].join('\n')

/** A write-up in Sky's meeting template, its discussion padded to `filler` characters. */
function writeUp(title: string, filler = 0): string {
  const discussion = [
    '## Pricing Discussion',
    `Jane walked through three tiers.${' Tier detail.'.repeat(Math.ceil(filler / 13))}`,
    '',
    '## Launch Timing',
    'Joe asked for two more weeks.',
  ].join('\n')
  return `${HEAD(title)}\n\n${discussion}\n\n${CLOSING}\n`
}

const DIGEST = (title: string) =>
  `${HEAD(title)}\n\n[Digest: the discussion is left out (Pricing Discussion; Launch Timing). Read a section with notebook_read, setting find to its heading.]\n\n${CLOSING}`

/** Pages of the synthetic notebook, recording every request. */
function pages(texts: Record<string, string>) {
  const requests: DocumentPageRequest[] = []
  const fetchPages: DocumentPageFetcher = async (asked) => {
    requests.push(...asked)
    return asked.map(({ path: requested, offset }) => {
      const rel = path.isAbsolute(requested) ? path.relative(BASE, requested) : requested
      const text = texts[rel]
      return text === undefined ? { path: rel, error: `No document at ${rel}.` } : documentPage(rel, text, offset)
    })
  }
  return { fetchPages, requests }
}

test("a meeting digest keeps the template's head and closing sections and names the discussion it leaves out", () => {
  const compact = `${HEAD('Atlas Pricing')}\n\n${CLOSING}\n`
  assert({
    given: 'a write-up in the meeting template, notes outside it, and a meeting with no discussion',
    should: 'digest the write-up, and leave the other two alone',
    actual: [
      meetingDigest(writeUp('Atlas Pricing')),
      meetingDigest('# Notes\n\n## Ideas\n- one\n'),
      meetingDigest(compact),
    ],
    expected: [DIGEST('Atlas Pricing'), undefined, undefined],
  })
})

test('meetings that do not all fit come back as digests, a long one read whole first; meetings that fit stay whole', async () => {
  const texts = {
    [PRICING]: writeUp('Atlas Pricing', 30_000),
    [HIRING]: writeUp('Widget-V2 Hiring'),
    [PERSON]: '# Jane Doe\n',
  }
  const crowded = pages(texts)
  const first = await crowded.fetchPages([PRICING, HIRING, PERSON].map((p) => ({ path: p })))
  const firstPages = first.filter((page) => 'markdown' in page)
  const digested = await digestCrowdedMeetings(firstPages, 20_000, crowded.fetchPages)
  const roomy = pages(texts)
  const kept = await digestCrowdedMeetings(firstPages, 200_000, roomy.fetchPages)
  assert({
    given:
      'two meetings, the first longer than one page, beside a person file, in 20,000 characters and then in 200,000',
    should:
      'read the rest of the long meeting once and digest both meetings, keep the person file, and change nothing when they fit',
    actual: {
      digests: digested.map((page) => ('digest' in page ? page.markdown : null)),
      longMeeting: { first: firstPages[0]!.truncated, extraReads: crowded.requests.slice(3).map((r) => r.offset) },
      person: digested[2],
      roomy: { same: kept.every((page, i) => page === firstPages[i]), reads: roomy.requests.length },
    },
    expected: {
      digests: [DIGEST('Atlas Pricing'), DIGEST('Widget-V2 Hiring'), null],
      longMeeting: { first: true, extraReads: [24_000] },
      person: firstPages[2],
      roomy: { same: true, reads: 0 },
    },
  })
})

test('a notebook query whose meetings do not fit returns each as a digest, so one query covers the period', async () => {
  const { fetchPages } = pages({
    [PRICING]: writeUp('Atlas Pricing', 9000),
    [HIRING]: writeUp('Widget-V2 Hiring', 9000),
  })
  const tasks = {
    run: async () => CommandResult.success({ paths: [PRICING, HIRING].map((rel) => path.join(BASE, rel)) }),
  } as unknown as CommandService
  const store = {
    resolveAll: () => [],
    resolve: () => ({ type: 'unresolved', value: null, raw: '' }),
  } as unknown as MarkdownStore
  const tools = createResearchTools({
    tasks,
    baseDir: BASE,
    today: new PlainDate('2026-03-06'),
    trace: { sources: new Set() },
    // 12,000 characters: the two meetings' pages take about 19,000.
    contextTokens: 3000,
    roots: ['meetings', 'videos', 'recaps'],
    fetchPages,
    loadStore: async () => store,
  })
  const result = (await tools.notebook_query.execute({
    graphql: 'query { meetings(where:{dateGte:"2026-03-02", dateLte:"2026-03-06"}) { markdown path } }',
  })) as { matched: number; documents: Array<{ path: string; markdown: string; digest?: true }> }
  assert({
    given: "a query matching two meetings whose pages exceed the agent's share of a result",
    should: 'return both, each as a digest with its decisions and open items',
    actual: {
      matched: result.matched,
      documents: result.documents.map((doc) => ({
        path: doc.path,
        digest: doc.digest,
        closing: doc.markdown.endsWith(CLOSING),
      })),
    },
    expected: {
      matched: 2,
      documents: [
        { path: PRICING, digest: true, closing: true },
        { path: HIRING, digest: true, closing: true },
      ],
    },
  })
})
