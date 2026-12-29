import { afterAll, beforeAll } from 'bun:test'
import { link, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { notebookPaths, ownerNotebookRoots } from '#shared/config/notebookRoots.ts'
import { makeTempDir } from '#shared/fs/mod.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { OwnerNotebook } from '#shared/models/Markdown/Store/owner.ts'
import dayDir from '#shared/nbfs/dayDir.ts'
import { assert, test } from '#test'
import { createHttpApp } from '../handler/http.ts'
import { Store } from '../store.ts'
import { createYogaInstance } from './schema.ts'

const date = '2030-03-05'
const day = path.join('time', dayDir(date))
let home: string
let app: ReturnType<typeof createHttpApp>
let self: ReturnType<typeof notebookPaths>
let owner: ReturnType<typeof ownerNotebookRoots>
let mounted: OwnerNotebook

async function put(file: string, content: string) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content)
}

beforeAll(async () => {
  home = await makeTempDir({ prefix: 'sky-notebooks-' })
  self = notebookPaths('self', path.join(home, 'Sky'), path.join(home, 'Sky-Data'))
  owner = ownerNotebookRoots(home)
  mounted = new OwnerNotebook(owner)
  for (const roots of [self, owner]) {
    const marker = roots.scope === 'self' ? 'Cedar' : 'Birch'
    await put(roots.FILE_ABOUT_ME, marker)
    await put(path.join(roots.DIR_PEOPLE, 'Jane.md'), `---\nname: Jane Doe\n---\n${marker} profile\n`)
    await put(path.join(roots.DIR_BASE, day, 'summary.md'), `${marker} recap\n`)
    await put(
      path.join(roots.DIR_BASE, day, 'journal.md'),
      `---\ntags: [Journal]\nrel: [Jane Doe]\n---\n${marker} journal\n`,
    )
  }
  await put(path.join(self.DIR_BASE, day, 'day.md'), `---\ndate: ${date}\n---\nCedar day\n`)
  await put(path.join(owner.DIR_BASE, day, '../summary.md'), 'Weekly recap')
  await put(path.join(owner.DIR_BASE, day, 'actions/notes/summary.md'), 'Nested recap')
  for (const root of ['agents', 'data', 'datasets', 'state', '.hidden']) {
    await put(path.join(owner.DIR_BASE, root, 'private.md'), 'Private material')
  }
  await symlink(self.FILE_ABOUT_ME, path.join(owner.DIR_ME, 'link.md'))
  await symlink(self.DIR_PEOPLE, path.join(owner.DIR_ME, 'contacts'))
  // Keep the source stable. An atomic edit would detach it and turn the test link into an ordinary file.
  const privateFile = path.join(self.DIR_ME, 'private.md')
  await put(privateFile, 'Cedar private')
  await link(privateFile, path.join(owner.DIR_ME, 'hardlink.md'))
  const markdownStore = await MarkdownStore.buildFromAll(self)
  const store = new Store()
  const docs = { baseDir: self.DIR_BASE, dirs: self.DIRS_MARKDOWN }
  app = createHttpApp({
    store,
    markdownStore,
    markdownBaseDir: docs.baseDir,
    markdownDirs: docs.dirs,
    userDataDir: self.DIR_USER_DATA,
    yoga: createYogaInstance(store, markdownStore, docs),
    ownerNotebook: mounted,
  })
})

afterAll(async () => {
  if (home) await rm(home, { recursive: true, force: true })
})

async function request(route: string, body?: unknown) {
  return app.request(
    'http://localhost' + route,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
  )
}

async function query(graphql: string, scope = 'owner') {
  const response = await request('/graphql' + (scope ? '?scope=' + scope : ''), { query: graphql })
  const json = await response.json()
  if (!response.ok || json.errors) throw new Error(JSON.stringify(json))
  return json.data
}

