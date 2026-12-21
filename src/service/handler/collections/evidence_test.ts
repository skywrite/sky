import { mkdir, writeFile, readdir, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { utils, write } from 'xlsx'
import { collectionSources, readShared } from '#lib/agents/collectionSources.ts'
import { assert, test } from '#test'
import { first, second, third, fixture, handbook, meeting } from './fixture.ts'
import {
  blank,
  type Review,
  type Links,
  type History,
  type Detail,
  type Matches,
  type Overview,
  type Expansion,
  type Audit,
  type Selection,
  type Recipient,
} from './types.ts'

function pdf(pages: string[]) {
  const kids = pages.map((_, i) => String(4 + 2 * i) + ' 0 R').join(' ')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' + kids + '] /Count ' + pages.length + ' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  for (const [i, text] of pages.entries()) {
    const stream = 'BT /F1 12 Tf 40 700 Td (' + text + ') Tj ET'
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
        (5 + 2 * i) +
        ' 0 R >>',
      '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    )
  }
  let data = '%PDF-1.4\n'
  let table = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n'
  for (const [index, obj] of objects.entries()) {
    table += String(data.length).padStart(10, '0') + ' 00000 n \n'
    data += String(index + 1) + ' 0 obj\n' + obj + '\nendobj\n'
  }
  return (
    data +
    table +
    'trailer\n<< /Size ' +
    (objects.length + 1) +
    ' /Root 1 0 R >>\nstartxref\n' +
    data.length +
    '\n%%EOF\n'
  )
}

