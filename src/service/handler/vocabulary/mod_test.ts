import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { FIXTURES_DIR } from '../../fixtures/mod.ts'
import { ScoringStore } from '../../scoring/ScoringStore.ts'
import { createTestHttpApp } from '../httpTestHelpers.ts'
import { ago, backlinksOf, complete, matchScore, resolveNames, scoresFrom, suggest, vocabularyOf } from './mod.ts'

const storePromise = MarkdownStore.build({
  peopleDirs: [`${FIXTURES_DIR}/people`],
  orgDirs: [`${FIXTURES_DIR}/orgs`],
  projectsDir: `${FIXTURES_DIR}/projects`,
  timeDirs: [`${FIXTURES_DIR}/time`],
})

test({ name: 'vocabulary - a match ranks by how the query sits in the candidate' }, () => {
  assert({
    given:
      'the query "ac" against an exact name, a prefix, a word prefix, a substring, scattered letters, and no match',
    should: 'score 0, 1, 2, 3, 4 and null',
    actual: ['ac', 'Acme Corp', 'Big Acme', 'pacman', 'a plus c', 'xyz'].map((candidate) =>
      matchScore('ac', candidate),
    ),
    expected: [0, 1, 2, 3, 4, null],
  })
})

test({ name: 'vocabulary - people, linked documents, keys, values and tags complete from the store' }, async () => {
  const store = await storePromise
  const vocabulary = await vocabularyOf(store, FIXTURES_DIR)
  assert({
    given: 'a person, an org and a day document by a few letters of their names',
    should: 'come back typed, with their paths and a hint',
    actual: [
      complete(vocabulary, { kind: 'people', query: 'ale' })[0],
      complete(vocabulary, { kind: 'rel', query: 'acme' })[0],
      complete(vocabulary, { kind: 'rel', query: 'weekly sync' })[0],
    ],
    expected: [
      {
        value: 'Alex Rivera',
        type: 'person',
        path: 'people/Alex-Rivera.md',
        hint: 'Platform Partnerships Manager · Meta',
      },
      { value: 'Acme Corp', type: 'org', path: 'orgs/Acme-Corp.md', hint: 'technology' },
      {
        value: 'time/2026/W04/01-20/meeting_Chen-Wei_Weekly-Sync',
        type: 'day',
        path: 'time/2026/W04/01-20/meeting_Chen-Wei_Weekly-Sync.md',
        hint: 'time/2026/W04/01-20',
      },
    ],
  })
  assert({
    given:
      'the keys of the time directory starting with "me", the values of medium there, and tags matching "work/eng"',
    should: 'name the key, include the value in use, and the tag with its count',
    actual: [
      complete(vocabulary, { kind: 'keys', dir: 'time', query: 'me' }).map((item) => item.value),
      complete(vocabulary, { kind: 'values', dir: 'time', key: 'medium', query: '' }).some(
        (item) => item.value === 'Zoom' && item.type === 'value' && (item.count ?? 0) >= 1,
      ),
      complete(vocabulary, { kind: 'tags', query: 'work/eng' }).map((item) => [
        item.value,
        item.type,
        (item.count ?? 0) >= 1,
      ]),
    ],
    expected: [
      ['medium'],
      true,
      [
        ['Work/Engineering', 'tag', true],
        ['Person/Work/Engineering', 'tag', true],
      ],
    ],
  })
  assert({
    given: 'names as a document writes them, one unknown',
    should: 'resolve each to its type and path, or null',
    actual: await resolveNames(store, FIXTURES_DIR, ['Alex Rivera', 'Acme Corp', 'Nobody Here']),
    expected: {
      'Alex Rivera': { type: 'person', path: 'people/Alex-Rivera.md' },
      'Acme Corp': { type: 'org', path: 'orgs/Acme-Corp.md' },
      'Nobody Here': null,
    },
  })
})