test('self and owner resolve the same names and dates in independent notebooks', async () => {
  const selection = `{
    person(name:"Jane Doe") { path }
    journals { path day { path } }
    dailySummaries(where: {date:"${date}"}) { date path day { path } }
    resolveRefs(refs:["Jane Doe","./journal","./day"],sourceFilePath:"${path.join(owner.DIR_BASE, day, 'summary.md')}") { path }
    documentContent(path:"me/about.md") { content }
  }`
  const [mine, shared, explicit] = await Promise.all([query(selection, ''), query(selection), query(selection, 'self')])
  assert({
    given: 'one service with a shared summary and journal, and a private neighboring day',
    should: 'bind every lookup to its request and exclude weekly and nested summaries',
    actual: [mine.documentContent, explicit.documentContent, mine.dailySummaries, mine.resolveRefs[1], shared],
    expected: [
      { content: 'Cedar' },
      { content: 'Cedar' },
      [
        {
          date,
          path: path.join(self.DIR_BASE, day, 'summary.md'),
          day: { path: path.join(self.DIR_BASE, day, 'day.md') },
        },
      ],
      { path: null },
      {
        person: { path: path.join(owner.DIR_PEOPLE, 'Jane.md') },
        journals: [{ path: path.join(owner.DIR_BASE, day, 'journal.md'), day: null }],
        dailySummaries: [{ date, path: path.join(owner.DIR_BASE, day, 'summary.md'), day: null }],
        resolveRefs: [
          { path: path.join(owner.DIR_PEOPLE, 'Jane.md') },
          { path: path.join(owner.DIR_BASE, day, 'journal.md') },
          { path: null },
        ],
        documentContent: { content: 'Birch' },
      },
    ],
  })
  const content = await query(`{documentContent(path:${JSON.stringify(shared.dailySummaries[0].path)}){content}}`)
  assert({
    given: 'a path returned by the owner query',
    should: 'read the same file',
    actual: content.documentContent.content,
    expected: 'Birch recap\n',
  })
})

test('owner schema has no mutation or subscription types and self saves still work', async () => {
  const schema = await query('{__schema{mutationType{name} subscriptionType{name}}}')
  const mutation =
    'mutation Edit { alias: saveDocument(path:"me/about.md",content:"Edited",force:true){document{content}} }'
  const response = await request('/graphql?scope=owner', {
    query: 'query Read {allPeople{name}} ' + mutation,
    operationName: 'Edit',
  })
  const denied = await response.json()
  const before = await readFile(self.FILE_ABOUT_ME, 'utf8')
  try {
    const saved = await query(mutation, '')
    assert({
      given: 'an aliased mutation selected by operation name',
      should: 'only allow saving self',
      actual: [
        schema.__schema,
        Boolean(denied.errors?.length),
        before,
        saved.alias.document.content,
        await readFile(owner.FILE_ABOUT_ME, 'utf8'),
      ],
      expected: [{ mutationType: null, subscriptionType: null }, true, 'Cedar', 'Edited', 'Birch'],
    })
  } finally {
    await query('mutation {saveDocument(path:"me/about.md", content:"Cedar", force:true){document{content}}}', '')
  }
})

test('the editor content route can only read owner snapshots', async () => {
  const url = 'http://localhost/docs/_api/content/me/about.md?scope=owner'
  const response = await app.request(url)
  const page = await response.json()
  const denied = await app.request(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: 'Changed', force: true }),
  })
  const link = await request('/docs/_api/content/me/link.md?scope=owner')
  assert({
    given: 'identical relative paths and a link outside the mount',
    should: 'return owner content, refuse the write and keep both files intact',
    actual: [
      page.content,
      denied.status,
      link.status,
      await readFile(self.FILE_ABOUT_ME, 'utf8'),
      await readFile(owner.FILE_ABOUT_ME, 'utf8'),
    ],
    expected: ['Birch', 403, 404, 'Cedar', 'Birch'],
  })
})

