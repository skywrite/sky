import { afterAll, beforeAll } from 'bun:test'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { createResearchTools } from '#commands/all/ai/research/lib/tools.ts'
import type { CommandService } from '#commands/mod.ts'
import { createServer } from '#service/server.ts'
import { ownerNotebookRoots } from '#shared/config/notebookRoots.ts'
import { OwnerNotebook } from '#shared/models/Markdown/Store/owner.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import MarkdownSelectorTask from './sel.ts'

let testDir: string
let owner: OwnerNotebook
let server: ReturnType<typeof createServer>

beforeAll(async () => {
  // realpath so watcher/path comparisons see symlink-free paths (macOS /tmp and /var are symlinks into /private)
  testDir = await mkdtemp(path.join(realpathSync(os.tmpdir()), 'notebook-sel-test-'))
  const dirs = {
    people: path.join(testDir, 'people'),
    peopleOld: path.join(testDir, 'people-old'),
    orgs: path.join(testDir, 'orgs'),
    projects: path.join(testDir, 'projects'),
    places: path.join(testDir, 'places'),
    time: path.join(testDir, 'time'),
  }
  await Promise.all(Object.values(dirs).map((dir) => mkdir(dir, { recursive: true })))
  await writeFile(
    path.join(dirs.people, 'alice.md'),
    `---
name: Alice Smith
org: Acme Corp
title: Engineer
tags:
  - tech
---

# Alice Smith
`,
  )
  await writeFile(
    path.join(dirs.orgs, 'acme.md'),
    `---
name: Acme Corp
sector: Technology
site: https://acme.example.com
tags:
  - Organization/Company
---

# Acme Corp
`,
  )
  const roots = ownerNotebookRoots(testDir)
  owner = new OwnerNotebook(roots)
  await mkdir(roots.DIR_ME, { recursive: true })
  await mkdir(roots.DIR_PEOPLE, { recursive: true })
  await writeFile(path.join(roots.DIR_PEOPLE, 'Jane.md'), '---\nname: Jane Doe\n---\nBirch profile')
  await writeFile(roots.FILE_ABOUT_ME, '---\ntags: [Journal]\n---\nBirch notes <!-- private comment -->')
  server = createServer({
    ownerNotebook: owner,
    port: 0,
    markdownDirs: Object.values(dirs),
    paths: dirs,
    enableFileWatcher: false,
    markdownStoreConfig: {
      peopleDirs: [dirs.people],
      orgDirs: [dirs.orgs],
    },
  })
  await server.start()
})

afterAll(async () => {
  server?.stop()
  if (testDir) await rm(testDir, { recursive: true, force: true })
})

function createMockContext(baseDir: string) {
  const logs: string[] = []
  return {
    logs,
    context: {
      config: { DIR_BASE: baseDir } as Record<string, unknown>,
      output: {
        log: (msg: string) => logs.push(msg),
        error: (msg: string) => logs.push(msg),
        warn: (msg: string) => logs.push(msg),
      },
      compositionDepth: 0,
    },
  }
}

async function runSel(overrides: { graphql?: string; dsl?: string; json?: boolean; scope?: string; server?: string }) {
  const { logs, context } = createMockContext(testDir)
  const result = await new MarkdownSelectorTask().run({
    args: {
      scope: overrides.scope,
      graphql: overrides.graphql,
      dsl: overrides.dsl,
      server: overrides.server ?? `localhost:${server.port}`,
      raw: false,
      json: overrides.json ?? false,
      limit: undefined,
    },
    context,
    tasks: null,
    rawArgs: {},
  } as any)
  return { result, logs }
}

test('markdown:sel --server queries GraphQL via HTTP', async () => {
  const { result } = await runSel({ graphql: '{ people { name path } }' })
  assert({
    given: 'a running server with test data and --server flag',
    should: 'return 1 person matching alice.md',
    actual: [result.status, result.data?.count, result.data?.paths[0]?.includes('alice.md')],
    expected: ['success', 1, true],
  })
})

test('markdown:sel --server with org query', async () => {
  const { result } = await runSel({ graphql: '{ orgs { name kind path } }' })
  assert({
    given: 'a running server with org data',
    should: 'return 1 org',
    actual: [result.status, result.data?.count],
    expected: ['success', 1],
  })
})