test({ name: 'vocabulary - the routes answer the panel' }, async () => {
  const store = await storePromise
  const app = createTestHttpApp([`${FIXTURES_DIR}/people`], { markdownStore: store })
  const completion = await app.request('http://localhost/docs/_api/complete?kind=people&q=ale&limit=1')
  const resolved = await app.request('http://localhost/docs/_api/resolve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ names: ['Acme Corp'] }),
  })
  const unknownKind = await app.request('http://localhost/docs/_api/complete?kind=planets&q=x')
  assert({
    given: 'a completion request, a resolve request, and an unknown kind',
    should: 'answer with items, with the resolved map, and with 400',
    actual: [
      ((await completion.json()) as { items: { value: string }[] }).items.map((item) => item.value),
      (await resolved.json()) as unknown,
      unknownKind.status,
    ],
    expected: [['Alex Rivera'], { resolved: { 'Acme Corp': { type: 'org', path: 'orgs/Acme-Corp.md' } } }, 400],
  })
})

test({ name: 'vocabulary - project completions use the VS Code extension folder rules' }, async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'vocabulary-projects-'))
  try {
    const files = {
      'projects/open/Widget-V2/_project/overview.md': '---\nname: Team Survey\nstatus: completed\n---\n',
      'projects/open/Widget-V2/nested/_project/overview.md': '---\nname: Nested Project\nstatus: open\n---\n',
      'projects/open/.Hidden-Atlas/_project/overview.md': '---\nname: Hidden Atlas\nstatus: open\n---\n',
      'projects/open/Notes.md': '# Notes\n',
      'projects/completed/2025/Atlas/_project/overview.md': '---\nname: Atlas\nstatus: completed\n---\n',
      'projects/hold/Held-Atlas/_project/overview.md': '---\nname: Held Atlas\nstatus: open\n---\n',
      'projects/canceled/Canceled-Atlas/_project/overview.md': '---\nname: Canceled Atlas\nstatus: open\n---\n',
      'projects/whiteboard/Whiteboard-Atlas/_project/overview.md': '---\nname: Whiteboard Atlas\nstatus: open\n---\n',
      'people/Jane-Doe.md': '---\nname: Jane Doe\n---\n',
    }
    for (const [relative, content] of Object.entries(files)) {
      const file = path.join(base, relative)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, content)
    }
    await mkdir(path.join(base, 'projects/open/No-Overview'))
    const store = await MarkdownStore.build({
      peopleDirs: [`${base}/people`],
      orgDirs: [],
      timeDirs: [],
      projectsDir: `${base}/projects`,
    })
    const vocabulary = await vocabularyOf(store, base)
    const expectedProject = {
      value: 'projects/Widget-V2',
      label: 'Widget-V2',
      type: 'project' as const,
      path: 'projects/open/Widget-V2/_project/overview.md',
      hint: 'Open project',
    }
    assert({
      given: 'an open folder whose overview has a different name and completed status',
      should: 'complete the folder name, as the extension does, and insert projects/Folder',
      actual: ['widget v2', 'projects/widget', 'PROJECTS/WIDGET-V2'].map(
        (query) => complete(vocabulary, { kind: 'rel', query })[0],
      ),
      expected: [expectedProject, expectedProject, expectedProject],
    })
    const projects = complete(vocabulary, { kind: 'rel', query: 'projects/' })
    assert({
      given: 'open folders, a hidden folder, a file, a nested overview and projects in every other status directory',
      should: 'offer only visible direct folders under open, even without an overview',
      actual: projects.map((item) => item.value),
      expected: ['projects/No-Overview', 'projects/Widget-V2'],
    })
    assert({
      given: 'a second slash, an overview name, or the name of a completed project',
      should: 'offer no project suggestions',
      actual: ['projects/Widget-V2/', 'projects/open/', 'team survey', 'projects/Atlas'].map((query) =>
        complete(vocabulary, { kind: 'projects', query }),
      ),
      expected: [[], [], [], []],
    })
    assert({
      given: 'selected folder references plus an existing completed project reference',
      should: 'link to the overview or bare folder and preserve historical project resolution',
      actual: await resolveNames(store, base, ['projects/Widget-V2', 'projects/No-Overview', 'projects/Atlas']),
      expected: {
        'projects/Widget-V2': { type: 'project', path: 'projects/open/Widget-V2/_project/overview.md' },
        'projects/No-Overview': { type: 'project', path: 'projects/open/No-Overview' },
        'projects/Atlas': { type: 'project', path: 'projects/completed/2025/Atlas/_project/overview.md' },
      },
    })
    const app = createTestHttpApp([`${base}/people`, `${base}/projects`], { markdownStore: store })
    const response = await app.request('http://localhost/docs/_api/complete?kind=rel&q=projects%2Fwidget&limit=1')
    assert({
      given: 'the Links completion route with a project prefix, and the dedicated project picker',
      should: 'return the same folder completion',
      actual: [await response.json(), complete(vocabulary, { kind: 'projects', query: 'widget' })],
      expected: [{ items: [expectedProject] }, [expectedProject]],
    })
    await mkdir(path.join(base, 'projects/open/Fresh-Atlas'))
    const refreshed = await vocabularyOf(store, base)
    assert({
      given: 'a new empty project folder without a Markdown store update',
      should: 'include it in the next completion request',
      actual: complete(refreshed, { kind: 'rel', query: 'projects/fresh' }).map((item) => item.value),
      expected: ['projects/Fresh-Atlas'],
    })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test({ name: 'vocabulary - linked from: the documents that name a person or an org, newest first' }, async () => {
  const store = await storePromise
  const person = backlinksOf(store, FIXTURES_DIR, 'people/Chen-Wei.md')
  const org = backlinksOf(store, FIXTURES_DIR, 'orgs/Acme-Corp.md')
  assert({
    given: 'a person named in a meeting capture, and an org in its rel',
    should: 'list the capture under both, typed as a day document with its date and the key it came through',
    actual: [
      person.some(
        (item) =>
          item.path === 'time/2026/W04/01-20/meeting_Chen-Wei_Weekly-Sync.md' &&
          item.type === 'day' &&
          item.date === '2026-01-20' &&
          item.via === 'who',
      ),
      org.some((item) => item.path === 'time/2026/W04/01-20/meeting_Chen-Wei_Weekly-Sync.md' && item.via === 'rel'),
      backlinksOf(store, FIXTURES_DIR, 'people/Nobody.md'),
    ],
    expected: [true, true, []],
  })
  const app = createTestHttpApp([`${FIXTURES_DIR}/people`], { markdownStore: store })
  const response = await app.request('http://localhost/docs/_api/backlinks?path=people/Chen-Wei.md&limit=1')
  const body = (await response.json()) as { items: { path: string }[]; total: number }
  assert({
    given: 'the route with a limit of one',
    should: 'answer one item and the total',
    actual: [body.items.length, body.total >= 1],
    expected: [1, true],
  })
})

