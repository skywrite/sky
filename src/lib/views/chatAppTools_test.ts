import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { createAppsStore } from './apps.ts'
import { appsPromptSummary, createChatAppTools } from './chatAppTools.ts'

const APP_CODE = `
import { MetricStrip, RingGauge, Stack } from '@sky/view'
export default function View({ data }: { data: { score: number; datasets?: { runs?: { rows: Array<{ score: number }> } } } }) {
  const score = data.datasets?.runs?.rows?.[0]?.score ?? data.score ?? 0
  return (
    <Stack gap="md">
      <MetricStrip items={[{ label: 'Score', value: String(score), tone: 'positive' }]} />
      <RingGauge items={[{ label: 'Target', value: score, target: 100 }]} />
    </Stack>
  )
}
`

test('createChatAppTools creates, lists, reads, and updates persistent Apps with live datasets and media', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-chat-apps-tool-'))
  let tick = 0
  const apps = createAppsStore(
    path.join(root, 'state/apps'),
    () => `2026-12-28 12:0${tick++} UTC`,
    path.join(root, 'files/apps'),
  )

  try {
    const imgPath = path.join(root, 'badge.svg')
    await writeFile(
      imgPath,
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>',
      'utf8',
    )

    // Also seed a SlideDeck to verify list_apps and appsPromptSummary exclude slides.
    await apps.save({
      slug: 'q1-deck',
      kind: 'slides',
      title: 'Q1 Deck',
      source: 'chat',
      code: `import { Slide, SlideDeck } from '@sky/view'\nexport default function View() { return <SlideDeck><Slide title="Cover" /></SlideDeck> }`,
    })

    const tools = createChatAppTools(apps, {
      roots: { notebookDir: root },
      lookup: async () => ({
        rows: [{ values: { score: 88 } }],
        matched: 1,
        next: null,
        warnings: [],
        revision: 3,
      }),
    })
    const ctx = {
      toolCallId: 'call-1',
      messages: [],
      abortSignal: new AbortController().signal,
    } as unknown as Parameters<NonNullable<typeof tools.save_app.execute>>[1]

    const created = (await tools.save_app.execute!(
      {
        title: 'Weekly Focus Cockpit',
        summary: 'Tracks weekly score from live datasets.',
        code: APP_CODE,
        data: JSON.stringify({ score: 50 }),
        datasets: { runs: { id: 'focus', op: 'query', limit: 5 } },
        images: [
          { id: 'badge', path: 'badge.svg', alt: 'Focus badge' },
          { id: 'missing', path: 'missing.png' },
        ],
      },
      ctx,
    )) as Record<string, unknown>

    const listed = (await tools.list_apps.execute!({}, ctx)) as {
      ok: true
      apps: Array<{ slug: string; liveData: boolean }>
    }
    const read = (await tools.read_app.execute!({ slug: 'weekly-focus-cockpit' }, ctx)) as {
      ok: true
      app: { slug: string; datasets?: Record<string, unknown>; media?: Array<{ id: string }> }
    }

    const updated = (await tools.save_app.execute!(
      {
        slug: 'weekly-focus-cockpit',
        title: 'Weekly Focus Cockpit',
        summary: 'Updated layout with higher target.',
        code: APP_CODE,
        data: JSON.stringify({ score: 75 }),
        datasets: { runs: { id: 'focus', op: 'query', limit: 10 } },
      },
      ctx,
    )) as Record<string, unknown>

    const bad = (await tools.save_app.execute!(
      {
        title: 'Broken App',
        code: `import fs from 'node:fs'\nexport default function View() { return <div>{String(fs)}</div> }`,
      },
      ctx,
    )) as { ok: false; error: string }

    const promptSummary = appsPromptSummary(await apps.list())
    const createdView = created.view as { data?: string; mediaSlug?: string }

    assert({
      given: 'regular Sky Chat creating, listing, reading, and updating a persistent App with live datasets and media',
      should:
        'persist live bindings, resolve inline preview data, attach media, exclude slides from list/summary, and update in place',
      actual: {
        createdAction: created.action,
        createdSlug: created.slug,
        createdUrl: created.url,
        createdLiveData: created.liveData,
        createdWarnings: (created.warnings as string[] | undefined)?.length,
        previewHasLiveRows: Boolean(createdView.data?.includes('"score":88')),
        previewMediaSlug: createdView.mediaSlug,
        listedSlugs: listed.apps.map((a) => `${a.slug}:${a.liveData}`),
        readHasDatasets: Boolean(read.app.datasets?.runs),
        readMediaIds: read.app.media?.map((m) => m.id),
        updatedAction: updated.action,
        summaryHasApp: promptSummary.includes('weekly-focus-cockpit') && promptSummary.includes('[live data]'),
        summaryExcludesDeck: !promptSummary.includes('q1-deck'),
        badOk: bad.ok,
      },
      expected: {
        createdAction: 'created',
        createdSlug: 'weekly-focus-cockpit',
        createdUrl: '/apps/weekly-focus-cockpit',
        createdLiveData: true,
        createdWarnings: 1,
        previewHasLiveRows: true,
        previewMediaSlug: 'weekly-focus-cockpit',
        listedSlugs: ['weekly-focus-cockpit:true'],
        readHasDatasets: true,
        readMediaIds: ['badge'],
        updatedAction: 'updated',
        summaryHasApp: true,
        summaryExcludesDeck: true,
        badOk: false,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