test('markdown:sel --server with --json flag', async () => {
  const { result, logs } = await runSel({ graphql: '{ people { name } }', json: true })
  assert({
    given: 'a --json flag with --server',
    should: 'output JSON and include data in result',
    actual: [logs.length > 0 && logs[0].includes('Alice Smith'), result.data?.data != null],
    expected: [true, true],
  })
})

test('markdown:sel --server accepts --dsl via transpilation', async () => {
  const { result } = await runSel({ dsl: 'person' })
  assert({
    given: '--server with --dsl',
    should: 'transpile DSL to GraphQL and query server',
    actual: result.status,
    expected: 'success',
  })
})

test('markdown:sel --server hoists misplaced filter args before execution', async () => {
  // Stored context queries from before the hoist existed replay through markdown:sel;
  // without normalization this fails validation ("Unknown argument \"org\"") and salvage would drop the selection.
  const { result, logs } = await runSel({ graphql: '{ people(org: "Acme Corp") { name path } }' })
  assert({
    given: 'a query with a filter key in field-argument position',
    should: 'hoist it into where and return full results without dropping selections',
    actual: [
      result.status,
      result.data?.paths[0]?.includes('alice.md'),
      logs.some((l) => l.includes('Dropped invalid selection')),
    ],
    expected: ['success', true, false],
  })
})

test('research follows scoped results through the selector and page service', async () => {
  const trace = { sources: new Set<string>() }
  const tools = createResearchTools({
    tasks: {
      run: async (_command: string, args: { graphql: string; scope?: string }) =>
        (await runSel({ graphql: args.graphql, scope: args.scope })).result,
    } as unknown as CommandService,
    trace,
    baseDir: testDir,
    contextTokens: 1000,
    today: new PlainDate('2030-03-05'),
    loadStore: async () => {
      throw new Error('Unexpected self lookup')
    },
    fetchPages: async () => {
      throw new Error('Unexpected self read')
    },
    owner: {
      notebook: owner,
      fetchPages: async (requests) => {
        const response = await fetch(`http://localhost:${server.port}/context/document?scope=owner`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ requests }),
        })
        return (await response.json()).data.pages
      },
    },
  })
  const result = await tools.notebook_query.execute({ scope: 'owner', graphql: '{journals{path}}' })
  if (!('documents' in result) || !result.documents.length) throw new Error(JSON.stringify(result))
  const first = result.documents[0]
  const more = await tools.notebook_read.execute({ path: first.path, find: 'Birch' })
  const person = await tools.person_lookup.execute({ scope: 'owner', name: 'Jane' })
  const different = await tools.notebook_read.execute({ path: first.path, scope: 'self' })
  const bad = await runSel({ graphql: '{ people {path} }', scope: 'other' })
  assert({
    given: 'an owner journal, its returned citation, and invalid or conflicting scopes',
    should: 'page the owner text only, strip comments and reject ambiguous reads',
    actual: [
      first.path,
      first.markdown.includes('Birch'),
      first.markdown.includes('private comment'),
      'markdown' in more && more.markdown.includes('Birch'),
      'matches' in person && person.matches[0]?.path,
      [...trace.sources],
      'error' in different,
      bad.result.status === 'success',
    ],
    expected: [
      'owner:me/about.md',
      true,
      false,
      true,
      'owner:people/Jane.md',
      ['owner:me/about.md', 'owner:people/Jane.md'],
      true,
      false,
    ],
  })
})

test('an older service cannot silently answer an owner request from self', async () => {
  let requests = 0
  const legacy = createHttpServer((_request, response) => {
    requests++
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ data: { people: [{ path: 'people/self.md' }] } }))
  })
  await new Promise<void>((resolve) => legacy.listen(0, '127.0.0.1', resolve))
  try {
    const address = legacy.address()
    if (!address || typeof address === 'string') throw new Error('Expected test server port')
    const { result } = await runSel({ graphql: '{people{path}}', scope: 'owner', server: `127.0.0.1:${address.port}` })
    const mutation = await runSel({
      graphql: 'mutation Edit { change: saveDocument(path:"me/about.md", content:"change"){saved} }',
      scope: 'owner',
      server: `127.0.0.1:${address.port}`,
    })
    assert({
      given: 'a service that ignores the scope parameter',
      should: 'reject unconfirmed results and never send an owner mutation',
      actual: [
        result.status === 'success',
        result.message?.includes('did not confirm'),
        mutation.result.message?.includes('read-only'),
        requests,
      ],
      expected: [false, true, true, 1],
    })
  } finally {
    legacy.close()
  }
})
