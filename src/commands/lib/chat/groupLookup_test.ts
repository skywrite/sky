import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { executeQuery } from '#shared/models/DomainCollection/query/execute.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { resolveContext } from '../../../service/context/mod.ts'
import { createYogaInstance } from '../../../service/graphql/schema.ts'
import { Store } from '../../../service/store.ts'
import { lookupGroup } from './groupLookup.ts'

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-group-lookup-'))
  const [people, groupsDir, time] = ['people', 'groups', 'time'].map((name) => path.join(root, name))
  await Promise.all([people, groupsDir, time].map((dir) => mkdir(dir)))
  const store = await MarkdownStore.build({ peopleDirs: [people], orgDirs: [], groupsDir, timeDirs: [time] })
  const add = (file: string, yaml: string, notes = '') =>
    store.set(path.join(root, file), `---\n${yaml}\n---\n${notes}`)
  add(
    'groups/leads.md',
    'name: Atlas Leads\norg: Atlas\nmembers: [Wrong Person]\ncanvas:\n  connections:\n    - {from: Jane Doe, type: hierarchy, to: Product, label: Leads}\n  positions:\n    - {node: projects/Atlas, x: 30, y: 40}',
    'Decide product strategy.',
  )
  add('groups/empty.md', 'name: Empty Group')
  add('people/Jane.md', 'name: [Jane Doe, JD]\ngroups: [Atlas Leads, ATLAS LEADS, Board]\norgs: { current: [Atlas] }')
  add('people/Jamie.md', 'name: Jamie Example\ngroups: atlas leads')
  const yoga = createYogaInstance(new Store(), store)
  const lookup = (name: string, offset?: number) =>
    lookupGroup(root, { name, offset }, async (url, init) => yoga.handleRequest(new Request(url, init), {}))
  return { root, store, add, lookup, close: () => rm(root, { recursive: true, force: true }) }
}

test('group_lookup reads current members through the real service, including unranked profiles', async () => {
  const f = await fixture()
  try {
    const result = await f.lookup('atlas  leads')
    if (!result.success) throw new Error(result.error)
    assert({
      given: 'an inactive member, an alias and a stale list on the group file',
      should: 'return the two person files with explicit membership and their source paths',
      actual: [
        result.name,
        result.memberCount,
        result.path,
        result.notes,
        result.members.map((p) => [p.name, p.org, p.path]),
      ],
      expected: [
        'Atlas Leads',
        2,
        'groups/leads.md',
        'Decide product strategy.',
        [
          ['Jamie Example', undefined, 'people/Jamie.md'],
          ['Jane Doe', 'Atlas', 'people/Jane.md'],
        ],
      ],
    })
    assert({
      given: 'a connection in this group',
      should: 'show labels, endpoints and standalone links without implying membership',
      actual: [result.connections, result.canvasRefs],
      expected: [
        [{ from: 'Jane Doe', type: 'hierarchy', to: 'Product', label: 'Leads' }],
        ['Jane Doe', 'Product', 'projects/Atlas'],
      ],
    })
    const capped = await executeQuery('{ directory: groups(limit:1) {name} }', f.store)
    assert({
      given: 'a directory query with a limit',
      should: 'report partial results using the query alias',
      actual: capped.truncations,
      expected: [{ field: 'directory', matched: 3, returned: 1, limit: 1, defaulted: false }],
    })
    const ctx = await resolveContext('{ people(where:{name:"Jane Doe"}) {path} }', 1, f.store)
    assert({
      given: 'a profile request with one level of related documents',
      should: 'include the group notes without following the roster',
      actual: ctx.documents.map((d) => path.relative(f.root, d.path)).sort(),
      expected: ['groups/leads.md', 'people/Jane.md'],
    })
    f.add('people/Jane.md', 'name: Jane Doe\ngroups: Board')
    const live = await f.lookup('Atlas Leads')
    const board = await f.lookup('Board')
    const empty = await f.lookup('Empty Group')
    const unknown = await f.lookup('Unknown')
    if (!live.success || !board.success || !empty.success) throw new Error('Missing known group')
    assert({
      given: 'a person changed after the first lookup, a group without notes, and an empty group',
      should: 'reflect changes immediately and distinguish a missing group',
      actual: [live.memberCount, live.connections, board.memberCount, board.path, empty.memberCount, unknown.success],
      expected: [1, result.connections, 1, undefined, 0, false],
    })
    for (let i = 0; i < 51; i++) f.add(`people/Member-${i}.md`, `name: Sample ${i}\ngroups: [Board]`)
    const first = await f.lookup('Board')
    if (!first.success) throw new Error(first.error)
    const last = await f.lookup('Board', first.nextOffset)
    if (!last.success) throw new Error(last.error)
    assert({
      given: 'a roster larger than one tool response',
      should: 'provide every member once across pages',
      actual: [
        first.memberCount,
        first.nextOffset,
        last.nextOffset,
        new Set([...first.members, ...last.members].map((m) => m.path)).size,
      ],
      expected: [52, 50, undefined, 52],
    })
  } finally {
    await f.close()
  }
})

test('Group queries separate explicit references from evidence about members', async () => {
  const f = await fixture()
  try {
    const day = 'time/2026/W06/02-05/actions'
    f.add(`${day}/messages/member.md`, 'from: JD\nto: Jamie Example')
    f.add(`${day}/messages/other.md`, 'from: Jane Doe Junior')
    f.add(`${day}/meetings/linked.md`, 'rel: [{ref: groups/Atlas Leads, reason: Agenda}]')
    f.add(`${day}/meetings/one.md`, 'who: JD, Alex Example')
    f.add(`${day}/meetings/file.md`, 'rel: [groups/leads.md]')
    const query = `{
      explicit: meetings(where:{aboutGroup:"Atlas Leads"}){path}
      members: meetings(where:{involvesGroup:"Atlas Leads"}){path}
      messages(where:{involvesGroup:"Atlas Leads"}){path}
      empty: meetings(where:{involvesGroup:"Empty Group"}){path}
      missing: messages(where:{involvesGroup:"Unknown"}){path}
      people(where:{group:"Atlas Leads"}){path}
    }`
    const result = await executeQuery<Record<string, { path: string }[]>>(query, f.store)
    if (result.errors) throw new Error(JSON.stringify(result.errors))
    assert({
      given: 'an annotated group link, a link by file, an alias, and an unrelated longer name',
      should: 'keep group-level records separate and count each matching record once',
      actual: Object.fromEntries(
        Object.entries(result.data!).map(([key, rows]) => [key, rows.map((row) => path.basename(row.path)).sort()]),
      ),
      expected: {
        explicit: ['file.md', 'linked.md'],
        members: ['one.md'],
        messages: ['member.md'],
        empty: [],
        missing: [],
        people: ['Jamie.md', 'Jane.md'],
      },
    })
    f.add('people/Namesake.md', 'name: [Jules Doe, JD]')
    const ambiguous = await executeQuery<{ meetings: { path: string }[] }>(
      '{ meetings(where:{involvesGroup:"Atlas Leads"}){path} }',
      f.store,
    )
    assert({
      given: 'a nonmember who shares an alias',
      should: 'avoid attributing an ambiguous meeting to a member',
      actual: ambiguous.data?.meetings,
      expected: [],
    })
  } finally {
    await f.close()
  }
})