test({ name: 'vocabulary - the notebook score orders a tie, and the hint says how long ago' }, async () => {
  const store = await storePromise
  const vocabulary = await vocabularyOf(store, FIXTURES_DIR)
  const scoring = new ScoringStore()
  const today = new PlainDate('2026-01-20')
  scoring.recordPersonInteraction('Chen Wei', '2026-01-19', 10, today)
  scoring.recordTagInteraction('Work/Planning', '2026-01-19', today)
  const scores = scoresFrom(
    scoring.getPeopleWithScores(['Chen Wei', 'Casey Arden']),
    scoring.getOrgsWithScores([]),
    scoring.getTagsWithScores([...vocabulary.tags.keys()]),
  )
  const people = complete(vocabulary, { kind: 'people', query: 'c' }, scores, '2026-01-20')
  const tags = complete(vocabulary, { kind: 'tags', query: 'work' }, scores, '2026-01-20')
  assert({
    given: 'two people and two tags that match alike, one of each with a recent interaction',
    should: 'put the scored one first — the alphabet would not — and say when it was',
    actual: [people[0]?.value, people[0]?.hint?.endsWith('yesterday'), tags[0]?.value],
    expected: ['Chen Wei', true, 'Work/Planning'],
  })
  assert({
    given: 'days at several distances',
    should: 'read as today, yesterday, days, weeks, months, years',
    actual: ['2026-01-20', '2026-01-19', '2026-01-10', '2025-12-20', '2025-08-01', '2023-01-01'].map((day) =>
      ago(day, '2026-01-20'),
    ),
    expected: ['today', 'yesterday', '10 days ago', '4 weeks ago', '6 months ago', '3 years ago'],
  })
})

