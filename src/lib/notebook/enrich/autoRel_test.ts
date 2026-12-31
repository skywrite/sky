import { rm } from 'node:fs/promises'
import * as path from 'node:path'
import { type ModelChoice, OPUS } from '#shared/ai/models.ts'
import { makeTempDir, outputFile } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import {
  autoRelMessage,
  type AutoRelServices,
  mergeRel,
  proposeRel,
  subsetOf,
  textWindows,
  unionSubjects,
} from './autoRel.ts'
import { buildEntityIndex, normalizeEntityName } from './resolve.ts'
import { selectRel } from './select.ts'

test('capture filters closed projects from mentions, conversation history and examples', async () => {
  const projects = [
    ['Atlas', 'completed'],
    ['Atlas-Two', 'open'],
    ['Birch', 'open'],
    ['Maple', 'canceled'],
    ['Amber', 'hold'],
    ['Jade', 'whiteboard'],
  ]
  const old = ['projects/Atlas', 'projects/Maple', 'projects/Amber', 'projects/Jade', 'projects/Unknown']
  const kept = ['projects/Birch', 'Jane Doe']
  const rel = [...old, ...kept]
  let offered: unknown
  let examples: string[][] = []
  const result = await proposeRel(
    { body: 'Atlas, Birch and Jane Doe', to: 'pilot' },
    { mediums: ['slack'] },
    {
      buildIndex: async () => ({
        candidates: projects.map(([name, projectStatus]) => ({
          ref: 'projects/' + name,
          norm: normalizeEntityName(name),
          kind: 'project' as const,
          projectStatus,
        })),
        canResolve: () => true,
      }),
      fetchScores: async () => new Map(),
      loadCorpus: async () => ({
        records: [{ path: 'old.md', date: '2031-03-01', medium: 'slack', to: 'pilot', tags: [], rel, body: '' }],
      }),
      extract: async () => ({ subjects: { people: [], orgs: [], projects: ['Atlas', 'Birch'], places: [] } }),
      select: async (req, model) => {
        offered = [req.candidates.map((c) => c.ref), req.projects?.map((p) => [p.ref, p.named, p.priorLinks])]
        examples = req.exemplars.map((e) => e.rel)
        return selectRel(req, model, {
          ask: async () => ({
            rel: [...rel, 'projects/Atlas-Two'],
            links: [
              { ref: 'projects/Atlas', reason: 'Closed.', quote: 'Atlas' },
              { ref: 'projects/Birch', reason: 'Explains the team on this project.', quote: 'Birch and Jane Doe' },
            ],
          }),
          report: async () => {},
        })
      },
    },
  )
  assert({
    given: 'a closed project, a similarly named open successor, and history containing ineligible refs',
    should: 'avoid redirecting the mention, exclude ineligible refs on every route and leave the original links alone',
    actual: [offered, examples, result.rel, rel],
    expected: [
      [
        ['Jane Doe'],
        [
          ['projects/Atlas-Two', false, 0],
          ['projects/Birch', true, 1],
        ],
      ],
      [kept],
      ['Jane Doe', 'projects/Birch'],
      [...old, ...kept],
    ],
  })
})

