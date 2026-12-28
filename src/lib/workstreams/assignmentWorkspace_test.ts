import { link, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { asSchema } from 'ai'
import { assert, test } from '#test'
import { assignmentWorkspace, noteInput, workspaceInput, type AssignmentWorkspace } from './assignmentWorkspace.ts'

async function fixture(run: (files: AssignmentWorkspace, local: string) => Promise<void>) {
  const local = await mkdtemp(join(tmpdir(), 'sky-private-work-'))
  try {
    await run(assignmentWorkspace(local, 'atlas', 'brief'), local)
  } finally {
    await rm(local, { recursive: true, force: true })
  }
}

test('Inspecting a private workspace for Chat is read-only even on the first visit', async () => {
  await fixture(async (files, local) => {
    const missing = await files.inspect()
    const before = await readdir(local)
    await files.saveNote('Reviewed the Atlas samples.')
    const listing = await files.inspect()
    const names = 'entries' in listing ? listing.entries : []
    const page = await files.inspect(names[0])
    const rejected = await files.inspect('../other.md')
    assert({
      given: 'an absent folder, then a saved note and an attempted parent read',
      should: 'create nothing on inspection and read only the workspace',
      actual: ['error' in missing, before, 'content' in page && page.content, 'error' in rejected],
      expected: [true, [], 'Reviewed the Atlas samples.\n', true],
    })
  })
})

test('Private workspace changes survive new attempts and refuse stale or ambiguous operations', async () => {
  await fixture(async ({ request, directory }, local) => {
    const path = 'observations.md'
    const destination = 'archive/results.md'
    const write = { op: 'write' as const, path, content: 'red red' }
    const original = await request(write)
    if (!('version' in original) || !original.version) throw new Error('Expected a version on creation.')
    const version = original.version
    const conflict = await request({ ...write, content: 'overwrite' })
    const ambiguous = await request({ op: 'edit', path, version, find: 'red', replacement: 'blue' })
    const added = await request({ op: 'append', path, version, content: ' green' })
    if (!('version' in added) || !added.version) throw new Error('Expected a version on append.')
    const stale = await request({ ...write, version })
    const edited = await request({ op: 'edit', path, version: added.version, find: 'green', replacement: 'blue' })
    if (!('version' in edited) || !edited.version) throw new Error('Expected a version on edit.')
    await request({ op: 'mkdir', path: 'archive' })
    await request({ op: 'write', path: 'taken.md', content: 'keep' })
    const move = { op: 'move' as const, path, version: edited.version, destination }
    const occupied = await request({ ...move, destination: 'taken.md' })
    const moved = await request(move)
    const next = assignmentWorkspace(local, 'atlas', 'brief')
    const read = await next.request({ op: 'read', path: destination })
    const replaced = await next.request({ ...write, path: destination, version: edited.version, content: 'final' })
    assert({
      given: 'a new attempt after several edits and a rename',
      should: 'preserve the live version and both files without replacing any conflicting destination',
      actual: [
        [conflict, ambiguous, stale, occupied].every((result) => 'error' in result),
        'moved' in moved,
        'content' in read && read.content,
        'saved' in replaced,
        await readFile(join(directory, destination), 'utf8'),
        await readFile(join(directory, 'taken.md'), 'utf8'),
        await next.request({ op: 'list' }),
      ],
      expected: [
        true,
        true,
        'red red blue',
        true,
        'final',
        'keep',
        { entries: ['archive/', 'taken.md'], next: undefined },
      ],
    })
  })
})

test('Workspace notes are private to the original assignment and recoverable beyond the context window', async () => {
  await fixture(async (files, local) => {
    const first = 'A'.repeat(11_999) + '🌐'
    await files.request({ op: 'append', path: 'notes.md', content: first })
    await files.saveNote('Check the blue sample.')
    const next = assignmentWorkspace(local, 'atlas', 'brief')
    const resumed = await next.recall()
    const tail = resumed && 'notes' in resumed ? resumed.notes : undefined
    const page = await next.request({ op: 'read', path: 'notes.md' })
    if (!tail || !('recent' in tail) || !('content' in page) || !page.content)
      throw new Error('Expected private working notes.')
    const end = await next.request({ op: 'read', path: 'notes.md', offset: page.next, version: page.version })
    const changed = assignmentWorkspace(local, 'atlas', 'new')
    const another = assignmentWorkspace(local, 'other', 'brief')
    assert({
      given: 'more than one page of notes and a new process, project or brief',
      should: 'only restore the relevant tail and let the worker recover the complete original text',
      actual: [
        tail.truncated,
        tail.recent.length,
        tail.recent.endsWith('Check the blue sample.\n'),
        page.content.length,
        'content' in end && page.content + (end.content ?? '') === first + 'Check the blue sample.\n',
        await changed.recall(),
        await another.recall(),
      ],
      expected: [true, 4000, true, 11_999, true, undefined, undefined],
    })
  })
})

test('Recovery discovers private files even if no handoff or note was saved', async () => {
  await fixture(async (files, local) => {
    await files.request({ op: 'mkdir', path: 'samples' })
    const names = Array.from({ length: 15 }, (_, n) => 'entry-' + String(n).padStart(2, '0') + '.txt')
    for (const path of names) await writeFile(join(files.directory, path), 'private observations')
    const next = assignmentWorkspace(local, 'atlas', 'brief')
    const state = await next.recall()
    if (!state || !('entries' in state)) throw new Error('Expected an initial workspace listing.')
    const rest = await next.request({ op: 'list', offset: state.next })
    assert({
      given: 'a folder and files from a local program, without notes',
      should: 'resume with just the first names and a cursor to discover the rest',
      actual: [
        state.entries.length,
        state.notes,
        JSON.stringify(state).includes('private observations'),
        'entries' in rest && [...state.entries, ...rest.entries],
      ],
      expected: [12, undefined, false, [...names, 'samples/']],
    })
  })
})

test('Private workspace tools cannot reach host paths, links or special content', async () => {
  await fixture(async (files, local) => {
    await files.request({ op: 'list' })
    const other = join(local, 'outside.txt')
    await writeFile(other, 'unchanged')
    await symlink(local, join(files.directory, 'elsewhere'))
    await symlink(other, join(files.directory, 'notes.md'))
    await link(other, join(files.directory, 'alias'))
    await writeFile(join(files.directory, 'raw'), Buffer.from([0, 1]))
    await writeFile(join(files.directory, 'big'), 'b'.repeat(1024 * 1024 + 1))
    const unsafe = [
      '../outside.txt',
      other,
      'one/../two',
      '.secret',
      'folder\\escape',
      'elsewhere/outside.txt',
      'notes.md',
      'alias',
      'raw',
      'big',
    ]
    const accepted: string[] = []
    for (const path of unsafe) {
      const read = await files.request({ op: 'read', path })
      const write = await files.request({ op: 'append', path, content: 'x' })
      if (!('error' in read) || !('error' in write)) accepted.push(path)
    }
    const escaped = await files.request({ op: 'write', path: 'elsewhere/new.txt', content: 'x' })
    const root = assignmentWorkspace(local, 'alternate', 'brief')
    await symlink(local, root.directory)
    const automatic = await files.recall()
    const rootWrite = await root.saveNote('test')
    assert({
      given: 'untrusted paths, symlinked ancestors or notes, hard links, binary and oversized files',
      should: 'refuse reads, writes and automatic recall without returning the contents or changing the source',
      actual: [
        accepted,
        'error' in escaped,
        !!automatic && 'notes' in automatic && !!automatic.notes && 'error' in automatic.notes,
        'error' in rootWrite,
        await readFile(other, 'utf8'),
      ],
      expected: [[], true, true, true, 'unchanged'],
    })
  })
})

test('Workspace tool schemas have strict object roots', async () => {
  const schemas = await Promise.all([asSchema(workspaceInput).jsonSchema, asSchema(noteInput).jsonSchema])
  assert({
    given: 'a provider that requires a single object and a request containing a destructive operation',
    should: 'nest variants below the object root and reject deletion',
    actual: [
      schemas.every((schema) => schema.type === 'object' && !schema.anyOf && !schema.oneOf && !schema.allOf),
      workspaceInput.safeParse({ request: { op: 'delete', path: 'notes.md' } }).success,
      noteInput.safeParse({ note: '  ' }).success,
    ],
    expected: [true, false, false],
  })
})

test('Workspace photos cannot cross the assignment directory or follow links', async () => {
  await fixture(async (files, local) => {
    await files.saveNote('Atlas')
    await writeFile(join(local, 'outside.jpg'), 'outside')
    await symlink(join(local, 'outside.jpg'), join(files.directory, 'linked.jpg'))
    await symlink(local, join(files.directory, 'parent'))
    await link(join(local, 'outside.jpg'), join(files.directory, 'hard.jpg'))
    const names = [
      '../outside.jpg',
      'linked.jpg',
      'parent/outside.jpg',
      'hard.jpg',
      'notes.md',
      'https://example.com/map.png',
    ]
    assert({
      given: 'a path escape, linked files, notes and an external URL',
      should: 'read none of them',
      actual: await Promise.all(names.map((name) => files.photo(name))),
      expected: names.map(() => undefined),
    })
  })
})
