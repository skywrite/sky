import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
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

test({ name: 'createAppsStore persists, updates, compiles, and trashes living apps cleanly' }, async () => {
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
      source: 'agent',
      code: VALID_APP_CODE,
      data: JSON.stringify({ protein: 148 }),
    })

    const updated = await store.save({
      slug: saved.slug,
      title: 'Weekly Cut Dashboard',
      summary: 'Updated after dinner log.',
      ownerKey: 'atlas',
      ownerName: 'Atlas',
      source: 'agent',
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
