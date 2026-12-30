import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { archivedAgentApp } from '#test/archivedAgentApp.ts'
import { compileAppPayload, createAppsStore, slugifyAppTitle } from './apps.ts'
import { createRenderViewTool, inspectSlideDeckCode } from './chatTool.ts'

const VALID_APP_CODE = `
import { MetricStrip, RingGauge, Stack } from '@sky/view'
export default function View({ data }: { data: { protein: number } }) {
  return (
    <Stack gap="md">
      <MetricStrip items={[{ label: 'Protein', value: data.protein + 'g', tone: 'positive' }]} />
      <RingGauge items={[{ label: 'Daily Protein', value: data.protein, target: 180 }]} />
    </Stack>
  )
}
`

test({ name: 'createAppsStore persists, updates, compiles, and trashes kept apps cleanly' }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-apps-store-'))
  const trashed: string[] = []
  let tick = 0
  const store = createAppsStore(path.join(root, 'apps'), () => `2026-04-01T10:0${tick++}:00Z`)

  try {
    const saved = await store.save({
      title: 'Weekly Cut Dashboard',
      summary: 'Daily protein, steps, and 7-day scale trend.',
      ownerKey: 'atlas',
      ownerName: 'Atlas',
      source: 'chat',
      code: VALID_APP_CODE,
      data: JSON.stringify({ protein: 148 }),
    })

    const updated = await store.save({
      slug: saved.slug,
      title: 'Weekly Cut Dashboard',
      summary: 'Updated after dinner log.',
      ownerKey: 'atlas',
      ownerName: 'Atlas',
      source: 'chat',
      code: VALID_APP_CODE,
      data: JSON.stringify({ protein: 176 }),
    })

    const listed = await store.list('atlas')
    const compiled = await compileAppPayload(updated)
    const removed = await store.remove(saved.slug, async (filePath) => {
      trashed.push(path.basename(filePath))
      await rm(filePath)
    })
    const afterRemove = await store.list()

    assert({
      given: 'a valid app saved, updated, compiled, and moved to Trash',
      should: 'preserve createdAt across revisions, update revision hash, compile RingGauge, and trash cleanly',
      actual: {
        slug: saved.slug,
        createdPreserved: saved.createdAt === updated.createdAt,
        revisionChanged: saved.revision !== updated.revision,
        listedCount: listed.length,
        compiledOk: compiled.ok && compiled.payload.data.protein === 176,
        removed,
        trashed,
        afterCount: afterRemove.length,
      },
      expected: {
        slug: 'weekly-cut-dashboard',
        createdPreserved: true,
        revisionChanged: true,
        listedCount: 1,
        compiledOk: true,
        removed: true,
        trashed: ['weekly-cut-dashboard.json'],
        afterCount: 0,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('Kept apps cannot expose or mutate a previous agent publication by slug', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-archive-'))
  try {
    const store = createAppsStore(path.join(root, 'apps'), undefined, path.join(root, 'files'))
    const slug = 'atlas-board'
    const prior = await archivedAgentApp(store, {
      slug,
      ownerKey: 'atlas',
      source: 'agent',
      title: 'Board',
      code: VALID_APP_CODE,
    })
    const trashed: string[] = []
    const move = async (file: string) => trashed.push(file)
    const rejected = (operation: Promise<unknown>) =>
      operation.then(
        () => false,
        () => true,
      )
    assert({
      given: 'a snapshot saved before server apps',
      should: 'reserve its slug and leave its data intact for migration only',
      actual: [
        await store.get(slug),
        await store.list('atlas'),
        await store.patchDeckEdits(slug, null),
        await rejected(store.addMedia(slug, { name: 'tile.png', bytes: new Uint8Array([1]) })),
        await store.removeMedia(slug, 'tile', move),
        await rejected(store.save({ slug, source: 'chat', title: 'Other', code: VALID_APP_CODE })),
        await store.remove(slug, move),
        trashed,
        (await store.migration.get(slug))?.revision,
        (await store.migration.list('atlas')).map((item) => item.slug),
      ],
      expected: [null, [], null, true, null, true, false, [], prior.revision, [slug]],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test({ name: 'createAppsStore rejects disallowed imports and slugifyAppTitle avoids reserved slugs' }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-apps-reject-'))
  const store = createAppsStore(path.join(root, 'apps'))
  let rejected = false
  try {
    await store.save({
      title: 'Bad App',
      source: 'chat',
      code: `import fs from 'node:fs'; export default function View() { return <div>{String(fs)}</div> }`,
    })
  } catch (err) {
    rejected = err instanceof Error && err.message.includes('Disallowed import')
  } finally {
    await rm(root, { recursive: true, force: true })
  }

  assert({
    given: 'malicious imports and reserved titles',
    should: 'reject unsafe apps at save time and avoid reserved route slugs',
    actual: [rejected, slugifyAppTitle('New'), slugifyAppTitle('Cash Outlook 2027!')],
    expected: [true, 'view-app', 'cash-outlook-2027'],
  })
})

test({ name: 'createRenderViewTool auto-saves SlideDeck views into AppsStore with slide metadata' }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-render-slides-'))
  const apps = createAppsStore(path.join(root, 'apps'), () => '2026-12-28 10:00 UTC')
  const tool = createRenderViewTool(undefined, undefined, true, apps)
  const deckCode = `
import { Slide, SlideDeck } from '@sky/view'
export default function View() {
  return (
    <SlideDeck title="Board Deck">
      <Slide layout="cover" title="Atlas Labs" />
      <Slide layout="content" title="Q1 Plan" />
      <Slide layout="decision" title="Hire Two Engineers" />
    </SlideDeck>
  )
}
`
  try {
    const exec = tool.execute!
    const ctx = {
      toolCallId: 'call-1',
      messages: [],
      abortSignal: new AbortController().signal,
    } as unknown as Parameters<typeof exec>[1]
    const chartRes = (await exec({ title: 'Quick Metrics', code: VALID_APP_CODE }, ctx)) as Record<string, unknown>
    const deckCreated = (await exec({ title: 'Board Deck', code: deckCode }, ctx)) as Record<string, unknown>
    const deckUpdated = (await exec({ title: 'Board Deck', code: deckCode }, ctx)) as Record<string, unknown>
    const stored = await apps.list()

    assert({
      given: 'a plain view and two renders of a 3-slide SlideDeck',
      should: 'leave plain views ephemeral and auto-save/update SlideDecks in AppsStore with slide metadata',
      actual: {
        inspectPlain: inspectSlideDeckCode(VALID_APP_CODE),
        inspectDeck: inspectSlideDeckCode(deckCode),
        chartKind: chartRes.kind,
        createdMeta: {
          ok: deckCreated.ok,
          kind: deckCreated.kind,
          slug: deckCreated.slug,
          url: deckCreated.url,
          action: deckCreated.action,
          slideCount: deckCreated.slideCount,
        },
        updatedAction: deckUpdated.action,
        storedEntries: stored.map((item) => ({ slug: item.slug, kind: item.kind })),
      },
      expected: {
        inspectPlain: { isDeck: false, slideCount: 0 },
        inspectDeck: { isDeck: true, slideCount: 3 },
        chartKind: undefined,
        createdMeta: {
          ok: true,
          kind: 'slides',
          slug: 'board-deck',
          url: '/slides/board-deck',
          action: 'created',
          slideCount: 3,
        },
        updatedAction: 'updated',
        storedEntries: [{ slug: 'board-deck', kind: 'slides' }],
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test(
  { name: 'createAppsStore manages deckEdits, sanitized media assets, Trash cleanup, and render_view images' },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-apps-media-'))
    const apps = createAppsStore(
      path.join(root, 'state/apps'),
      () => '2026-12-28 11:00 UTC',
      path.join(root, 'files/apps'),
    )
    const trashed: string[] = []
    const moveToTrash = async (filePath: string) => {
      trashed.push(path.basename(filePath))
      await rm(filePath, { recursive: true, force: true })
    }

    try {
      const heroPath = path.join(root, 'studio-banner.svg')
      await writeFile(
        heroPath,
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60" onclick="evil()"><script>alert(1)</script><rect width="120" height="60" fill="#1e293b"/></svg>',
        'utf8',
      )

      const deckCode = `
import { Slide, SlideDeck, SlideMedia } from '@sky/view'
export default function View() {
  return (
    <SlideDeck title="Studio Showcase">
      <Slide layout="cover" backgroundImageId="hero" title="Studio Showcase" />
      <Slide layout="split" title="Visual Detail"><SlideMedia id="hero" caption="Studio banner" /></Slide>
    </SlideDeck>
  )
}`
      const renderTool = createRenderViewTool(undefined, undefined, true, apps, { notebookDir: root })
      const exec = renderTool.execute!
      const ctx = {
        toolCallId: 'call-img',
        messages: [],
        abortSignal: new AbortController().signal,
      } as unknown as Parameters<typeof exec>[1]

      const res = (await exec(
        {
          title: 'Studio Showcase',
          code: deckCode,
          images: [
            { id: 'hero', path: 'studio-banner.svg', alt: 'Studio banner' },
            { id: 'missing', path: 'does-not-exist.png' },
          ],
        },
        ctx,
      )) as {
        ok: boolean
        slug?: string
        warnings?: string[]
        view?: { mediaSlug?: string }
      }

      const stored = await apps.get('studio-showcase')
      const compiled = await compileAppPayload(stored!, undefined, undefined, (asset) =>
        apps.readMediaDataUri(stored!.slug, asset),
      )
      const heroDataUri = compiled.ok ? compiled.payload.photos.hero?.src : ''
      const decodedSvg = heroDataUri
        ? Buffer.from(heroDataUri.replace(/^data:image\/svg\+xml;base64,/, ''), 'base64').toString('utf8')
        : ''

      const edited = await apps.patchDeckEdits('studio-showcase', {
        order: [1, 0],
        hidden: [0],
        notes: { '1': ['Walk through the product photo first.'] },
      })

      const plainRes = (await exec(
        {
          title: 'Inline Photo Card',
          code: `import { PhotoFocus } from '@sky/view'\nexport default function View() { return <PhotoFocus photoId="shot" /> }`,
          images: [{ id: 'shot', path: 'studio-banner.svg', alt: 'Inline shot' }],
        },
        ctx,
      )) as { ok: boolean; view?: { inlineMedia?: Array<{ id: string; filename: string; mime: string }> } }
      const inlineUri = plainRes.view?.inlineMedia?.[0]
        ? await apps.readInlineMediaDataUri(plainRes.view.inlineMedia[0] as never)
        : undefined

      await apps.removeMedia('studio-showcase', 'hero', moveToTrash)
      const afterMediaDelete = await apps.get('studio-showcase')
      await apps.remove('studio-showcase', moveToTrash)

      assert({
        given: 'a SlideDeck with attached local SVG, deck edits, inline media, and Trash removal',
        should: 'sanitize SVGs, resolve data URIs, persist deck edits, and move deleted assets & folders to Trash',
        actual: {
          renderOk: res.ok,
          mediaSlug: res.view?.mediaSlug,
          warningCount: res.warnings?.length,
          svgSanitized:
            !decodedSvg.includes('<script') && !decodedSvg.includes('onclick') && decodedSvg.includes('<rect'),
          editsOrder: edited?.deckEdits?.order,
          editsHidden: edited?.deckEdits?.hidden,
          inlineMediaResolved: Boolean(inlineUri?.startsWith('data:image/svg+xml;base64,')),
          remainingMediaAfterDelete: afterMediaDelete?.media?.length ?? 0,
          trashedFiles: trashed,
        },
        expected: {
          renderOk: true,
          mediaSlug: 'studio-showcase',
          warningCount: 1,
          svgSanitized: true,
          editsOrder: [1, 0],
          editsHidden: [0],
          inlineMediaResolved: true,
          remainingMediaAfterDelete: 0,
          trashedFiles: ['hero.svg', 'studio-showcase.json', 'studio-showcase'],
        },
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)