test({ name: 'vocabulary - a person with several names completes once, under any of them' }, async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'vocabulary-aliases-'))
  try {
    for (const dir of ['people', 'orgs', 'projects', 'time']) await mkdir(path.join(base, dir), { recursive: true })
    await writeFile(
      path.join(base, 'people/Jane-Doe.md'),
      '---\nname:\n  - Jane Doe\n  - Janie\nalt: JD\norg: Atlas\ntags: atlas\n---\n',
    )
    const store = await MarkdownStore.build({
      peopleDirs: [`${base}/people`],
      orgDirs: [`${base}/orgs`],
      projectsDir: `${base}/projects`,
      timeDirs: [`${base}/time`],
    })
    const vocabulary = await vocabularyOf(store, base)
    assert({
      given: 'one person file listing three names, searched by each of them',
      should: 'complete as one row every time, and count her tag once',
      actual: [
        ['jane', 'janie', 'jd'].map((query) =>
          complete(vocabulary, { kind: 'people', query }).map((item) => item.value),
        ),
        vocabulary.tags.get('atlas'),
      ],
      expected: [[['Jane Doe'], ['Jane Doe'], ['Jane Doe']], 1],
    })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test({ name: 'vocabulary - a name no one has is offered the person it likely means, by score' }, async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'vocabulary-suggest-'))
  try {
    for (const dir of ['people', 'orgs', 'projects', 'time']) await mkdir(path.join(base, dir), { recursive: true })
    const people: Record<string, string> = {
      'Jane-Doe': 'name: Jane Doe\norg: Acme\ntitle: Head of Ops',
      'Jane-Roe': 'name: Jane Roe\norg: Globex',
      'Janet-Lee': 'name: Janet Lee\ntitle: Designer',
      'Mary-Jane': 'name: Mary Jane',
      'Jose-Ortiz': 'name: José Ortiz',
    }
    for (const [file, yaml] of Object.entries(people)) {
      await writeFile(path.join(base, `people/${file}.md`), `---\n${yaml}\n---\n`)
    }
    const store = await MarkdownStore.build({
      peopleDirs: [`${base}/people`],
      orgDirs: [`${base}/orgs`],
      projectsDir: `${base}/projects`,
      timeDirs: [`${base}/time`],
    })
    const vocabulary = await vocabularyOf(store, base)
    const today = new PlainDate('2026-01-20')
    const scored = (weights: Record<string, number>) => {
      const scoring = new ScoringStore()
      for (const [name, weight] of Object.entries(weights)) {
        scoring.recordPersonInteraction(name, '2026-01-19', weight, today)
      }
      return scoresFrom(scoring.getPeopleWithScores(Object.keys(weights)), [], [])
    }
    const ahead = scored({ 'Jane Doe': 10, 'Jane Roe': 1 })
    const offered = (name: string, scores = ahead) => suggest(vocabulary, name, scores).map((person) => person.value)
    assert({
      given: 'a first name two people share, one of them far ahead on score',
      should: 'offer that one alone, with the org that says who it is',
      actual: suggest(vocabulary, 'Jane', ahead),
      expected: [{ value: 'Jane Doe', type: 'person', path: 'people/Jane-Doe.md', hint: 'Acme' }],
    })
    assert({
      given:
        'the same first name when the two score about the same, and when someone whose name only starts with it scores highest',
      should: 'offer both, the higher score first, and never the longer name',
      actual: [
        offered('Jane', scored({ 'Jane Doe': 5, 'Jane Roe': 6 })),
        offered('Jane', scored({ 'Janet Lee': 20, 'Jane Doe': 1, 'Jane Roe': 1 })),
      ],
      expected: [
        ['Jane Roe', 'Jane Doe'],
        ['Jane Doe', 'Jane Roe'],
      ],
    })
    assert({
      given:
        'a first name and an initial, a slip in the first name, a name written without its accent, someone known by their title, a different last name, a shorter first name, and a name no one has',
      should: 'offer the person each one writes, and no one for a different person',
      actual: [
        ...['Jane R', 'Jnae', 'Jose', 'Jane Smith', 'Jan', 'Priya'].map((name) => offered(name)),
        suggest(vocabulary, 'Janet', ahead)[0]?.hint,
      ],
      expected: [['Jane Roe'], ['Jane Doe'], ['José Ortiz'], [], [], [], 'Designer'],
    })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test({ name: 'vocabulary - the suggestion route answers who a name may mean' }, async () => {
  const store = await storePromise
  const app = createTestHttpApp([`${FIXTURES_DIR}/people`], { markdownStore: store })
  const known = await app.request('http://localhost/docs/_api/suggest?name=Alex')
  const nobody = await app.request('http://localhost/docs/_api/suggest?name=Zebulon')
  assert({
    given: 'a first name one person has, and a name no one has',
    should: 'answer that person with their org, and no one',
    actual: [await known.json(), await nobody.json()],
    expected: [
      { items: [{ value: 'Alex Rivera', type: 'person', path: 'people/Alex-Rivera.md', hint: 'Meta' }] },
      { items: [] },
    ],
  })
})

test({ name: 'vocabulary - a city, region or country reads as where it is; a venue by its name' }, async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'sky-vocabulary-places-'))
  try {
    const places = path.join(base, 'places')
    const write = async (file: string, yaml: string) => {
      await mkdir(path.dirname(path.join(places, file)), { recursive: true })
      await writeFile(path.join(places, file), `---\n${yaml}\n---\n`)
    }
    await write(
      'locations/US/VT.md',
      'name: Vermont\nkind: region\nref: places/US/VT\nlocation:\n  country: US\n  region: VT',
    )
    await write(
      'locations/US/VT/Burlington.md',
      'name: Burlington\nkind: city\nref: places/US/VT/Burlington\nparent: places/US/VT',
    )
    await write('locations/US/VT/Burlington/drink/Sample-Cafe.md', 'name: Sample Cafe\ntype: drink')
    const store = await MarkdownStore.build({ peopleDirs: [], orgDirs: [], placesDir: places, timeDirs: [] })
    const vocabulary = await vocabularyOf(store, base)
    const offered = complete(vocabulary, { kind: 'places', query: 'burl' }).find(
      (item) => item.value === 'places/US/VT/Burlington',
    )
    assert({
      given: 'a saved city, a venue inside it, and a search by the city’s first letters',
      should: 'show the city as where it is in its chip and its suggestion, and the venue by its name',
      actual: {
        chips: await resolveNames(store, base, [
          'places/US/VT/Burlington',
          'places/US/VT/Burlington/drink/Sample-Cafe',
        ]),
        offered: [offered?.label, offered?.hint],
      },
      expected: {
        chips: {
          'places/US/VT/Burlington': {
            type: 'place',
            path: 'places/locations/US/VT/Burlington.md',
            label: 'Burlington, VT, USA',
          },
          'places/US/VT/Burlington/drink/Sample-Cafe': {
            type: 'place',
            path: 'places/locations/US/VT/Burlington/drink/Sample-Cafe.md',
            label: 'Sample Cafe',
          },
        },
        offered: ['Burlington, VT, USA', 'city'],
      },
    })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test({ name: 'vocabulary - attachment rel creates a single backlink per document and yields to who/rel' }, async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'sky-vocabulary-attachments-'))
  try {
    for (const dir of ['people', 'orgs', 'projects', 'time/2026/W24/06-14']) {
      await mkdir(path.join(base, dir), { recursive: true })
    }
    await writeFile(path.join(base, 'people/Jane-Doe.md'), '---\nname: Jane Doe\n---\n')
    await writeFile(path.join(base, 'people/Maya-Lin.md'), '---\nname: Maya Lin\n---\n')
    await writeFile(
      path.join(base, 'time/2026/W24/06-14/journal_Park-Day.md'),
      `---
when: 2026-06-14
who: Jane Doe
attachments:
  - file: 2026-06-14_Kite-1.jpg
    rel: Jane Doe, Maya Lin
  - file: 2026-06-14_Kite-2.mov
    rel: Maya Lin
---

# Park Day
`,
    )
    const store = await MarkdownStore.build({
      peopleDirs: [`${base}/people`],
      orgDirs: [`${base}/orgs`],
      projectsDir: `${base}/projects`,
      timeDirs: [`${base}/time`],
    })
    const janeLinks = backlinksOf(store, base, 'people/Jane-Doe.md')
    const mayaLinks = backlinksOf(store, base, 'people/Maya-Lin.md')
    assert({
      given: 'a journal with Jane in who + attachment rel and Maya in two attachment rel entries',
      should: 'keep Jane via who and list Maya once via attachment',
      actual: {
        jane: janeLinks.map((b) => [b.path, b.via]),
        maya: mayaLinks.map((b) => [b.path, b.via]),
      },
      expected: {
        jane: [['time/2026/W24/06-14/journal_Park-Day.md', 'who']],
        maya: [['time/2026/W24/06-14/journal_Park-Day.md', 'attachment']],
      },
    })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