function api(env: Awaited<ReturnType<typeof fixture>>) {
  const send = (route: string, body?: unknown) =>
    env.app.request(
      'http://localhost/collections/_api' + (route ? '/' + route : ''),
      body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {},
    )
  async function read<T>(route: string, body?: unknown) {
    const response = await send(route, body)
    if (!response.ok) throw new Error(route + ' ' + response.status + ' ' + (await response.text()))
    return (await response.json()) as T
  }
  async function share(input: Selection, recipient: Recipient) {
    const review = await read<Review>('review', { ...input, who: recipient })
    const result = await read<{ link: string }>('share', { ...input, recipient, revision: review.revision })
    return { ...result, review }
  }
  return { read, share, send, overview: () => read<Overview>(''), sync: () => read('sync', {}) }
}
test('Project documents compose by identity and changes to included collections pause prior grants', async () => {
  const env = await fixture()
  try {
    const { read, send, share, overview } = api(env)
    const source = { ...blank, name: 'Field notes', description: '', include: [first, second] }
    const child = await read<{ id: string }>('save', source)
    const group = await read<{ id: string }>('save', {
      ...blank,
      name: 'Fieldwork',
      description: '',
      children: [child.id],
    })
    const create = async () => {
      const response = await env.app.request('http://localhost/workstreams/_api/create', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          requestId: 'atlas-request',
          title: 'Atlas',
          activities: [
            { id: 'check', title: 'Check the route', state: 'waiting', waitingFor: 'The map' },
            { id: 'independent', title: 'Ask about bookings', state: 'ready' },
            { id: 'blocked', title: 'Prepare timetable', state: 'waiting', waitingFor: 'The bus timetable' },
          ],
          documents: { children: [group.id, child.id], include: [first], exclude: [second] },
        }),
      })
      if (!response.ok) throw new Error(await response.text())
      return (await response.json()) as { id: string }
    }
    const project = await create()
    const retry = await create()
    const primary = (await overview()).collections.filter((c) => c.projectId === project.id)
    const links = await read<Links>('project', { project: project.id })
    const row = primary[0]!
    assert({
      given: 'retries, a shared descendant and a local exclusion',
      should: 'create a single private collection and only count the included document once',
      actual: [retry.id, primary.length, row.count, row.access, links.map((l) => l.id)],
      expected: [project.id, 1, 1, [], [row.id]],
    })
    const unreviewed = await env.projects.readProjectEvidence?.(project.id)
    const { current } = await read<History>('history', { id: row.id })
    await read('history', { id: row.id, approve: current.version })
    const reviewed = await env.projects.readProjectEvidence?.(project.id)
    assert({
      given: 'a private project review',
      should: 'supply only pinned text including readable transcripts and no unreviewed notes',
      actual: [
        unreviewed,
        reviewed?.sources.length,
        reviewed?.sources[0]?.text.includes('Check the trail signs'),
        reviewed?.sources[0]?.edition,
      ],
      expected: [undefined, 1, true, current.version],
    })
    const pinned = current.sources[0]!
    const item = (await env.projects.get(project.id))!
    const body = JSON.stringify({
      revision: item.revision,
      basis: {
        rationale: 'The approved route is shown.',
        citations: [
          {
            collection: row.id,
            version: current.version,
            source: pinned.sourceId,
            revision: pinned.revision,
            title: pinned.item.title,
          },
        ],
      },
    })
    const resume = () =>
      env.app.request('http://localhost/workstreams/_api/' + project.id + '/activities/check/resume', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      })
    const response = await resume()
    const duplicate = await resume()
    const reloaded = await env.projects.get(project.id)
    assert({
      given: 'one pinned source that resolves a single gap and a retry',
      should: 'resume only the selected action and persist its evidence once',
      actual: [response.status, duplicate.status, reloaded?.activities.map((a) => [a.state, a.inputs?.length ?? 0])],
      expected: [
        200,
        409,
        [
          ['ready', 1],
          ['ready', 0],
          ['waiting', 0],
        ],
      ],
    })
    const saved = (await overview()).collections.find((c) => c.id === child.id)!
    const update = { ...source, id: child.id, revision: saved.revision }
    const cycle = await send('save', { ...update, children: [row.id] })
    const removal = await send('remove', { id: child.id, revision: saved.revision })
    await share({ ids: [row.id], mode: 'live', recordings: false }, { name: 'Jane Doe', email: 'jane@example.com' })
    await read('save', { ...update, include: [first, second, handbook] })
    const changed = (await overview()).collections.find((c) => c.id === row.id)!
    assert({
      given: 'a proposed cycle, deletion of an included collection and later expansion of that collection',
      should: 'reject the invalid edits and require a fresh sharing decision on the parent',
      actual: [cycle.status, removal.status, changed.count, changed.access[0]?.paused, changed.access[0]?.count],
      expected: [409, 409, 2, true, 0],
    })
    await env.owner.put(first, meeting('Changed wording'))
    const changedContext = await env.projects.readProjectEvidence?.(project.id)
    assert({
      given: 'changed text and a newly linked document since the last pin',
      should: 'flag the changed version and omit both sources until a new review',
      actual: [changedContext?.sources.length, changedContext?.gaps.some((g) => g.includes('changed'))],
      expected: [0, true],
    })
  } finally {
    await env.close()
  }
})

const terms = 'library/Atlas.md'
const schedule = 'library/Schedule.md'
const draft = {
  ...blank,
  name: 'Atlas review',
  description: '',
  rules: [['text', 'atlas']],
  include: [schedule, first],
  exclude: [handbook, second],
}

