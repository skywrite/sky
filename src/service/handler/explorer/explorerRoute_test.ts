import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { createSlackEmojiStore, emojiVersionOf } from '#lib/emoji/mod.ts'
import { notebookPaths } from '#shared/config/notebookRoots.ts'
import { makeTempDir } from '#shared/fs/mod.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { createExplorerRoutes, type ExplorerDoc, type ExplorerListing, type ExplorerOverview } from './mod.ts'

const ROADMAP_MD = `---
title: Roadmap
tags: atlas; planning
---

# Roadmap

<!-- a note to self that readers never see -->

Ship the pricing page, then the **flat-floor** math.

| Rung | When |
| --- | --- |
| Pricing | Friday |
`

/** A notebook with two roots present, one configured root missing, and a directory outside the roots. */
async function notebook(): Promise<{ base: string; app: ReturnType<typeof createExplorerRoutes> }> {
  const base = await makeTempDir({ prefix: 'sky-explorer-' })
  await mkdir(path.join(base, 'projects', 'Atlas', 'archive'), { recursive: true })
  await mkdir(path.join(base, 'library'), { recursive: true })
  await mkdir(path.join(base, 'journal'), { recursive: true })
  await writeFile(path.join(base, 'projects', 'Atlas', 'Roadmap.md'), ROADMAP_MD)
  await writeFile(path.join(base, 'projects', 'Atlas', 'notes.txt'), 'not markdown')
  await writeFile(path.join(base, 'projects', '.hidden.md'), '# hidden')
  await writeFile(path.join(base, 'projects', 'Zed.md'), '# Zed')
  await writeFile(path.join(base, 'projects', '10-ten.md'), '# Ten')
  await writeFile(path.join(base, 'projects', '2-two.md'), '# Two')
  await writeFile(path.join(base, 'library', 'Reading.md'), '# Reading')
  await writeFile(path.join(base, 'journal', 'about-me.md'), '# Me')
  const markdownDirs = ['projects', 'library', 'people'].map((name) => path.join(base, name))
  return { base, app: createExplorerRoutes({ markdownBaseDir: base, markdownDirs }) }
}

async function json<T>(app: ReturnType<typeof createExplorerRoutes>, url: string): Promise<T> {
  return (await app.request(url)).json() as Promise<T>
}

test({ name: 'explorer - the roots are the configured directories that exist, in order' }, async () => {
  const { app } = await notebook()
  const roots = await json<ExplorerListing>(app, '/dir')

  assert({
    given: 'three configured roots, one of which does not exist',
    should: 'list the two that do, alphabetically, as directories',
    actual: roots,
    expected: {
      path: '',
      entries: [
        { name: 'library', path: 'library', kind: 'dir' },
        { name: 'projects', path: 'projects', kind: 'dir' },
      ],
    },
  })
})

test(
  { name: 'explorer - a directory lists one level: directories first, then markdown, in natural order' },
  async () => {
    const { app } = await notebook()
    const projects = await json<ExplorerListing>(app, '/dir?path=projects')
    const atlas = await json<ExplorerListing>(app, '/dir?path=projects%2FAtlas')

    assert({
      given: 'a root holding a directory, a dotfile, and files whose names carry numbers',
      should: 'put the directory first, order the files by number not by digit, and skip the dotfile',
      actual: projects,
      expected: {
        path: 'projects',
        entries: [
          { name: 'Atlas', path: 'projects/Atlas', kind: 'dir' },
          { name: '2-two.md', path: 'projects/2-two.md', kind: 'file' },
          { name: '10-ten.md', path: 'projects/10-ten.md', kind: 'file' },
          { name: 'Zed.md', path: 'projects/Zed.md', kind: 'file' },
        ],
      },
    })

    assert({
      given: 'a directory holding a subdirectory, a markdown file, and a text file',
      should: 'list the subdirectory and the markdown file only',
      actual: atlas.entries,
      expected: [
        { name: 'archive', path: 'projects/Atlas/archive', kind: 'dir' },
        { name: 'Roadmap.md', path: 'projects/Atlas/Roadmap.md', kind: 'file' },
      ],
    })
  },
)

