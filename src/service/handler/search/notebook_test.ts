import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { createTestHttpApp } from '../httpTestHelpers.ts'
import { createSearchRoutes } from './mod.ts'
import { searchAllNotebook, searchDate, warmSearchIndex } from './notebook.ts'
import type { SearchResponse } from './types.ts'

const TODAY = new PlainDate('2026-01-28')
const DAY = 'time/2026/W05/01-27/day.md'

async function withNotebook(run: (store: MarkdownStore, base: string) => Promise<void> | void) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'sky-search-test-'))
  try {
    for (const name of ['people', 'orgs', 'time']) await mkdir(path.join(base, name))
    const store = await MarkdownStore.build({
      peopleDirs: [path.join(base, 'people')],
      orgDirs: [path.join(base, 'orgs')],
      timeDirs: [path.join(base, 'time')],
      libraryDir: path.join(base, 'library'),
      projectsDir: path.join(base, 'projects'),
      placesDir: path.join(base, 'places'),
      goalsDir: path.join(base, 'goals'),
      aiDir: path.join(base, 'ai'),
    })
    await run(store, base)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

test({ name: 'global search finds names, aliases, metadata and body text throughout the notebook' }, async () => {
  await withNotebook((store, base) => {
    store.set(
      path.join(base, 'people/Jane-Doe.md'),
      '---\nname: [Jane Doe, Jay]\nalt: JD\norg: Atlas Studio\n---\n\nEnjoys ceramics.\n',
    )
    store.set(path.join(base, 'orgs/Atlas.md'), '---\nname: Atlas Studio\n---\n\nA design studio.\n')
    store.set(path.join(base, 'places/Atlas-office.md'), '---\nname: Atlas office\n---\n\nThe Atlas meeting room.\n')
    store.set(path.join(base, 'library/Guide.md'), '---\ntitle: Field guide\n---\n\nPractical Atlas launch advice.\n')
    store.set(path.join(base, 'ai/memory/Design.md'), '---\ntitle: Design context\n---\n\nAtlas project context.\n')
    store.set(
      path.join(base, 'goals/professional.md'),
      '---\ntitle: Professional goals\n---\n\nFinish the Atlas launch.\n',
    )
    store.set(
      path.join(base, 'time/2026/W05/01-27/actions/ai-chats/10-00_Atlas.md'),
      '---\nsummary: Atlas planning\n---\n\nFirst launch plan.\n',
    )
    const search = (query: string) => searchAllNotebook(store, base, query, { today: TODAY })
    assert({
      given: 'a person with several aliases',
      should: 'return one canonical person for an alias',
      actual: search('jd').results.map((r) => [r.kind, r.title]),
      expected: [['person', 'Jane Doe']],
    })
    assert({
      given: 'a query matching organizations, linked people and text in several stores',
      should: 'include every matching type',
      actual: search('atlas')
        .results.map((r) => r.kind)
        .sort(),
      expected: ['org', 'person', 'place', 'library', 'note', 'goal', 'chat'].sort(),
    })
    assert({
      given: 'a term found only inside a profile body',
      should: 'find the person with a matching excerpt',
      actual: search('ceramics').results.map((r) => [r.kind, r.snippet?.includes('ceramics')]),
      expected: [['person', true]],
    })
  })
})

test({ name: 'global search ranks all matches before pagination and applies type filters before limits' }, async () => {
  await withNotebook((store, base) => {
    for (let i = 0; i < 70; i++)
      store.set(path.join(base, `people/Contact-${i}.md`), `---\nname: Atlas contact ${i}\n---\n`)
    store.set(path.join(base, 'orgs/Atlas.md'), '---\nname: Atlas\n---\n')
    const first = searchAllNotebook(store, base, 'atlas', { today: TODAY, limit: 1 })
    assert({
      given: 'an exact match added after seventy partial matches',
      should: 'rank it first without an early candidate cutoff',
      actual: [first.total, first.results[0]?.title],
      expected: [71, 'Atlas'],
    })
    const filtered = searchAllNotebook(store, base, 'atlas', { today: TODAY, kind: 'org', limit: 1 })
    assert({
      given: 'a type filter and a small page',
      should: 'count and return matches for that type',
      actual: [filtered.total, filtered.results[0]?.kind],
      expected: [1, 'org'],
    })
    const second = searchAllNotebook(store, base, 'atlas', { today: TODAY, offset: 40, limit: 40 })
    assert({
      given: 'the second page of results',
      should: 'return the remaining matches',
      actual: [second.results.length, second.offset],
      expected: [31, 40],
    })
  })
})

test({ name: 'global search observes store changes and configured reading boundaries' }, async () => {
  await withNotebook((store, base) => {
    const file = path.join(base, 'people/Jane-Doe.md')
    store.set(file, '---\nname: Jane Doe\n---\n\nOld context.\n')
    const search = (query: string) => searchAllNotebook(store, base, query, { today: TODAY })
    search('old')
    store.set(file, '---\nname: Jane Doe\n---\n\nNew context.\n')
    assert({
      given: 'a document changed after the search cache was built',
      should: 'search the new text and discard the old text',
      actual: [search('old').total, search('new').total],
      expected: [0, 1],
    })
    const restricted = searchAllNotebook(store, base, 'Jane', { today: TODAY, roots: [path.join(base, 'orgs')] })
    assert({
      given: 'a record outside the configured readable roots',
      should: 'exclude it from search and counts',
      actual: restricted.total,
      expected: 0,
    })
    store.delete(file)
    assert({
      given: 'a deleted record',
      should: 'remove it from search immediately',
      actual: search('Jane').total,
      expected: 0,
    })
  })
})

test({ name: 'global search includes project overviews and nested project documents' }, async () => {
  await withNotebook((store, base) => {
    store.set(path.join(base, 'projects/open/Atlas/_project/overview.md'), '---\nname: Atlas\n---\n\nWebsite launch.\n')
    store.set(
      path.join(base, 'projects/open/Atlas/design/review.md'),
      '---\ntitle: Design review\n---\n\nReview the Atlas first draft.\n',
    )
    const response = searchAllNotebook(store, base, 'Atlas', { today: TODAY })
    assert({
      given: 'a project with a document below its overview',
      should: 'return the project and its nested note',
      actual: response.results.map((item) => [item.kind, item.title]),
      expected: [
        ['project', 'Atlas'],
        ['note', 'Design review'],
      ],
    })
  })
})

test({ name: 'date searches use notebook days and route days separately from their documents' }, async () => {
  await withNotebook((store, base) => {
    store.set(path.join(base, DAY), '---\nupdated: 2026-01-28\n---\n\n# A useful Tuesday\n')
    store.set(
      path.join(base, 'time/2026/W05/01-27/actions/meetings/10-00_Atlas.md'),
      '---\nsummary: Atlas kickoff\n---\n',
    )
    const found = searchAllNotebook(store, base, 'yesterday', { today: TODAY })
    assert({
      given: 'a day file edited later and a meeting on that day',
      should: 'use the partition date and the normal day route',
      actual: [found.day?.href, found.day?.date, found.dayItems[0]?.kind, found.results.length],
      expected: ['/2026-01-27', '2026-01-27', 'meeting', 2],
    })
    const future = searchAllNotebook(store, base, 'tomorrow', { today: TODAY })
    assert({
      given: 'a day with no file yet',
      should: 'still offer navigation without inventing search matches',
      actual: [future.day?.href, future.total],
      expected: ['/2026-01-29', 0],
    })
    assert({
      given: 'weekdays and invalid dates',
      should: 'resolve relative to notebook time and reject invalid dates',
      actual: ['today', 'last wednesday', 'next wednesday', 'monday', '2026-02-30'].map(
        (q) => searchDate(q, TODAY)?.ymd ?? null,
      ),
      expected: ['2026-01-28', '2026-01-21', '2026-02-04', '2026-01-26', null],
    })
  })
})

test({ name: 'search routes report unavailable indexes and return paginated results' }, async () => {
  await withNotebook(async (store, base) => {
    const options = {
      base,
      roots: [base],
      scoring: { personScores: new Map(), orgScores: new Map() },
      today: () => TODAY,
    }
    const unavailable = createSearchRoutes({ ...options, store: null })
    assert({
      given: 'an index that is still loading',
      should: 'return a retriable error',
      actual: (await unavailable.request('http://localhost/?q=Atlas')).status,
      expected: 503,
    })
    store.set(path.join(base, 'orgs/Atlas.md'), '---\nname: Atlas Studio\n---\n')
    const routes = createSearchRoutes({ ...options, store })
    const response = await routes.request('http://localhost/?q=Atlas&kind=org&offset=-4&limit=NaN')
    const body = (await response.json()) as SearchResponse
    assert({
      given: 'a valid query with invalid pagination input',
      should: 'return the matching organization using safe defaults',
      actual: [response.status, body.total, body.offset, body.results[0]?.href, body.today],
      expected: [200, 1, 0, '/explorer/orgs/Atlas.md', '2026-01-28'],
    })
    const failing = createSearchRoutes({ ...options, store, profiles: { index: () => Promise.reject(new Error()) } })
    const fallback = (await (await failing.request('http://localhost/?q=Atlas')).json()) as SearchResponse
    assert({
      given: 'profile addresses that cannot load',
      should: 'still return the organization, opening its file',
      actual: fallback.results[0]?.href,
      expected: '/explorer/orgs/Atlas.md',
    })
  })
})

test({ name: 'people, organizations and places open on their pages; other records open in Explorer' }, async () => {
  await withNotebook(async (store, base) => {
    const dirs = ['people', 'orgs', 'time', 'places', 'library'].map((name) => path.join(base, name))
    store.set(path.join(base, 'people/Jane-Doe.md'), '---\nname: Jane Doe\norg: Atlas Studio\n---\n')
    store.set(path.join(base, 'orgs/Atlas.md'), '---\nname: Atlas Studio\n---\n')
    store.set(path.join(base, 'places/US/NY/Atlas-office.md'), '---\nname: Atlas office\n---\n')
    store.set(path.join(base, 'library/Guide.md'), '---\ntitle: Atlas guide\n---\n')
    const app = createTestHttpApp(dirs, {
      markdownStore: store,
      people: { peopleDir: dirs[0]!, orgsDir: dirs[1]!, stateDir: path.join(base, '.state') },
    })
    const body = (await (await app.request('/search/_api?q=Atlas')).json()) as SearchResponse
    assert({
      given: 'a person, an organization, a place and a note matching a search',
      should: 'open the person, organization and place on their pages and the note in Explorer',
      actual: Object.fromEntries(body.results.map((result) => [result.kind, result.href])),
      expected: {
        person: '/people/jane-doe',
        org: '/orgs/atlas-studio',
        place: '/places/US/NY/Atlas-office',
        library: '/explorer/library/Guide.md',
      },
    })
    store.set(path.join(base, 'places/Atlas-annex.md'), '---\nname: Atlas annex\nref: places/US/NY/Atlas-office\n---\n')
    assert({
      given: 'two places claiming one ref',
      should: 'open each in Explorer, since the ref cannot tell them apart',
      actual: searchAllNotebook(store, base, 'Atlas', { today: TODAY, kind: 'place' })
        .results.map((result) => result.href)
        .sort(),
      expected: ['/explorer/places/Atlas-annex.md', '/explorer/places/US/NY/Atlas-office.md'],
    })
  })
})

test(
  { name: "journal entries in a day's journal folder are journals, and the kind filter lists them newest first" },
  async () => {
    await withNotebook((store, base) => {
      store.set(
        path.join(base, 'time/2026/W05/01-26/journal/08-15_Morning-pages.md'),
        '---\ntitle: Morning pages\n---\n\nThe Atlas launch went well.\n',
      )
      store.set(
        path.join(base, 'time/2026/W05/01-27/journal/journal_evening.md'),
        '---\ntitle: Evening\n---\n\nAtlas review.\n',
      )
      store.set(path.join(base, 'time/2026/W05/01-27/notes/Atlas.md'), '---\ntitle: Atlas notes\n---\n\nAtlas.\n')
      const found = searchAllNotebook(store, base, '', { today: TODAY, kind: 'journal', sort: 'newest' })
      assert({
        given: "an entry in a day's journal folder, an older-style journal file, and a note",
        should: 'label both journal files as journals and list them newest first without a query',
        actual: found.results.map((result) => [result.kind, result.title]),
        expected: [
          ['journal', 'Evening'],
          ['journal', 'Morning pages'],
        ],
      })
    })
  },
)

test(
  { name: 'after one file changes, search shows its new text, drops a deleted file, and keeps the rest' },
  async () => {
    await withNotebook((store, base) => {
      const note = path.join(base, 'time/2026/W05/01-27/notes/plan.md')
      store.set(note, '---\ntitle: Atlas plan\n---\n\nShip the mango crate.\n')
      store.set(path.join(base, 'orgs/Atlas.md'), '---\nname: Atlas Studio\n---\n')
      const titles = (query: string) =>
        searchAllNotebook(store, base, query, { today: TODAY })
          .results.map((result) => result.title)
          .sort()
      const before = titles('atlas')
      store.set(note, '---\ntitle: Widget plan\n---\n\nShip the kiwi crate.\n')
      const changed = [titles('atlas'), titles('kiwi'), titles('mango')]
      store.delete(note)
      const deleted = [titles('widget'), titles('atlas')]
      assert({
        given: 'a note and an org, then the note rewritten, then the note deleted',
        should: 'find both, then the note only by its new words, then only the org',
        actual: { before, changed, deleted },
        expected: {
          before: ['Atlas Studio', 'Atlas plan'],
          changed: [['Atlas Studio'], ['Widget plan'], []],
          deleted: [[], ['Atlas Studio']],
        },
      })
    })
  },
)

test({ name: 'warming the index builds it ahead of the first search, which then finds the same records' }, async () => {
  await withNotebook((store, base) => {
    store.set(path.join(base, 'orgs/Atlas.md'), '---\nname: Atlas Studio\n---\n')
    store.set(path.join(base, 'people/Jane-Doe.md'), '---\nname: Jane Doe\norg: Atlas Studio\n---\n')
    const records = warmSearchIndex(store, `${base}/`)
    assert({
      given: 'two records, warmed through a base written with a trailing slash',
      should: 'count both and leave a search that finds them',
      actual: [records, searchAllNotebook(store, base, 'atlas', { today: TODAY }).total],
      expected: [2, 2],
    })
  })
})

test({ name: 'a record with a date that does not parse is listed undated instead of breaking the index' }, async () => {
  await withNotebook((store, base) => {
    store.set(path.join(base, 'people/Jane-Doe.md'), '---\nname: Jane Doe\nupdated: 2026-02-30\n---\n\nAtlas lead.\n')
    store.set(path.join(base, 'orgs/Atlas.md'), '---\nname: Atlas Studio\n---\n')
    const found = searchAllNotebook(store, base, 'atlas', { today: TODAY })
    assert({
      given: 'a person whose updated date is February 30th, beside a valid record',
      should: 'still build the index and find both, the person without a date',
      actual: [warmSearchIndex(store, base), found.results.map((result) => [result.title, result.date ?? null]).sort()],
      expected: [
        2,
        [
          ['Atlas Studio', null],
          ['Jane Doe', null],
        ],
      ],
    })
  })
})