test(
  {
    name: 'Project evidence keeps manual membership, opens exact citations, distinguishes partial coverage and compares revisions',
    timeout: 30000,
  },
  async () => {
    const env = await fixture()
    try {
      const { read, send, overview } = api(env)
      const dir = path.join(env.owner.data, 'files/library')
      await mkdir(dir, { recursive: true })
      const last = 'Notice requires forty days'
      const original = pdf([...Array.from({ length: 101 }, (_, i) => 'Section ' + i), last])
      await writeFile(path.join(dir, 'Terms.pdf'), original)
      const book = utils.book_new()
      const sheet = utils.aoa_to_sheet([
        ['Milestone', 'Due', 'USD'],
        ['Launch', '2031-06-02', 4500],
      ])
      sheet['C2'].z = '"$"#,##0'
      utils.book_append_sheet(book, sheet, 'Schedule')
      await writeFile(path.join(dir, 'Dates.xlsx'), write(book, { bookType: 'xlsx', type: 'buffer' }))
      await writeFile(
        path.join(dir, 'Change.docx'),
        zipSync({
          'word/document.xml': strToU8(
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:t>Added notice</w:t></w:p></w:body></w:document>',
          ),
        }),
      )
      await env.owner.put(
        terms,
        '---\ntitle: Atlas Terms\nattachments:\n  - file: Terms.pdf\n---\n\n## Amendment\n\nOriginal wording',
      )
      await env.owner.put(
        schedule,
        '---\ntitle: Schedule\nattachments:\n  - file: Dates.xlsx\n  - file: Change.docx\n  - file: Missing.pdf\n---\n\nDates',
      )
      const project = 'Atlas'
      const empty = await read<Links>('project', { project })
      const { id } = await read<{ id: string }>('save', draft)
      await read('project', { project, id })
      await read('project', { project: 'Widget', id })
      const report = () => read<History>('history', { id, refresh: true })
      const a = await report()
      const b = await report()
      const attached = await read<Matches>('search', { ...blank, q: 'forty days', searchFiles: true, limit: 10 })
      const doc = await read<Detail>('document', { id: terms })
      const spreadsheet = await read<Detail>('document', { id: schedule })
      const text = spreadsheet.files[0].text
      assert({
        given: 'two refreshes, a long PDF, notes, Word and a dated spreadsheet',
        should: 'preserve choices, search to the last page, retain cell addresses, display values and gaps',
        actual: [
          empty,
          a.current.version === b.current.version,
          b.current.sources.map((s) => s.item.id).sort(),
          attached.rows.map((s) => s.id),
          doc.files[0].parts.at(-1),
          text.includes('Schedule!A1:C2'),
          text.includes('B2 2031-06-02'),
          text.includes('C2 $4,500'),
          spreadsheet.files[1].text.includes('Added notice'),
          spreadsheet.item.missing,
        ],
        expected: [
          [],
          true,
          [first, terms, schedule].sort(),
          [terms],
          { label: 'Page 102', text: last },
          true,
          true,
          true,
          true,
          ['Missing.pdf'],
        ],
      })
      await read('inspect', { id: terms, revision: doc.revision, index: 102, read: true })
      await read('gap', { id, label: 'Missing exhibit affects timeline', remove: false })
      await read('history', { id, approve: a.current.version })
      await writeFile(path.join(dir, 'Terms.pdf'), pdf(['New wording', '', 'Replacement']))
      await env.owner.put(third, meeting('Review'))
      const newer = await report()
      const old = await read<Detail>('document', { id: terms, revision: doc.revision })
      const copy = await send(
        'original?' + new URLSearchParams({ id: terms, revision: doc.revision, name: 'Terms.pdf' }),
      )
      await read('inspect', { id: terms, revision: doc.revision, index: 1, read: true })
      const links = await read<Links>('project', { project })
      const unlinked = await read<Links>('project', { project, id, remove: true })
      const other = await read<Links>('project', { project: 'Widget' })
      assert({
        given: 'a revision containing a blank page and an additional meeting',
        should:
          'keep the pinned bytes and read position, flag incomplete extraction and isolate project links from grants',
        actual: [
          newer.changes.added.map((s) => s.item.id),
          newer.changes.changed.map((s) => s.after.coverage),
          newer.changes.changed[0]?.after.issues[0]?.includes('Page 2'),
          old.files[0].parts.at(-1)?.text,
          old.inspected,
          (await copy.text()) === original,
          (await send('history', { id, approve: a.current.version })).status,
          links[0].approved?.version,
          links[0].approved?.sources.find((s) => s.item.id === terms)?.inspected,
          links[0].gaps,
          unlinked,
          other[0].approved?.version,
          (await overview()).collections[0].access,
          !!(await readFile(path.join(env.owner.base, terms))),
        ],
        expected: [
          [third],
          ['partial'],
          true,
          last,
          [102],
          true,
          409,
          a.current.version,
          [102, 1],
          ['Missing exhibit affects timeline'],
          [],
          a.current.version,
          [],
          true,
        ],
      })
      await writeFile(path.join(env.owner.base, 'collections', id + '.md'), 'broken definition')
      const stale = await report()
      const [fallback] = await read<Links>('project', { project: 'Widget' })
      assert({
        given: 'a linked collection with a failed refresh',
        should: 'retain its approved evidence with a warning',
        actual: [fallback.approved?.version, !!fallback.stale],
        expected: [a.current.version, true],
      })
      assert({
        given: 'a broken external edit',
        should: 'return the previous result as stale without approving it',
        actual: [!!stale.stale, stale.current.version, stale.editions.length],
        expected: [true, newer.current.version, 1],
      })
    } finally {
      await env.close()
    }
  },
)

