import { assert, test } from '#test'
import { saveMarkdownCheckbox, toggleMarkdownCheckbox } from './checkbox.ts'

async function withFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
  run: () => Promise<void>,
) {
  const real = globalThis.fetch
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(handler(String(input), init))) as typeof fetch
  try {
    await run()
  } finally {
    globalThis.fetch = real
  }
}

test({ name: 'checkbox - toggles the exact task item while skipping frontmatter, fences, and comments' }, () => {
  const source = [
    '---',
    'title: Atlas Launch',
    'note: |',
    '  - [ ] inside yaml',
    '---',
    '',
    '# Checklist',
    '',
    '<!--',
    '- [ ] commented out',
    '-->',
    '',
    '- [ ] First task',
    '- [X] Done task',
    '  - [ ] Nested task',
    '> - [ ] Quoted task',
    '',
    '```md',
    '- [ ] inside code fence',
    '```',
    '',
  ].join('\n')

  const checkFirst = toggleMarkdownCheckbox(source, 0, true)
  const uncheckSecond = toggleMarkdownCheckbox(source, 1, false)
  const checkNested = toggleMarkdownCheckbox(source, 2, true)
  const checkQuoted = toggleMarkdownCheckbox(source, 3, true)
  const outOfRange = toggleMarkdownCheckbox(source, 4, true)

  assert({
    given: 'a document with frontmatter, comments, nested and quoted tasks, and a code fence',
    should: 'flip only the targeted task item in place and reject out-of-range indices',
    actual: [checkFirst, uncheckSecond, checkNested, checkQuoted, outOfRange],
    expected: [
      source.replace('- [ ] First task', '- [x] First task'),
      source.replace('- [X] Done task', '- [ ] Done task'),
      source.replace('  - [ ] Nested task', '  - [x] Nested task'),
      source.replace('> - [ ] Quoted task', '> - [x] Quoted task'),
      null,
    ],
  })
})

test({ name: 'checkbox - preserves CRLF line endings and loose list spacing' }, () => {
  const crlf = '- [ ] One\r\n\r\n- [x] Two\r\n'
  assert({
    given: 'a loose CRLF checklist',
    should: 'toggle the requested item without altering line endings or blank lines',
    actual: toggleMarkdownCheckbox(crlf, 0, true),
    expected: '- [x] One\r\n\r\n- [x] Two\r\n',
  })
})

test({ name: 'checkbox - saveMarkdownCheckbox retries once on 409 conflict and propagates errors' }, async () => {
  let disk = '- [ ] Alpha\n- [ ] Beta\n'
  let version = 1
  let puts = 0
  let savedVersion: number | null = null

  await withFetch(
    (url, init) => {
      if (url !== '/docs/_api/content/notes/checklist.md') return new Response('not found', { status: 404 })
      if (!init?.method || init.method === 'GET') {
        return Response.json({ content: disk, version })
      }
      puts++
      const body = JSON.parse(String(init.body)) as { content: string; version: number }
      if (puts === 1) {
        // Simulate a concurrent edit to the other checkbox before our first PUT lands.
        disk = '- [ ] Alpha\n- [x] Beta\n'
        version = 2
        return Response.json({ message: 'conflict' }, { status: 409 })
      }
      if (body.version !== version) return Response.json({ message: 'stale' }, { status: 409 })
      disk = body.content
      version = 3
      return Response.json({ relativePath: 'notes/checklist.md', version })
    },
    async () => {
      const result = await saveMarkdownCheckbox('notes/checklist.md', 0, true)
      savedVersion = result.version
    },
  )

  let refused = ''
  await withFetch(
    (_url, init) => {
      if (!init?.method || init.method === 'GET') return Response.json({ content: '- [ ] Read only\n', version: 1 })
      return Response.json({ message: 'The owner notebook is read-only. No changes were saved.' }, { status: 403 })
    },
    async () => {
      try {
        await saveMarkdownCheckbox('notes/locked.md', 0, true)
      } catch (err) {
        refused = err instanceof Error ? err.message : String(err)
      }
    },
  )

  assert({
    given: 'a 409 conflict on first save, then a 403 read-only refusal',
    should: 're-read and merge the checkbox toggle on retry, and surface server refusal messages cleanly',
    actual: { disk, puts, savedVersion, refused },
    expected: {
      disk: '- [x] Alpha\n- [x] Beta\n',
      puts: 2,
      savedVersion: 3,
      refused: 'The owner notebook is read-only. No changes were saved.',
    },
  })
})