test({ name: 'explorer - paths outside the roots, or that are not directories, are refused' }, async () => {
  const { app } = await notebook()
  const statuses = await Promise.all(
    [
      '/dir?path=..',
      '/dir?path=journal',
      '/dir?path=projects%2FNope',
      '/dir?path=projects%2FAtlas%2FRoadmap.md',
      '/dir?path=%2Fetc',
    ].map(async (url) => (await app.request(url)).status),
  )

  assert({
    given:
      'the parent of the notebook, a notebook directory that is not a root, a missing directory, a file, and an absolute path',
    should: 'refuse each with the status that says why',
    actual: statuses,
    expected: [403, 403, 404, 404, 400],
  })
})

test({ name: 'explorer - a file comes back rendered, frontmatter aside, comments left out' }, async () => {
  const { app } = await notebook()
  const doc = await json<ExplorerDoc>(app, '/doc?path=projects%2FAtlas%2FRoadmap.md')
  const missing = (await app.request('/doc?path=projects%2FAtlas%2FNope.md')).status
  const outside = (await app.request('/doc?path=journal%2Fabout-me.md')).status

  assert({
    given: 'a markdown file with frontmatter, an HTML comment, emphasis, and a table',
    should: 'keep the frontmatter as written, render the body, and drop the comment',
    actual: {
      path: doc.path,
      frontmatter: doc.frontmatter,
      hasHeading: doc.html.includes('<h1>Roadmap</h1>'),
      hasBold: doc.html.includes('<strong>flat-floor</strong>'),
      hasTable: doc.html.includes('<table>'),
      hasComment: doc.html.includes('note to self'),
    },
    expected: {
      path: 'projects/Atlas/Roadmap.md',
      frontmatter: 'title: Roadmap\ntags: atlas; planning',
      hasHeading: true,
      hasBold: true,
      hasTable: true,
      hasComment: false,
    },
  })

  assert({
    given: 'a file that does not exist, and one outside the roots',
    should: 'answer not found and forbidden',
    actual: [missing, outside],
    expected: [404, 403],
  })
})

test({ name: 'explorer - single newlines inside a paragraph render as line breaks' }, async () => {
  const { base, app } = await notebook()
  await writeFile(
    path.join(base, 'projects', 'Atlas', 'Notes.md'),
    'First paragraph.\n\n100 apples\n200 oranges\n300 pears\n',
  )

  const doc = await json<ExplorerDoc>(app, '/doc?path=projects%2FAtlas%2FNotes.md')

  assert({
    given: 'a paragraph with bare single newlines between lines',
    should: 'preserve them as <br> tags while keeping blank lines as separate paragraphs',
    actual: doc.html.trim(),
    expected: '<p>First paragraph.</p>\n<p>100 apples<br>200 oranges<br>300 pears</p>',
  })
})

test({ name: 'explorer - renders Slack emoji shortcodes and serves cached custom emoji images' }, async () => {
  const base = await makeTempDir({ prefix: 'sky-explorer-emoji-' })
  const stateDir = await makeTempDir({ prefix: 'sky-explorer-emoji-state-' })
  const parrotUrl = 'https://emoji.slack-edge.com/T0SAMPLE01/parrot-wave/1234abcd.gif'
  const gifBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0])
  await mkdir(path.join(base, 'projects', 'Atlas'), { recursive: true })
  await writeFile(
    path.join(base, 'projects', 'Atlas', 'Update.md'),
    'Hi team, :parrot-wave: :wave::skin-tone-3: `:parrot-wave:` sky ai:chat:run\n',
  )
  const slackEmoji = createSlackEmojiStore({
    stateDir,
    initialCatalog: { 'parrot-wave': parrotUrl },
    fetchImage: async () => new Response(gifBytes, { status: 200, headers: { 'content-type': 'image/gif' } }),
  })
  const app = createExplorerRoutes({
    markdownBaseDir: base,
    markdownDirs: [path.join(base, 'projects')],
    slackEmoji,
  })

  const doc = await json<ExplorerDoc>(app, '/doc?path=projects%2FAtlas%2FUpdate.md')
  const version = emojiVersionOf(parrotUrl)
  const expectedSrc = `/explorer/_api/emoji/slack/parrot-wave?v=${version}`
  const imgRes = await app.request(`/emoji/slack/parrot-wave?v=${version}`)
  const missingRes = await app.request('/emoji/slack/does-not-exist')

  assert({
    given: 'a markdown document with custom and standard Slack emojis alongside code and CLI text',
    should: 'render custom emojis as local img tags, expand standard shortcodes, and serve cached emoji bytes',
    actual: {
      hasCustomImg: doc.html.includes(`class="sky-emoji" src="${expectedSrc}" alt=":parrot-wave:"`),
      hasSkinToneUnicode: doc.html.includes('👋🏼'),
      keepsCodeLiteral: doc.html.includes('<code>:parrot-wave:</code>'),
      keepsCommandLiteral: doc.html.includes('sky ai:chat:run'),
      imgStatus: imgRes.status,
      imgContentType: imgRes.headers.get('content-type'),
      imgCacheControl: imgRes.headers.get('cache-control'),
      imgLength: (await imgRes.arrayBuffer()).byteLength,
      missingStatus: missingRes.status,
    },
    expected: {
      hasCustomImg: true,
      hasSkinToneUnicode: true,
      keepsCodeLiteral: true,
      keepsCommandLiteral: true,
      imgStatus: 200,
      imgContentType: 'image/gif',
      imgCacheControl: 'public, max-age=31536000, immutable',
      imgLength: gifBytes.byteLength,
      missingStatus: 404,
    },
  })
})