test('automatic links consider each open overview even when an entry names nobody and reports no progress', async () => {
  const root = await makeTempDir({ prefix: 'sky-project-rel-' })
  const dirs = {
    DIR_PROJECTS: path.join(root, 'projects'),
    DIR_PEOPLE: path.join(root, 'people'),
    DIR_PEOPLE_OLD: path.join(root, 'people-old'),
    DIR_ORGS: path.join(root, 'orgs'),
    DIR_PLACES: path.join(root, 'places'),
    DIR_DECISIONS: path.join(root, 'decisions'),
  }
  const project = (folder: string, name: string, status: string, purpose: string) =>
    outputFile(
      path.join(dirs.DIR_PROJECTS, folder, '_project', 'overview.md'),
      [
        '---',
        'name: ' + name,
        'status: ' + status,
        '---',
        '## What is the project?',
        purpose,
        '<!-- Hidden brief -->',
        '## What does "done" look like?',
        'Visitors can find the exits.',
        '## Unrelated notes',
        'Unrelated material.',
      ].join('\n'),
    )
  try {
    const purpose = 'Improve wayfinding in the exhibition hall.'
    await project('open/Atlas', 'Atlas', 'open', purpose)
    await project('open/Birch', 'Birch', 'open', 'Review accessibility requirements.')
    for (const name of ['Pine', 'Spruce', 'Maple', 'Cedar'])
      await project('open/' + name, name, 'open', 'Plan a picnic.')
    await project('open/Conflict', 'Conflict', 'hold', 'Paused scope.')
    await project('completed/2031/Old', 'Old', 'completed', 'Old scope.')
    await project('open/Duplicate', 'Duplicate', 'open', 'Ambiguous scope.')
    await project('hold/Duplicate', 'Duplicate', 'hold', 'Ambiguous scope.')
    const index = await buildEntityIndex(dirs)
    const quote = 'The survey suggests low contrast makes exit signs hard to read.'
    const body = 'Background. '.repeat(800) + quote + '\n<!-- Hidden activity -->'
    const models: ModelChoice[] = []
    const prompts: string[] = []
    let roster: unknown
    const services: AutoRelServices = {
      buildIndex: async () => index,
      fetchScores: async () => undefined,
      loadCorpus: async () => ({ records: [] }),
      extract: async () => ({ subjects: { people: [], orgs: [], projects: [], places: [] } }),
      select: async (req, model) => {
        roster = req.projects?.map((p) => p.ref).sort()
        return selectRel(req, model, {
          ask: async ({ prompt, schema, instructions }, choice) => {
            prompts.push(prompt + instructions)
            models.push(choice)
            const link = { ref: 'projects/Atlas', reason: 'Explains a readability issue with exit signs.', quote }
            return schema.parse({
              rel: [],
              links: [
                link,
                link,
                { ...link, ref: 'projects/Birch', reason: 'Relevant to the accessibility review.' },
                { ...link, ref: 'projects/Pine', quote: 'Visitors can find the exits.' },
                { ...link, ref: 'projects/Maple', quote: 'Hidden activity' },
                { ...link, ref: 'projects/Cedar', reason: ' ' },
                { ...link, ref: 'projects/Old' },
                { ...link, ref: 'projects/Invented' },
              ],
            })
          },
          report: async () => {},
        })
      },
    }
    const live = { task: 'chat-enrichment' } as const
    const final = { task: 'chat-enrichment-final' } as const
    const chat = await autoRelMessage({ body }, { mediums: ['chat'], model: live }, services)
    const saved = await autoRelMessage(
      { body, existingRel: ['projects/atlas'] },
      { mediums: ['chat'], model: final },
      services,
    )
    const recap = await autoRelMessage({ body }, { mediums: ['recap'], comprehensive: true }, services)
    const note = await autoRelMessage(
      { body },
      { mediums: ['note'] },
      {
        ...services,
        extract: async () => ({ subjects: { people: [], orgs: [], projects: [], places: [] }, error: 'No response' }),
      },
    )
    const places = await proposeRel({ body }, { mediums: ['note'], placesOnly: true }, services)
    assert({
      given: 'a real project index with closed, conflicting and ambiguous overviews, and more than four open projects',
      should: 'supply just the eligible briefs, the full visible activity and the relevance criterion',
      actual: [
        roster,
        prompts.every(
          (text) =>
            [purpose, 'Visitors can find the exits.', quote, 'No action, change or progress is required.'].every(
              (part) => text.includes(part),
            ) && !/Hidden|Unrelated material|Paused scope|Old scope|Ambiguous scope/.test(text),
        ),
      ],
      expected: [
        ['projects/Atlas', 'projects/Birch', 'projects/Cedar', 'projects/Maple', 'projects/Pine', 'projects/Spruce'],
        true,
      ],
    })
    const both = ['projects/Atlas', 'projects/Birch']
    assert({
      given: 'live and final chat, a digest, a note with failed name extraction and a place-only backfill',
      should:
        'use the configured model once per full selection, validate evidence, deduplicate and skip place-only work',
      actual: [chat, saved, recap, note, places.rel, models],
      expected: [both, ['projects/Birch'], both, both, [], [live, final, OPUS, OPUS]],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('comprehensive rel reads past twelve windows and retains more than twelve subjects and two links', async () => {
  const refs = Array.from({ length: 20 }, (_, i) => `Atlas Partner ${String(i).padStart(2, '0')}`)
  const body = 'Opening context. '.repeat(6500) + refs.join('\n')
  let selectedBody = ''
  let comprehensiveExtraction = true
  const proposal = await proposeRel(
    { body },
    { mediums: ['recap'], comprehensive: true },
    {
      buildIndex: async () => ({
        candidates: refs.map((ref) => ({ ref, kind: 'org' as const, norm: normalizeEntityName(ref) })),
        canResolve: (ref) => refs.includes(ref),
      }),
      fetchScores: async () => new Map(),
      loadCorpus: async () => ({ records: [] }),
      extract: async (req) => {
        comprehensiveExtraction &&= req.comprehensive === true
        return {
          subjects: { people: [], orgs: refs.filter((ref) => req.body.includes(ref)), projects: [], places: [] },
        }
      },
      select: async (req, role) => {
        selectedBody = req.body
        return selectRel(req, role, {
          ask: async () => ({ rel: [...refs, refs[0], 'Invented Partner'] }),
          report: async () => {},
        })
      },
    },
  )
  assert({
    given: 'a whole-day digest whose twenty subjects occur after the ordinary extraction budget',
    should: 'read the complete text and retain every real link exactly once',
    actual: { rel: proposal.rel, whole: selectedBody === body, comprehensiveExtraction },
    expected: { rel: refs, whole: true, comprehensiveExtraction: true },
  })
})

test('a company extracted only under its formal name is offered when the text or its summary uses the short one', async () => {
  const offeredFor = async (input: { summary?: string; body: string }) => {
    let offered: string[] = []
    await proposeRel(
      { ...input, to: '#legal' },
      { mediums: ['slack'] },
      {
        buildIndex: async () => ({
          candidates: [{ ref: 'Acme', kind: 'org' as const, norm: normalizeEntityName('Acme') }],
          canResolve: () => true,
        }),
        fetchScores: async () => new Map(),
        loadCorpus: async () => ({ records: [] }),
        extract: async () => ({ subjects: { people: [], orgs: ['Acme Global'], projects: [], places: [] } }),
        select: async (req) => {
          offered = req.candidates.map((c) => c.ref)
          return { rel: offered }
        },
      },
    )
    return offered
  }
  assert({
    given: 'the short name by itself in the body, only in the summary, and nowhere',
    should: 'offer the profile in the first two cases and nothing in the third',
    actual: [
      await offeredFor({ body: 'Acme Global (ACMG) won a ruling. The decision covers the Acme program.' }),
      await offeredFor({ summary: 'Acme ruling erases a fine', body: 'Acme Global (ACMG) won a ruling.' }),
      await offeredFor({ body: 'Acme Global (ACMG) won a ruling.' }),
    ],
    expected: [['Acme'], ['Acme'], []],
  })
})

test('mergeRel keeps existing refs first and verbatim', () => {
  assert({
    given: 'pipeline refs and a fresh proposal',
    should: 'append the proposal after them',
    actual: mergeRel(['Jane Doe', 'Acme Corp'], ['projects/Atlas-Rollout']),
    expected: ['Jane Doe', 'Acme Corp', 'projects/Atlas-Rollout'],
  })
})

test('mergeRel drops proposals already present, however they are spelled', () => {
  assert({
    given: 'a proposal matching an existing ref under normalization',
    should: 'keep the existing spelling and add nothing',
    actual: mergeRel(['projects/Atlas-Rollout'], ['projects/atlas rollout', 'Acme Corp']),
    expected: ['projects/Atlas-Rollout', 'Acme Corp'],
  })
  assert({
    given: 'a proposal repeated within itself',
    should: 'add it once',
    actual: mergeRel([], ['Jane Doe', 'jane doe']),
    expected: ['Jane Doe'],
  })
})

test('mergeRel handles either side being absent', () => {
  assert({
    given: 'only proposals',
    should: 'use them',
    actual: mergeRel(undefined, ['Jane Doe']),
    expected: ['Jane Doe'],
  })
  assert({
    given: 'only existing refs',
    should: 'leave them untouched',
    actual: mergeRel(['Jane Doe'], undefined),
    expected: ['Jane Doe'],
  })
  assert({
    given: 'nothing on either side',
    should: 'stay undefined',
    actual: mergeRel(undefined, undefined),
    expected: undefined,
  })
})

test('subsetOf keeps candidates in candidate order, matched loosely, deduped', () => {
  const candidates = ['Jane Doe', 'Acme Corp', 'projects/Atlas-Rollout']

  assert({
    given: 'a reply in a different order and casing, with an invention',
    should: 'keep only real candidates, in candidate order',
    actual: subsetOf(['acme corp', 'JANE DOE', 'Nonsense Inc', 'jane doe'], candidates),
    expected: ['Jane Doe', 'Acme Corp'],
  })
  assert({ given: 'an empty reply', should: 'keep nothing', actual: subsetOf([], candidates), expected: [] })
})

test('textWindows covers the whole text in overlapping windows and leaves a short text whole', () => {
  const text = 'x'.repeat(20_000)
  const windows = textWindows(text, 8000, 500)
  assert({
    given: 'a 20k-character text with an 8k window and 500 overlap',
    should: 'start each window 7,500 after the last and reach the end',
    actual: { count: windows.length, sizes: windows.map((w) => w.length), whole: textWindows('short', 8000) },
    expected: { count: 3, sizes: [8000, 8000, 5000], whole: ['short'] },
  })
})

test('unionSubjects merges windows, dropping respellings and keeping the first', () => {
  const empty = { people: [], orgs: [], projects: [], places: [] }
  const union = unionSubjects([
    { ...empty, orgs: ['Acme Labs'], people: ['Jane Doe'] },
    { ...empty, orgs: ['acme labs', 'Widget Co'], people: ['Jane  Doe', 'John Doe'] },
  ])
  assert({
    given: 'two windows naming the same organization and person in different spellings',
    should: 'keep each once, as first written, in order of appearance',
    actual: { orgs: union.orgs, people: union.people },
    expected: { orgs: ['Acme Labs', 'Widget Co'], people: ['Jane Doe', 'John Doe'] },
  })
})

test('proposeRel reads a subject named only at the end of a long conversation', async () => {
  const late = 'Acme Labs'
  const body = `${'User: What should the launch plan cover?\n\nAI: The demo, the pricing page, and the announcement. '.repeat(120)}AI: The payments partner is ${late}; they sign next week and own settlement.`
  const windowsRead: string[] = []
  let selectBody = ''
  let selectCandidates: string[] = []
  const proposal = await proposeRel(
    { from: 'JP', summary: 'Launch plan', body },
    { mediums: ['chat'], kind: 'AI chat conversation' },
    {
      buildIndex: async () => ({
        candidates: [{ ref: late, kind: 'org', norm: normalizeEntityName(late), label: late }],
        canResolve: (raw) => normalizeEntityName(raw) === normalizeEntityName(late),
      }),
      fetchScores: async () => new Map(),
      loadCorpus: async () => ({ records: [] }),
      extract: async (req) => {
        windowsRead.push(req.body)
        return {
          subjects: { people: [], orgs: req.body.includes(late) ? [late] : [], projects: [], places: [] },
        }
      },
      select: async (req) => {
        selectBody = req.body
        selectCandidates = req.candidates.map((c) => c.ref)
        return { rel: [late] }
      },
    },
  )
  assert({
    given: 'a 12k-character conversation whose organization appears only in its last sentence',
    should: 'read every window, show the selector the whole conversation, and propose it',
    actual: {
      windows: windowsRead.length > 1,
      lastWindowNamesIt: windowsRead.at(-1)?.includes(late),
      candidates: selectCandidates,
      selectorSawIt: selectBody === body,
      rel: proposal.rel,
    },
    expected: { windows: true, lastWindowNamesIt: true, candidates: [late], selectorSawIt: true, rel: [late] },
  })
})

test('proposeRel finds the names on Opus', async () => {
  const models: unknown[] = []
  const services = {
    buildIndex: async () => ({ candidates: [], canResolve: () => false }),
    fetchScores: async () => new Map(),
    loadCorpus: async () => ({ records: [] }),
    extract: async (_req: unknown, model: unknown) => {
      models.push(model)
      return { subjects: { people: [], orgs: [], projects: [], places: [] } }
    },
    select: async () => ({ rel: [] }),
  }
  await proposeRel({ body: 'A short note.' }, { mediums: ['message'] }, services as never)
  assert({
    given: 'a capture of any medium',
    should: 'extract on the model the selection uses',
    actual: models,
    expected: [OPUS],
  })
})

test('proposeRel never offers the owner or their own company', async () => {
  let offered: string[] = []
  const proposal = await proposeRel(
    { body: 'Jane Doe and Alex Poe planned how Atlas will work with Beacon.', to: '#launch' },
    { mediums: ['slack'] },
    {
      buildIndex: async () => ({
        candidates: ['Jane Doe', 'Alex Poe', 'Atlas', 'Beacon'].map((ref) => ({
          ref,
          kind: ref.includes(' ') ? 'person' : 'org',
          norm: ref.toLowerCase(),
        })),
        canResolve: () => true,
      }),
      fetchScores: async () => new Map(),
      // Earlier captures carry the link too; history must not bring it back.
      loadCorpus: async () => ({
        records: [
          { path: 'a.md', date: '2031-03-01', medium: 'slack', to: '#launch', tags: [], rel: ['Atlas'], body: '' },
        ],
      }),
      extract: async () => ({
        subjects: { people: ['Jane Doe', 'Alex Poe'], orgs: ['Atlas', 'Beacon'], projects: [], places: [] },
      }),
      select: async (request: { candidates: { ref: string }[] }) => {
        offered = request.candidates.map((candidate) => candidate.ref)
        return { rel: offered }
      },
      owner: async () => new Set(['jane doe', 'atlas']),
    } as never,
  )
  assert({
    given: 'a conversation about the owner, their company, a colleague and another company',
    should: 'offer and link only the colleague and the other company',
    actual: { offered, rel: proposal.rel },
    expected: { offered: ['Alex Poe', 'Beacon'], rel: ['Alex Poe', 'Beacon'] },
  })
})

test('proposeRel offers the namesake on the records the text was read with, not the top score', async () => {
  const namesakes = ['Michael Torres', 'Michael Vance']
  let offered: string[] = []
  const proposal = await proposeRel(
    {
      from: 'Jane',
      summary: "Michael's point in yesterday's review",
      body: "User: What did you make of Michael's point in yesterday's review?",
      contextNames: ['Michael Vance', 'Jane Doe'],
    },
    { mediums: ['chat'], kind: 'AI chat conversation' },
    {
      buildIndex: async () => ({
        candidates: namesakes.map((ref) => ({ ref, kind: 'person' as const, norm: normalizeEntityName(ref) })),
        canResolve: () => true,
      }),
      fetchScores: async () =>
        new Map([
          ['michael torres', 75],
          ['michael vance', 15],
        ]),
      loadCorpus: async () => ({ records: [] }),
      extract: async () => ({ subjects: { people: ['Michael'], orgs: [], projects: [], places: [] } }),
      select: async (req) => {
        offered = req.candidates.map((c) => c.ref)
        return { rel: offered }
      },
    },
  )
  assert({
    given: 'a bare first name whose top-scored namesake is 5× the other, and a record the chat read naming the other',
    should: 'offer and propose the namesake on the record',
    actual: { offered, rel: proposal.rel },
    expected: { offered: ['Michael Vance'], rel: ['Michael Vance'] },
  })
})

test('rel reads the whole text and keeps every pick past two', async () => {
  const refs = ['Atlas Partner 01', 'Atlas Partner 02', 'Atlas Partner 03']
  const body = 'Opening context. '.repeat(600) + refs.join('\n')
  let selectedBody = ''
  let everyName = true
  const proposal = await proposeRel(
    { body },
    { mediums: ['message'], kind: 'Slack conversation' },
    {
      buildIndex: async () => ({
        candidates: refs.map((ref) => ({ ref, kind: 'org' as const, norm: normalizeEntityName(ref) })),
        canResolve: (ref) => refs.includes(ref),
      }),
      fetchScores: async () => new Map(),
      loadCorpus: async () => ({ records: [] }),
      extract: async (req) => {
        everyName &&= req.comprehensive === true
        return {
          subjects: { people: [], orgs: refs.filter((ref) => req.body.includes(ref)), projects: [], places: [] },
        }
      },
      select: async (req, model) => {
        selectedBody = req.body
        return selectRel(req, model, { ask: async () => ({ rel: refs }), report: async () => {} })
      },
    },
  )
  assert({
    given: "a conversation about three organizations, named past the extractor's first window",
    should: 'ask for every name, show the selector the whole text, and keep all three',
    actual: { rel: proposal.rel, whole: selectedBody === body, everyName },
    expected: { rel: refs, whole: true, everyName: true },
  })
})