test('context, pages, reference expansion and search use the same visible owner documents', async () => {
  const context = await (await request('/context?scope=owner', { query: '{ journals {path} }', depth: 1 })).json()
  const paths = [
    'me/about.md',
    'me/link.md',
    'me/hardlink.md',
    'me/contacts/Jane.md',
    'me/.private.md',
    'agents/private.md',
    'data/private.md',
    'datasets/private.md',
    'state/private.md',
    '.hidden/private.md',
    self.FILE_ABOUT_ME,
    '../../Sky/me/about.md',
  ]
  const pages = await (
    await request('/context/document?scope=owner', { requests: paths.map((path) => ({ path })) })
  ).json()
  const indexed = await query(
    '{documents(where:{bodyContains:"Private material"}){path} documentContent(path:"me/link.md"){path}}',
  )
  const searches = await Promise.all(
    ['/docs/_api/search', '/search/_api'].map(async (route) => {
      const shared = await (await request(route + '?q=Birch&scope=owner')).json()
      const mine = await (await request(route + '?q=Cedar&scope=owner')).json()
      return [
        shared.results.some((r: { relativePath: string }) => r.relativePath === 'me/about.md'),
        mine.results.length,
      ]
    }),
  )
  assert({
    given: 'a mixture of visible files, hidden data, links and escaping paths',
    should: 'keep owner reads inside the same indexed view',
    actual: [
      context.data.documents.map((d: { path: string }) => d.path).sort(),
      pages.data.pages.map((page: { markdown?: string }) => page.markdown ?? 'denied'),
      indexed,
      searches,
    ],
    expected: [
      [path.join(owner.DIR_BASE, day, 'journal.md'), path.join(owner.DIR_PEOPLE, 'Jane.md')].sort(),
      ['Birch', ...paths.slice(1).map(() => 'denied')],
      { documents: [], documentContent: null },
      [
        [true, 0],
        [true, 0],
      ],
    ],
  })
})

test('a day can be shared and withdrawn independently of its summary and journal', async () => {
  const getDays = async () => query('{days{path} dailySummaries{day{path}} journals{day{path}}}')
  const file = path.join(owner.DIR_BASE, day, 'day.md')
  await put(file, `---\ndate: ${date}\n---\nBirch day`)
  const shared = await getDays()
  await rename(file, path.join(home, 'private-day.md'))
  const withdrawn = await getDays()
  const visible = { path: file }
  assert({
    given: 'the same running service before and after the day disappears',
    should: 'remove its query result and nested links while keeping both shared records',
    actual: [shared, withdrawn],
    expected: [
      { days: [visible], dailySummaries: [{ day: visible }], journals: [{ day: visible }] },
      { days: [], dailySummaries: [{ day: null }], journals: [{ day: null }] },
    ],
  })
})

test('owner membership refreshes and a lost mount never falls back to self', async () => {
  const mount = path.dirname(owner.DIR_BASE)
  const hidden = path.join(home, 'detached')
  const extra = path.join(owner.DIR_BASE, 'custom', 'notes.md')
  const initial = await mounted.snapshot()
  const reused = await mounted.snapshot()
  await put(extra, 'First version')
  const text = async () => (await query('{documentContent(path:"custom/notes.md"){content}}')).documentContent?.content
  const first = await text()
  await put(extra, 'Revised version')
  const changed = await text()
  await rename(extra, path.join(home, 'withdrawn.md'))
  const removed = await text()
  await rename(mount, hidden)
  try {
    const status = async (suffix: string) => (await request('/graphql' + suffix, { query: '{allPeople{name}}' })).status
    assert({
      given: 'added, changed and withdrawn documents, then a detached mount or invalid scope',
      should: 'refresh visible content and refuse unavailable or ambiguous requests',
      actual: [
        reused === initial,
        first,
        changed,
        removed,
        await status('?scope=owner'),
        await status('?scope=other'),
        await status('?scope=owner&scope=self'),
        await status(''),
      ],
      expected: [true, 'First version', 'Revised version', undefined, 503, 400, 400, 200],
    })
  } finally {
    await rename(hidden, mount)
  }
  assert({
    given: 'the mount restored',
    should: 'rebuild the owner index',
    actual: (await query('{documentContent(path:"me/about.md"){content}}')).documentContent.content,
    expected: 'Birch',
  })
})