test(
  { name: 'explorer - overview and meta=1 enrich folders, titles, tags, and recent files from the store' },
  async () => {
    const base = await makeTempDir({ prefix: 'sky-explorer-overview-' })
    await mkdir(path.join(base, 'projects', 'open', 'Atlas'), { recursive: true })
    await mkdir(path.join(base, 'people'), { recursive: true })
    await mkdir(path.join(base, 'library'), { recursive: true })
    await mkdir(path.join(base, 'time', '2026', 'W32', '08-05', 'actions', 'images'), { recursive: true })
    await writeFile(
      path.join(base, 'projects', 'open', 'Atlas', 'overview.md'),
      '---\ntitle: Atlas Brief\ntags: atlas; launch\nupdated: 2026-08-05\n---\n\n# Atlas Brief\n',
    )
    await writeFile(
      path.join(base, 'people', 'Jane-Doe.md'),
      '---\ntitle: Head of Ops\nname: Jane Doe\norg: Acme Labs\n---\n\nPartner.\n',
    )
    await writeFile(path.join(base, 'library', 'Calm-Tools.md'), '# Designing Calm Tools\n')
    await writeFile(
      path.join(base, 'time', '2026', 'W32', '08-05', 'actions', 'images', '09-30_image_Beach-house.md'),
      '---\ntitle: Beach house poster\ncreated: 2026-08-05 09:30\n---\n\n**Prompt:** Sunset postcard.\n',
    )

    const roots = notebookPaths('self', base, base)
    const markdownDirs = ['projects', 'people', 'library', 'time'].map((name) => path.join(base, name))
    const store = await MarkdownStore.buildFromAll(roots)
    const app = createExplorerRoutes({
      markdownBaseDir: base,
      markdownDirs,
      store: () => store,
      platform: 'darwin',
    })

    const overview = await json<ExplorerOverview>(app, 'http://localhost/overview')
    const peopleMeta = await json<ExplorerListing>(app, 'http://localhost/dir?path=people&meta=1')
    const atlasMeta = await json<ExplorerListing>(app, 'http://localhost/dir?path=projects%2Fopen%2FAtlas&meta=1')
    const janeRecent = overview.recent.find((item) => item.path === 'people/Jane-Doe.md')

    assert({
      given:
        'a notebook with indexed projects, people (carrying both name and job title), library, and an image prompt sidecar',
      should:
        'prefer person name over job title, keep image sidecars out of Recently Updated, and enrich folder metadata',
      actual: {
        folderNames: overview.folders.map((folder) => folder.name),
        totalNotes: overview.totalNotes,
        recentPaths: overview.recent.map((item) => item.path).toSorted(),
        janeRecentTitle: janeRecent?.title,
        canReveal: overview.canReveal,
        revealLabel: overview.revealLabel,
        janeEntry: {
          title: peopleMeta.entries[0]?.title,
          subtitle: peopleMeta.entries[0]?.subtitle,
        },
        atlasEntry: {
          title: atlasMeta.entries[0]?.title,
          tags: atlasMeta.entries[0]?.tags,
        },
      },
      expected: {
        folderNames: ['library', 'people', 'projects', 'time'],
        totalNotes: 4,
        recentPaths: ['library/Calm-Tools.md', 'people/Jane-Doe.md', 'projects/open/Atlas/overview.md'],
        janeRecentTitle: 'Jane Doe',
        canReveal: true,
        revealLabel: 'Show in Finder',
        janeEntry: {
          title: 'Jane Doe',
          subtitle: 'Head of Ops · Acme Labs',
        },
        atlasEntry: {
          title: 'Atlas Brief',
          tags: ['atlas', 'launch'],
        },
      },
    })
  },
)