test('Recipient selection, versioned agent reads and offline revocation enforce the reviewed boundary', async () => {
  const env = await fixture()
  try {
    const { read, share, overview, sync, send } = api(env)
    const dir = path.join(env.owner.data, 'files/library')
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'Clause.txt'), 'Terms '.repeat(3400) + 'Notice of cancellation')
    await env.owner.put(
      terms,
      '---\ntitle: Atlas contract\nattachments:\n  - file: Clause.txt\n  - file: Missing-Appendix.pdf\n---\n\nDraft',
    )
    const { id } = await read<{ id: string }>('save', { ...draft, include: [first] })
    const input: Selection = {
      ids: [id],
      mode: 'review',
      recordings: true,
      allowFiles: [[terms, 'Clause.txt']],
      hideFiles: [
        [first, 'Notes.vtt'],
        [first, 'Source.mp4'],
      ],
    }
    const agent = { agent: 'eleanor' }
    const guest = { name: 'Jane Doe', email: 'jane@example.com' }
    const one = await share(input, agent)
    const two = await share({ ids: [id], mode: 'snapshot', recordings: false, withheld: [terms] }, guest)
    const page = await (await env.app.request(two.link, { headers: { 'Tailscale-User-Login': guest.email } })).text()
    await sync()
    const state = path.join(env.guest.data, 'state')
    const [hit] = await collectionSources(env.guest.base, state, 'Atlas contract')
    const part = (offset: number) => readShared(env.guest.base, state, hit.id, hit.version, offset)
    const start = await part(0)
    const end = await part(start?.next ?? 0)
    const files = await readdir(path.join(env.guest.data, 'files/library/Shared'))
    const grants = (await overview()).collections[0].access
    const granted = grants.find((g) => g.agent)!
    assert({
      given: 'the agent gets an attachment and the connection gets only a meeting with its transcript',
      should: 'align the review with delivery, read past the excerpt and omit unapproved files and media',
      actual: [
        one.review.items.find((i) => i.id === first)?.transcripts,
        two.review.items.map((i) => i.id),
        page.includes('Notes.vtt'),
        page.includes('Atlas contract'),
        files.length,
        files[0]?.endsWith('.txt'),
        hit.truncated,
        end?.partial,
        start?.content.includes('Missing-Appendix.pdf'),
        end?.content.includes('Notice of cancellation'),
        end?.next,
      ],
      expected: [[], [first], true, false, 1, true, true, true, false, true, undefined],
    })
    await env.owner.put(third, meeting('New meeting'))
    const access = async () => (await overview()).collections[0].access.find((g) => g.agent)!
    await sync()
    const before = await access()
    const port = env.host.assignmentPort
    env.host.assignmentPort = async () => {
      throw new Error('Offline')
    }
    await read('access', {
      id: granted.id,
      action: 'allow',
      documents: before.pending.map(({ id, revision }) => ({ id, revision })),
    })
    await sync()
    await read('access', { id: granted.id, action: 'revoke' })
    await sync()
    env.host.assignmentPort = port
    await sync()
    const events = await read<Audit[]>('audit', { id })
    assert({
      given: 'an addition approved while offline and a revoke before reconnect',
      should: 'withhold pending deliveries, retract managed versions and retain approval history',
      actual: [
        before.count,
        before.pending.map((i) => i.id),
        await part(0),
        await readdir(path.join(env.guest.base, 'library/Shared')),
        events.some((e) => e.action === 'Revoked'),
        events.some((e) => e.titles.some((t) => t.includes('New meeting'))),
        (await send('access', { id: granted.id, action: 'allow', document: third })).status,
      ],
      expected: [2, [third], undefined, [], true, true, 409],
    })
  } finally {
    await env.close()
  }
})