test(
  { name: 'explorer - create writes timestamped notes with collision suffixes and enforces boundaries' },
  async () => {
    const base = await makeTempDir({ prefix: 'sky-explorer-create-' })
    await mkdir(path.join(base, 'projects', 'Atlas'), { recursive: true })
    const fixedClock = new ZonedDateTime('2026-08-05 09:30', 'UTC')
    const app = createExplorerRoutes({
      markdownBaseDir: base,
      markdownDirs: [path.join(base, 'projects')],
      clock: () => fixedClock,
    })

    const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
      app.request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })

    const first = await post('http://localhost/create', { dir: 'projects/Atlas', title: 'Widget V2 Plan' })
    const second = await post('http://localhost/create', { dir: 'projects/Atlas', title: 'Widget V2 Plan' })
    const outside = await post('http://localhost/create', { dir: '../etc', title: 'Escape' })
    const crossSite = await post(
      'http://localhost/create',
      { dir: 'projects/Atlas', title: 'Remote' },
      { Origin: 'https://example.com' },
    )
    const emptyTitle = await post('http://localhost/create', { dir: 'projects/Atlas', title: '   ' })

    const firstBody = (await first.json()) as { path: string; name: string; title: string }
    const secondBody = (await second.json()) as { path: string; name: string; title: string }
    const written = await readFile(path.join(base, firstBody.path), 'utf8')

    assert({
      given: 'two notes created with the same title in the same second, plus boundary violations',
      should: 'create unique timestamped files without overwriting and refuse traversal, cross-site, and blank titles',
      actual: {
        statuses: [first.status, second.status, outside.status, crossSite.status, emptyTitle.status],
        firstName: firstBody.name,
        secondName: secondBody.name,
        hasFrontmatterTitle: written.includes('title: Widget V2 Plan'),
        hasHeading: written.includes('# Widget V2 Plan'),
      },
      expected: {
        statuses: [201, 201, 403, 403, 400],
        firstName: '2026-08-05_093000_Widget-V2-Plan.md',
        secondName: '2026-08-05_093000_Widget-V2-Plan-2.md',
        hasFrontmatterTitle: true,
        hasHeading: true,
      },
    })
  },
)

test(
  { name: 'explorer - reveal opens validated notebook folders locally and refuses remote or outside paths' },
  async () => {
    const base = await makeTempDir({ prefix: 'sky-explorer-reveal-' })
    await mkdir(path.join(base, 'projects'), { recursive: true })
    const revealed: string[] = []
    const app = createExplorerRoutes({
      markdownBaseDir: base,
      markdownDirs: [path.join(base, 'projects')],
      reveal: async (target) => {
        revealed.push(target)
        return { ok: true, label: 'Show in Finder' }
      },
    })

    const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
      app.request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })

    const rootRes = await post('http://localhost/reveal', { path: '' })
    const dirRes = await post('http://localhost/reveal', { path: 'projects' })
    const outsideRes = await post('http://localhost/reveal', { path: '..' })
    const remoteRes = await post('http://demo.tailnet.ts.net/reveal', { path: 'projects' })

    assert({
      given: 'reveal requests for root, projects, parent traversal, and a non-local host',
      should: 'reveal validated local paths and reject traversal and non-local requests',
      actual: {
        statuses: [rootRes.status, dirRes.status, outsideRes.status, remoteRes.status],
        revealed,
      },
      expected: {
        statuses: [200, 200, 403, 403],
        revealed: [path.resolve(base), path.resolve(base, 'projects')],
      },
    })
  },
)