test('A saved filter cannot quietly expand a live grant', async () => {
  const env = await fixture()
  try {
    const { read, share, send, overview } = api(env)
    const { id } = await read<{ id: string }>('save', { ...draft, include: [first], rules: [] })
    await share({ ids: [id], mode: 'live', recordings: false }, { name: 'Jane Doe', email: 'jane@example.com' })
    const update = {
      ...draft,
      id,
      revision: (await overview()).collections[0].revision,
      exclude: [],
      include: [first],
      rules: [['kind', 'meeting']],
    }
    const impact = await read<Expansion>('impact', update)
    const rejected = await send('save', update)
    await env.owner.put(third, meeting('New'))
    const stale = await send('save', { ...update, confirmation: impact.token })
    const checked = await read<Expansion>('impact', update)
    await read('save', { ...update, confirmation: checked.token })
    assert({
      given: 'a filter edit and another new document during confirmation',
      should: 'bind consent to the affected recipients and exact expansion',
      actual: [
        impact.grants[0].items.map((i) => i.id),
        rejected.status,
        stale.status,
        (await overview()).collections[0].access[0].count,
      ],
      expected: [[second], 409, 409, 3],
    })
  } finally {
    await env.close()
  }
})

test('Editing a grant leaves pending additions private. File access is cumulative and narrows on revoke', async () => {
  const env = await fixture()
  try {
    const { share, read, send, overview } = api(env)
    const { id } = await read<{ id: string }>('save', {
      ...draft,
      rules: [['kind', 'meeting']],
      include: [first],
      exclude: [],
    })
    const { id: other } = await read<{ id: string }>('save', {
      ...draft,
      name: 'Meeting recording',
      rules: [],
      include: [first],
      exclude: [],
    })
    const who = { name: 'Jane Doe', email: 'jane@example.com' }
    const selection: Selection = { ids: [id], recordings: false, mode: 'review', hideFiles: [[first, 'Notes.vtt']] }
    const { link } = await share(selection, who)
    const overlapping = await share({ ids: [other], recordings: true, mode: 'snapshot' }, who)
    await env.owner.put(third, meeting('New'))
    const revised = await share({ ...selection, withheld: [third, second] }, who)
    const report = await overview()
    const grant = report.collections.find((c) => c.id === id)!.access[0]
    const extra = report.collections.find((c) => c.id === other)!.access[0]
    const get = async () => (await env.app.request(link, { headers: { 'Tailscale-User-Login': who.email } })).text()
    const page = await get()
    const overlap = await read<{ items: { id: string }[] }[]>('overlap', { id: extra.id })
    await read('access', { id: extra.id, action: 'revoke' })
    const after = await get()
    const deny = await send('share', { ...selection, revision: overlapping.review.revision, recipient: who })
    const stale = await send('access', {
      id: grant.id,
      action: 'allow',
      documents: [{ id: third, revision: '0'.repeat(64) }],
    })
    assert({
      given: 'two overlapping grants and a pending meeting',
      should: 'show remaining permissions, remove file access, and reject stale approvals',
      actual: [
        grant.pending.map((s) => s.id),
        grant.count,
        revised.review.overlap?.[0].item.recordings,
        overlap[0].items.map((s) => s.id),
        page.includes('Notes.vtt'),
        after.includes('Notes.vtt'),
        after.includes('Source.mp4'),
        after.includes('Summer roadmap'),
        after.includes('A new trail'),
        stale.status,
        deny.status,
      ],
      expected: [[third], 1, ['Source.mp4'], [first], true, false, false, true, false, 409, 409],
    })
  } finally {
    await env.close()
  }
})
