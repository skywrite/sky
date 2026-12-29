import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { AgentError, type AgentsHost } from '#lib/agents/host.ts'
import type { DatasetStore } from '#lib/datasets/store.ts'
import {
  AppSlug,
  appSummary,
  compileAppPayload,
  type AppsStore,
  DeckEdits,
  InlineMediaRef,
  SkyAppInput,
  type SkyAppSummary,
  slugifyAppTitle,
} from '#lib/views/apps.ts'
import { inspectSlideDeckCode } from '#lib/views/chatTool.ts'
import { AppDecision } from '#lib/views/decisions.ts'
import { exportViewPdf } from '#lib/views/exportPdf.ts'
import {
  createPresentationHub,
  DeckThemeSchema,
  openChromelessStageWindow,
  PresentationSessionKey,
  PresentationSyncEventSchema,
} from '#lib/views/present.ts'
import { AssignmentView, PhotoId, ViewDraftAnswer } from '#lib/views/schema.ts'
import {
  BUILTIN_THEMES,
  CustomThemeSlug,
  LogoPosition,
  SlideThemeInput,
  ThemeSlug,
  type ThemesStore,
} from '#lib/views/themes.ts'
import { tweakView, type TweakViewModel, TweakViewRequest } from '#lib/views/tweakSlide.ts'
import { getThemeAsset } from '../../../web/bundle.ts'
import { chatRequest } from '../agents/bridge.ts'
import { trashFile } from '../attachments/keep.ts'
import { agentPublications } from './publications.ts'

export interface ViewsRoutesOptions {
  apps: AppsStore
  themes?: ThemesStore
  datasets?: DatasetStore
  trashDir: string
  agents?: AgentsHost
  publications?: ReturnType<typeof agentPublications>
  gateway?: import('./appGateway.ts').AppGateway
  /** Test seam: override AI model used for `/apps/_api/kept/:slug/tweak`. */
  tweakModel?: TweakViewModel
  onSlideDeckSaved?: (deck: {
    slug: string
    ownerKey?: string
    title: string
    action: 'created' | 'updated'
    slideCount: number
  }) => Promise<void>
}

function sameOrigin(reqUrl: string, origin: string | undefined, fetchSite: string | undefined): boolean {
  if (fetchSite === 'cross-site') return false
  if (origin && origin !== new URL(reqUrl).origin) return false
  return true
}

/**
 * Host routes mounted at `/apps/_api`:
 * - `GET /apps/_api` (`?owner=<key>`) — list kept apps + running agent-maintained apps
 * - `POST /apps/_api/kept` — save a Chat view as a persistent Kept App
 * - `GET /apps/_api/kept/:slug/view` — compile & serve a Kept App for `<ViewFrame>`
 * - `DELETE /apps/_api/kept/:slug` — move a Kept App to Trash
 * - `GET /apps/_api/agent/:key/:slug/view` — fetch, compile & proxy photos for an agent-owned App
 * - `POST /apps/_api/compile` — compile an inline Sky Chat `render_view` payload for `<ViewFrame>`
 */
export function createViewsRoutes({
  apps,
  themes,
  trashDir,
  agents,
  publications = agents && agentPublications(apps.dir, agents),
  gateway,
  datasets,
  tweakModel,
  onSlideDeckSaved,
}: ViewsRoutesOptions) {
  const app = new Hono()
  const presentHub = createPresentationHub()
  const decoder = new TextDecoder()
  const undoSnapshots = new Map<string, { code: string; data?: string; summary?: string }>()

  function rememberUndo(slug: string, snapshot: { code: string; data?: string; summary?: string }) {
    if (undoSnapshots.size >= 40) {
      const oldest = undoSnapshots.keys().next().value
      if (oldest) undoSnapshots.delete(oldest)
    }
    undoSnapshots.set(slug, snapshot)
  }

  async function resolveInlinePhotos(
    inlineMedia?: readonly InlineMediaRef[],
    mediaSlug?: string,
  ): Promise<Record<string, { src: string; alt?: string }>> {
    const photos: Record<string, { src: string; alt?: string }> = {}
    if (mediaSlug) {
      const rec = await apps.get(mediaSlug)
      if (rec?.media?.length) {
        await Promise.all(
          rec.media.map(async (asset) => {
            const src = await apps.readMediaDataUri(rec.slug, asset)
            if (src) photos[asset.id] = { src, ...(asset.alt && { alt: asset.alt }) }
          }),
        )
      }
    }
    if (inlineMedia?.length) {
      await Promise.all(
        inlineMedia.map(async (ref) => {
          const src = await apps.readInlineMediaDataUri(ref)
          if (src) photos[ref.id] = { src, ...(ref.alt && { alt: ref.alt }) }
        }),
      )
    }
    return photos
  }

  async function loadResolvedThemes() {
    if (!themes) return { themes: [], defaultTheme: null as string | null }
    const [list, defaultTheme] = await Promise.all([themes.listResolved(), themes.getDefault()])
    return { themes: list, defaultTheme }
  }

  async function loadViewRuntime() {
    const [jsAsset, cssAsset] = await Promise.all([getThemeAsset('viewRuntime.js'), getThemeAsset('viewRuntime.css')])
    if (!jsAsset || !cssAsset) throw new Error('View runtime assets are unavailable.')
    return {
      runtimeJs: decoder.decode(jsAsset.content),
      runtimeCss: decoder.decode(cssAsset.content),
    }
  }

  const PdfOptionsInput = z.strictObject({
    theme: DeckThemeSchema.optional(),
    sharedState: z.record(z.string().max(64), z.unknown()).optional(),
    colorScheme: z.enum(['light', 'dark']).optional(),
  })

  app.get('/', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    const owner = c.req.query('owner')?.trim() || undefined
    // Slide decks belong in Sky Made (/slides/<slug>), not on the Apps shelf.
    const kept = (await apps.list(owner))
      .filter((item) => item.kind !== 'slides')
      .map((item): SkyAppSummary => ({ ...item, origin: 'kept' }))
    const agentItems: SkyAppSummary[] = []

    const unavailable: string[] = []
    if (agents && publications && !agents.identity()) {
      const result = await agents.list().catch(() => null)
      if (!result) return c.json({ message: 'Sky could not check agent apps. Try refreshing the list.' }, 503)
      const roster = result.agents
      await Promise.all(
        roster
          .filter((entry) => !owner || entry.key === owner)
          .map(async (entry) => {
            const result = await publications.list(entry)
            if (result.incomplete) unavailable.push(entry.name)
            agentItems.push(...result.items)
          }),
      )
    }
    const merged = [...agentItems, ...kept].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return c.json({ items: merged, ...(unavailable.length && { unavailable }) })
  })

  const KeepRequestSchema = SkyAppInput.extend({
    inlineMedia: z.array(InlineMediaRef).max(24).optional(),
  })

  app.post(
    '/kept',
    bodyLimit({
      maxSize: 128 * 1024,
      onError: (c) => c.json({ message: 'App payload exceeds 128 KB.' }, 413),
    }),
    async (c) => {
      c.header('Cache-Control', 'private, no-store')
      if (agents?.identity()) return c.json({ message: 'Only the owner’s Sky can save apps.' }, 403)
      if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
        return c.json({ message: 'Save apps from Sky.' }, 403)
      const parsed = KeepRequestSchema.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) {
        const field = parsed.error.issues[0]?.path[0]
        const message =
          field === 'datasets' || field === 'dataset'
            ? 'Check the dataset queries before saving. Each must be a query or aggregate with a dataset ID.'
            : 'Check the app title and code before saving.'
        return c.json({ message }, 400)
      }
      try {
        const { inlineMedia, ...input } = parsed.data
        const targetSlug = input.slug ?? slugifyAppTitle(input.title)
        const existed = Boolean(await apps.get(targetSlug))
        const adoptedMedia = inlineMedia?.length ? await apps.adoptInlineMedia(targetSlug, inlineMedia) : undefined
        const deck = inspectSlideDeckCode(input.code)
        const saved = await apps.save({
          ...input,
          ...(adoptedMedia?.length && { media: [...(input.media ?? []), ...adoptedMedia] }),
          ...(deck.isDeck && !input.kind ? { kind: 'slides' as const } : {}),
        })
        if (deck.isDeck && onSlideDeckSaved) {
          await onSlideDeckSaved({
            slug: saved.slug,
            ...(saved.ownerKey && { ownerKey: saved.ownerKey }),
            title: saved.title,
            action: existed ? 'updated' : 'created',
            slideCount: deck.slideCount,
          }).catch(() => {})
        }
        const summary = appSummary(saved)
        return c.json({ app: { ...summary, origin: 'kept' } }, 201)
      } catch (error) {
        return c.json({ message: error instanceof Error ? error.message : 'Could not save app.' }, 422)
      }
    },
  )

  app.get('/kept/:slug', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'App not found.' }, 404)
    const record = await apps.get(slug.data)
    if (!record) return c.json({ message: 'App not found.' }, 404)
    const summary = appSummary(record)
    return c.json({
      app: { ...summary, origin: 'kept' },
      deckEdits: record.deckEdits ?? null,
      media: record.media ?? [],
      canUndoTweak: undoSnapshots.has(slug.data),
    })
  })

  app.get('/kept/:slug/view', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'App not found.' }, 404)
    const record = await apps.get(slug.data)
    if (!record) return c.json({ message: 'App not found.' }, 404)
    const resolvePhoto =
      record.ownerKey && agents?.workspace
        ? (folder: string, photoPath: string) => agents.workspace!.reportPhoto(record.ownerKey!, folder, photoPath)
        : undefined
    const compiled = await compileAppPayload(
      record,
      resolvePhoto,
      datasets && !agents?.identity() && !record.ownerKey ? (query) => datasets.read(query) : undefined,
      (asset) => apps.readMediaDataUri(record.slug, asset),
    )
    if (!compiled.ok) return c.json({ message: compiled.error }, 422)
    return c.json(compiled.payload)
  })

  app.patch('/kept/:slug/deck-edits', bodyLimit({ maxSize: 32 * 1024 }), async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (agents?.identity()) return c.json({ message: 'Only the owner’s Sky can edit slides.' }, 403)
    if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
      return c.json({ message: 'Edit slides from Sky.' }, 403)
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'Deck not found.' }, 404)
    const parsed = z.strictObject({ deckEdits: DeckEdits.nullable() }).safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Invalid slide edit payload.' }, 400)
    const updated = await apps.patchDeckEdits(slug.data, parsed.data.deckEdits)
    if (!updated) return c.json({ message: 'Deck not found.' }, 404)
    return c.json({ deckEdits: updated.deckEdits ?? null, updatedAt: updated.updatedAt })
  })

  app.post('/kept/:slug/tweak', bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (agents?.identity()) return c.json({ message: 'Only the owner’s Sky can tweak views.' }, 403)
    if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
      return c.json({ message: 'Tweak views from Sky.' }, 403)
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'View not found.' }, 404)
    const record = await apps.get(slug.data)
    if (!record) return c.json({ message: 'View not found.' }, 404)
    const parsed = TweakViewRequest.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Enter a clear tweak instruction.' }, 400)
    const tweaked = await tweakView(record, parsed.data, tweakModel, c.req.raw.signal)
    if (!tweaked.ok) return c.json({ message: tweaked.error }, 422)
    rememberUndo(slug.data, {
      code: record.code,
      ...(record.data !== undefined && { data: record.data }),
      ...(record.summary !== undefined && { summary: record.summary }),
    })
    const { createdAt: _c, updatedAt: _u, revision: _r, work, ...rest } = record
    const saved = await apps.save(
      {
        ...rest,
        code: tweaked.result.code,
        ...(tweaked.result.data !== undefined ? { data: tweaked.result.data } : {}),
      },
      work,
    )
    const summary = appSummary(saved)
    return c.json({
      app: { ...summary, origin: 'kept' },
      summary: tweaked.result.summary,
      canUndoTweak: true,
    })
  })

  app.post('/kept/:slug/undo-tweak', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (agents?.identity()) return c.json({ message: 'Only the owner’s Sky can undo tweaks.' }, 403)
    if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
      return c.json({ message: 'Undo tweaks from Sky.' }, 403)
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'View not found.' }, 404)
    const snapshot = undoSnapshots.get(slug.data)
    if (!snapshot) return c.json({ message: 'Nothing to undo for this view.' }, 404)
    const record = await apps.get(slug.data)
    if (!record) return c.json({ message: 'View not found.' }, 404)
    const { createdAt: _c, updatedAt: _u, revision: _r, data: _d, summary: _s, work, ...rest } = record
    const restored = await apps.save(
      {
        ...rest,
        code: snapshot.code,
        ...(snapshot.data !== undefined && { data: snapshot.data }),
        ...(snapshot.summary !== undefined && { summary: snapshot.summary }),
      },
      work,
    )
    undoSnapshots.delete(slug.data)
    return c.json({ app: { ...appSummary(restored), origin: 'kept' }, canUndoTweak: false })
  })

  app.post(
    '/kept/:slug/media',
    bodyLimit({ maxSize: 6 * 1024 * 1024, onError: (c) => c.json({ message: 'Image upload exceeds 6 MB.' }, 413) }),
    async (c) => {
      c.header('Cache-Control', 'private, no-store')
      if (agents?.identity()) return c.json({ message: 'Only the owner’s Sky can upload images.' }, 403)
      if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
        return c.json({ message: 'Upload images from Sky.' }, 403)
      const slug = AppSlug.safeParse(c.req.param('slug'))
      if (!slug.success) return c.json({ message: 'View not found.' }, 404)
      const form = await c.req.formData().catch(() => null)
      const file = form?.get('file')
      if (!(file instanceof File)) return c.json({ message: 'Select a PNG, JPEG, WebP, or SVG image.' }, 400)
      const rawId = form?.get('id')
      const id = typeof rawId === 'string' && rawId.trim() ? rawId.trim() : undefined
      if (id && !PhotoId.safeParse(id).success) {
        return c.json({ message: 'Use letters, numbers, hyphens, or underscores for the image ID.' }, 400)
      }
      const rawAlt = form?.get('alt')
      const alt = typeof rawAlt === 'string' && rawAlt.trim() ? rawAlt.trim() : undefined
      try {
        const { record, asset } = await apps.addMedia(slug.data, {
          ...(id && { id }),
          name: file.name,
          bytes: new Uint8Array(await file.arrayBuffer()),
          ...(alt && { alt }),
        })
        return c.json({ asset, media: record.media ?? [] }, 201)
      } catch (err) {
        return c.json({ message: err instanceof Error ? err.message : 'Could not save image.' }, 422)
      }
    },
  )

  app.delete('/kept/:slug/media/:id', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (agents?.identity()) return c.json({ message: 'Only the owner’s Sky can remove images.' }, 403)
    if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
      return c.json({ message: 'Remove images from Sky.' }, 403)
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'View not found.' }, 404)
    const updated = await apps.removeMedia(slug.data, c.req.param('id'), (filePath) => trashFile(filePath, trashDir))
    if (!updated) return c.json({ message: 'View not found.' }, 404)
    return c.json({ media: updated.media ?? [] })
  })

  app.delete('/kept/:slug', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (agents?.identity()) return c.json({ message: 'Only the owner’s Sky can remove apps.' }, 403)
    if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
      return c.json({ message: 'Remove apps from Sky.' }, 403)
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'App not found.' }, 404)
    const removed = await apps.remove(slug.data, (filePath) => trashFile(filePath, trashDir))
    if (!removed) return c.json({ message: 'App not found.' }, 404)
    undoSnapshots.delete(slug.data)
    return c.json({ removed: true, slug: slug.data })
  })

  app.get('/agent/:key/:slug', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (!agents || agents.identity()) return c.json({ message: 'App not found.' }, 404)
    const key = c.req.param('key')
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'App not found.' }, 404)
    const detail = await publications?.open(key, slug.data)
    if (!detail) return c.json({ message: 'Could not reach this app. Check the agent and try again.' }, 503)
    if ('server' in detail.app) {
      const { app, owner, port } = detail
      const frame =
        gateway && !detail.offline && port && app.server === 'running'
          ? gateway.open(new URL(c.req.url).origin, owner, port, app)
          : undefined
      return c.json({
        app: {
          ...app,
          ownerKey: key,
          origin: 'agent',
          server: detail.offline ? 'offline' : app.server,
          offline: !frame,
        },
        frame,
      })
    }
    return c.json({ app: { ...appSummary(detail.app), ownerKey: key, origin: 'agent', offline: detail.offline } })
  })

  const choiceRequest = z.strictObject({
    registration: z.string().min(1).max(128),
    revision: AppDecision.shape.revision,
    choice: AppDecision.optional(),
  })
  app.post('/agent/:key/:slug/choices', bodyLimit({ maxSize: 8192 }), async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (
      !agents ||
      !publications ||
      agents.identity() ||
      !sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')) ||
      c.req.header('content-type')?.split(';')[0]?.trim() !== 'application/json'
    )
      return c.json({ message: 'Record choices in Sky.' }, 403)
    agents.requireOwner()
    const slug = AppSlug.safeParse(c.req.param('slug'))
    const parsed = choiceRequest.safeParse(await c.req.json().catch(() => null))
    if (!slug.success || !parsed.success) return c.json({ message: 'Check this choice and retry.' }, 400)
    const { registration, revision, choice } = parsed.data
    const owner = await publications.identify(c.req.param('key'))
    if (!owner || owner.registration !== registration)
      return c.json({ message: 'The agent changed. Reopen this app.' }, 409)
    const saved = await publications.saved(owner, slug.data)
    const store = saved && publications.decisions(owner, saved.app)
    if (!store || saved.app.revision !== revision || (choice && revision !== choice.revision))
      return c.json({ message: 'The app changed. Refresh before making another choice.' }, 409)
    try {
      if (choice) {
        const state = await store.record(choice)
        // The owner can navigate away as soon as the local receipt is returned.
        if (state.pending) void store.state(true).catch(() => {})
        return c.json(state)
      }
      return c.json(await store.state(true))
    } catch {
      return c.json({ message: 'Sky could not verify this choice. Retry to check.' }, 409)
    }
  })

  const answer = z.strictObject({
    registration: z.string().min(1).max(128),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    requestId: z.uuid(),
    text: ViewDraftAnswer.shape.text,
  })
  app.post('/agent/:key/:slug/answer', bodyLimit({ maxSize: 32 * 1024 }), async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (!agents || agents.identity()) return c.json({ message: 'Only the owner can send feedback.' }, 403)
    if (
      !sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')) ||
      c.req.header('content-type')?.split(';')[0]?.trim() !== 'application/json'
    )
      return c.json({ message: 'Send feedback from Sky.' }, 403)
    const slug = AppSlug.safeParse(c.req.param('slug'))
    const input = answer.safeParse(await c.req.json().catch(() => null))
    if (!slug.success || !input.success) return c.json({ message: 'Check your selections and try again.' }, 400)
    const key = c.req.param('key')
    const { requestId, text, revision, registration } = input.data
    try {
      agents.requireOwner()
      const result = await chatRequest(
        agents,
        key,
        { requestId, text, app: { slug: slug.data, revision } },
        undefined,
        undefined,
        registration,
      )
      const receipt = result.turns.find((turn) => turn.requestId === requestId && turn.text === text)
      if (!receipt?.workId) throw new AgentError('The agent did not confirm saving your feedback. Retry to check.')
      return c.json({ requestId, workId: receipt.workId })
    } catch (error) {
      return c.json(
        {
          message:
            error instanceof AgentError ? error.message : 'Could not confirm your feedback. Check the agent and retry.',
        },
        409,
      )
    }
  })

  app.get('/agent/:key/:slug/view', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    if (!agents || agents.identity()) return c.json({ message: 'App not found.' }, 404)
    const key = c.req.param('key')
    const slug = AppSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'App not found.' }, 404)
    const compiled = await publications?.compile(key, slug.data)
    if (!compiled) return c.json({ message: 'Could not load the app. Check the agent and try again.' }, 503)
    if (!compiled.ok) return c.json({ message: compiled.error }, 422)
    return c.json(compiled.payload)
  })

  app.post(
    '/compile',
    bodyLimit({
      maxSize: 128 * 1024,
      onError: (c) => c.json({ message: 'View payload exceeds 128 KB.' }, 413),
    }),
    async (c) => {
      c.header('Cache-Control', 'private, no-store')
      c.header('X-Content-Type-Options', 'nosniff')
      if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
        return c.json({ message: 'Compile views from Sky.' }, 403)
      const parsed = z
        .strictObject({
          title: AssignmentView.shape.title,
          code: AssignmentView.shape.code,
          data: AssignmentView.shape.data,
          inlineMedia: z.array(InlineMediaRef).max(24).optional(),
          mediaSlug: AppSlug.optional(),
        })
        .safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ message: 'Invalid view payload.' }, 400)
      const compiled = await compileAppPayload({
        title: parsed.data.title ?? 'Interactive View',
        code: parsed.data.code,
        data: parsed.data.data,
      })
      if (!compiled.ok) return c.json({ message: compiled.error }, 422)
      const mediaPhotos = await resolveInlinePhotos(parsed.data.inlineMedia, parsed.data.mediaSlug)
      Object.assign(compiled.payload.photos, mediaPhotos)
      return c.json(compiled.payload)
    },
  )

  app.post(
    '/kept/:slug/pdf',
    bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.json({ message: 'PDF options exceed 32 KB.' }, 413) }),
    async (c) => {
      c.header('Cache-Control', 'private, no-store')
      if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
        return c.json({ message: 'Export PDFs from Sky.' }, 403)
      const slug = AppSlug.safeParse(c.req.param('slug'))
      if (!slug.success) return c.json({ message: 'App not found.' }, 404)
      const record = await apps.get(slug.data)
      if (!record) return c.json({ message: 'App not found.' }, 404)
      const opts = PdfOptionsInput.safeParse((await c.req.json().catch(() => ({}))) ?? {})
      if (!opts.success) return c.json({ message: 'Invalid PDF export options.' }, 400)
      const resolvePhoto =
        record.ownerKey && agents?.workspace
          ? (folder: string, photoPath: string) => agents.workspace!.reportPhoto(record.ownerKey!, folder, photoPath)
          : undefined
      const compiled = await compileAppPayload(
        record,
        resolvePhoto,
        datasets && !agents?.identity() && !record.ownerKey ? (query) => datasets.read(query) : undefined,
        (asset) => apps.readMediaDataUri(record.slug, asset),
      )
      if (!compiled.ok) return c.json({ message: compiled.error }, 422)
      try {
        const [runtime, themePack] = await Promise.all([loadViewRuntime(), loadResolvedThemes()])
        const pdf = await exportViewPdf({
          ...runtime,
          ...themePack,
          compiled: compiled.payload.compiled,
          data: compiled.payload.data,
          photos: compiled.payload.photos,
          deckEdits: compiled.payload.deckEdits,
          theme: opts.data.theme,
          sharedState: opts.data.sharedState,
          colorScheme: opts.data.colorScheme,
        })
        return c.body(new Uint8Array(pdf), 200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${slug.data}.pdf"`,
          'X-Content-Type-Options': 'nosniff',
        })
      } catch (error) {
        return c.json({ message: error instanceof Error ? error.message : 'Could not export PDF.' }, 500)
      }
    },
  )

  app.post(
    '/agent/:key/:slug/pdf',
    bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.json({ message: 'PDF options exceed 32 KB.' }, 413) }),
    async (c) => {
      c.header('Cache-Control', 'private, no-store')
      if (!agents || agents.identity()) return c.json({ message: 'App not found.' }, 404)
      if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
        return c.json({ message: 'Export PDFs from Sky.' }, 403)
      const key = c.req.param('key')
      const slug = AppSlug.safeParse(c.req.param('slug'))
      if (!slug.success) return c.json({ message: 'App not found.' }, 404)
      const opts = PdfOptionsInput.safeParse((await c.req.json().catch(() => ({}))) ?? {})
      if (!opts.success) return c.json({ message: 'Invalid PDF export options.' }, 400)
      const compiled = await publications?.compile(key, slug.data)
      if (!compiled) return c.json({ message: 'Could not load the app. Check the agent and try again.' }, 503)
      if (!compiled.ok) return c.json({ message: compiled.error }, 422)
      try {
        const [runtime, themePack] = await Promise.all([loadViewRuntime(), loadResolvedThemes()])
        const pdf = await exportViewPdf({
          ...runtime,
          ...themePack,
          compiled: compiled.payload.compiled,
          data: compiled.payload.data,
          photos: compiled.payload.photos,
          theme: opts.data.theme,
          sharedState: opts.data.sharedState,
          colorScheme: opts.data.colorScheme,
        })
        return c.body(new Uint8Array(pdf), 200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${slug.data}.pdf"`,
          'X-Content-Type-Options': 'nosniff',
        })
      } catch (error) {
        return c.json({ message: error instanceof Error ? error.message : 'Could not export PDF.' }, 500)
      }
    },
  )

  app.post(
    '/compile/pdf',
    bodyLimit({ maxSize: 128 * 1024, onError: (c) => c.json({ message: 'View payload exceeds 128 KB.' }, 413) }),
    async (c) => {
      c.header('Cache-Control', 'private, no-store')
      if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
        return c.json({ message: 'Export PDFs from Sky.' }, 403)
      const parsed = z
        .strictObject({
          title: AssignmentView.shape.title,
          code: AssignmentView.shape.code,
          data: AssignmentView.shape.data,
          inlineMedia: z.array(InlineMediaRef).max(24).optional(),
          mediaSlug: AppSlug.optional(),
          theme: DeckThemeSchema.optional(),
          sharedState: z.record(z.string().max(64), z.unknown()).optional(),
          colorScheme: z.enum(['light', 'dark']).optional(),
        })
        .safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ message: 'Invalid view payload.' }, 400)
      const compiled = await compileAppPayload({
        title: parsed.data.title ?? 'Deck',
        code: parsed.data.code,
        data: parsed.data.data,
      })
      if (!compiled.ok) return c.json({ message: compiled.error }, 422)
      const mediaPhotos = await resolveInlinePhotos(parsed.data.inlineMedia, parsed.data.mediaSlug)
      Object.assign(compiled.payload.photos, mediaPhotos)
      try {
        const [runtime, themePack] = await Promise.all([loadViewRuntime(), loadResolvedThemes()])
        const pdf = await exportViewPdf({
          ...runtime,
          ...themePack,
          compiled: compiled.payload.compiled,
          data: compiled.payload.data,
          photos: compiled.payload.photos,
          theme: parsed.data.theme,
          sharedState: parsed.data.sharedState,
          colorScheme: parsed.data.colorScheme,
        })
        const safeName = (parsed.data.title ?? 'slides')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 48)
        return c.body(new Uint8Array(pdf), 200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${safeName || 'slides'}.pdf"`,
          'X-Content-Type-Options': 'nosniff',
        })
      } catch (error) {
        return c.json({ message: error instanceof Error ? error.message : 'Could not export PDF.' }, 500)
      }
    },
  )

  app.get('/present/:session/state', (c) => {
    c.header('Cache-Control', 'private, no-store')
    const session = PresentationSessionKey.safeParse(c.req.param('session'))
    if (!session.success) return c.json({ message: 'Invalid session.' }, 400)
    return c.json({ state: presentHub.getState(session.data) })
  })

  app.post(
    '/present/:session/sync',
    bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.json({ message: 'Sync payload too large.' }, 413) }),
    async (c) => {
      c.header('Cache-Control', 'private, no-store')
      if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
        return c.json({ message: 'Sync presentations from Sky.' }, 403)
      const session = PresentationSessionKey.safeParse(c.req.param('session'))
      if (!session.success) return c.json({ message: 'Invalid session.' }, 400)
      const parsed = PresentationSyncEventSchema.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ message: 'Invalid presentation event.' }, 400)
      presentHub.publish(session.data, parsed.data)
      return c.json({ ok: true })
    },
  )

  app.get('/present/:session/stream', (c) => {
    const session = PresentationSessionKey.safeParse(c.req.param('session'))
    if (!session.success) return c.json({ message: 'Invalid session.' }, 400)
    const enc = new TextEncoder()
    let unsubscribe: (() => void) | null = null
    let keepAlive: ReturnType<typeof setInterval> | null = null
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        unsubscribe = presentHub.subscribe(session.data, controller)
        controller.enqueue(enc.encode(': connected\n\n'))
        keepAlive = setInterval(() => {
          try {
            controller.enqueue(enc.encode(': ping\n\n'))
          } catch {
            if (keepAlive) clearInterval(keepAlive)
            unsubscribe?.()
          }
        }, 20_000)
      },
      cancel() {
        if (keepAlive) clearInterval(keepAlive)
        unsubscribe?.()
      },
    })
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    })
  })

  app.post('/present/open-stage', bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
      return c.json({ message: 'Launch presentations from Sky.' }, 403)
    const parsed = z
      .strictObject({
        slug: AppSlug,
        kind: z.enum(['app', 'slides']).optional(),
        ownerKey: z
          .string()
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
          .max(80)
          .optional(),
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Invalid stage target.' }, 400)
    const origin = new URL(c.req.url).origin
    let isSlides = parsed.data.kind === 'slides'
    if (!isSlides && !parsed.data.ownerKey) {
      const existing = await apps.get(parsed.data.slug)
      if (existing && (existing.kind === 'slides' || inspectSlideDeckCode(existing.code).isDeck)) {
        isSlides = true
      }
    }
    const stagePath = parsed.data.ownerKey
      ? `/agents/${encodeURIComponent(parsed.data.ownerKey)}/apps/${encodeURIComponent(parsed.data.slug)}/stage`
      : isSlides
        ? `/slides/${encodeURIComponent(parsed.data.slug)}/stage`
        : `/apps/${encodeURIComponent(parsed.data.slug)}/stage`
    const uaHint = `${c.req.header('sec-ch-ua') ?? ''} ${c.req.header('user-agent') ?? ''}`
    const result = openChromelessStageWindow(`${origin}${stagePath}`, uaHint)
    return c.json({ ...result, stagePath })
  })

  // ── Custom Slide Themes (`/apps/_api/themes`) ────────────────────────────

  app.get('/themes', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    const { themes: list, defaultTheme } = await loadResolvedThemes()
    return c.json({ defaultTheme, builtin: BUILTIN_THEMES, themes: list })
  })

  app.post(
    '/themes',
    bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ message: 'Theme payload exceeds 64 KB.' }, 413) }),
    async (c) => {
      c.header('Cache-Control', 'private, no-store')
      if (!themes || agents?.identity()) return c.json({ message: 'Themes are unavailable here.' }, 403)
      if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
        return c.json({ message: 'Save themes from Sky.' }, 403)
      const parsed = SlideThemeInput.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        return c.json(
          { message: issue ? `${issue.path.join('.') || 'Theme'}: ${issue.message}` : 'Invalid theme.' },
          400,
        )
      }
      try {
        const saved = await themes.save(parsed.data)
        const resolved = await themes.getResolved(saved.slug)
        return c.json({ theme: resolved ?? saved }, 201)
      } catch (err) {
        return c.json({ message: err instanceof Error ? err.message : 'Could not save theme.' }, 422)
      }
    },
  )

  app.put('/themes/default', bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (!themes || agents?.identity()) return c.json({ message: 'Themes are unavailable here.' }, 403)
    if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
      return c.json({ message: 'Update default theme from Sky.' }, 403)
    const parsed = z.strictObject({ slug: ThemeSlug.nullable() }).safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ message: 'Invalid theme slug.' }, 400)
    try {
      const defaultTheme = await themes.setDefault(parsed.data.slug)
      return c.json({ defaultTheme })
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : 'Could not update default theme.' }, 404)
    }
  })

  app.post(
    '/themes/:slug/logo',
    bodyLimit({ maxSize: 3 * 1024 * 1024, onError: (c) => c.json({ message: 'Logo upload exceeds 3 MB.' }, 413) }),
    async (c) => {
      c.header('Cache-Control', 'private, no-store')
      if (!themes || agents?.identity()) return c.json({ message: 'Themes are unavailable here.' }, 403)
      if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
        return c.json({ message: 'Upload theme assets from Sky.' }, 403)
      const slug = CustomThemeSlug.safeParse(c.req.param('slug'))
      if (!slug.success) return c.json({ message: 'Theme not found.' }, 404)
      const form = await c.req.formData().catch(() => null)
      const file = form?.get('file')
      if (!(file instanceof File)) return c.json({ message: 'Select a logo image file (SVG, PNG, WebP, or JPG).' }, 400)
      const posRaw = form?.get('position')
      const pos = typeof posRaw === 'string' && posRaw ? LogoPosition.safeParse(posRaw) : null
      const heightRaw = form?.get('height')
      const height = typeof heightRaw === 'string' && heightRaw ? Number(heightRaw) : undefined
      const opacityRaw = form?.get('opacity')
      const opacity = typeof opacityRaw === 'string' && opacityRaw ? Number(opacityRaw) : undefined
      const coverOnlyRaw = form?.get('onCoverOnly')
      const onCoverOnly = coverOnlyRaw === 'true' ? true : coverOnlyRaw === 'false' ? false : undefined
      try {
        await themes.setLogo(
          slug.data,
          { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) },
          {
            ...(pos?.success && { position: pos.data }),
            ...(height !== undefined && Number.isFinite(height) && { height }),
            ...(opacity !== undefined && Number.isFinite(opacity) && { opacity }),
            ...(onCoverOnly !== undefined && { onCoverOnly }),
          },
        )
        const resolved = await themes.getResolved(slug.data)
        return c.json({ theme: resolved })
      } catch (err) {
        return c.json({ message: err instanceof Error ? err.message : 'Could not save logo.' }, 422)
      }
    },
  )

  app.delete('/themes/:slug/logo', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (!themes || agents?.identity()) return c.json({ message: 'Themes are unavailable here.' }, 403)
    if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
      return c.json({ message: 'Remove theme assets from Sky.' }, 403)
    const slug = CustomThemeSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'Theme not found.' }, 404)
    const updated = await themes.removeLogo(slug.data, (filePath) => trashFile(filePath, trashDir))
    if (!updated) return c.json({ message: 'Theme not found.' }, 404)
    return c.json({ theme: (await themes.getResolved(slug.data)) ?? updated })
  })

  app.post(
    '/themes/:slug/fonts',
    bodyLimit({ maxSize: 4 * 1024 * 1024, onError: (c) => c.json({ message: 'Font upload exceeds 4 MB.' }, 413) }),
    async (c) => {
      c.header('Cache-Control', 'private, no-store')
      if (!themes || agents?.identity()) return c.json({ message: 'Themes are unavailable here.' }, 403)
      if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
        return c.json({ message: 'Upload theme fonts from Sky.' }, 403)
      const slug = CustomThemeSlug.safeParse(c.req.param('slug'))
      if (!slug.success) return c.json({ message: 'Theme not found.' }, 404)
      const form = await c.req.formData().catch(() => null)
      const file = form?.get('file')
      const family = form?.get('family')
      if (!(file instanceof File)) return c.json({ message: 'Select a .woff2, .woff, .ttf, or .otf font file.' }, 400)
      if (typeof family !== 'string' || !family.trim()) return c.json({ message: 'Enter the font family name.' }, 400)
      const weight =
        typeof form?.get('weight') === 'string' && String(form?.get('weight')).trim()
          ? String(form?.get('weight')).trim()
          : undefined
      const styleRaw = form?.get('style')
      const style = styleRaw === 'italic' ? 'italic' : 'normal'
      try {
        await themes.addFont(
          slug.data,
          { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) },
          { family: family.trim(), weight, style },
        )
        const resolved = await themes.getResolved(slug.data)
        return c.json({ theme: resolved })
      } catch (err) {
        return c.json({ message: err instanceof Error ? err.message : 'Could not save font.' }, 422)
      }
    },
  )

  app.delete('/themes/:slug/fonts/:filename', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (!themes || agents?.identity()) return c.json({ message: 'Themes are unavailable here.' }, 403)
    if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
      return c.json({ message: 'Remove theme fonts from Sky.' }, 403)
    const slug = CustomThemeSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'Theme not found.' }, 404)
    const updated = await themes.removeFont(slug.data, c.req.param('filename'), (filePath) =>
      trashFile(filePath, trashDir),
    )
    if (!updated) return c.json({ message: 'Theme not found.' }, 404)
    return c.json({ theme: (await themes.getResolved(slug.data)) ?? updated })
  })

  app.delete('/themes/:slug', async (c) => {
    c.header('Cache-Control', 'private, no-store')
    if (!themes || agents?.identity()) return c.json({ message: 'Themes are unavailable here.' }, 403)
    if (!sameOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site')))
      return c.json({ message: 'Remove themes from Sky.' }, 403)
    const slug = CustomThemeSlug.safeParse(c.req.param('slug'))
    if (!slug.success) return c.json({ message: 'Theme not found.' }, 404)
    const removed = await themes.remove(slug.data, (filePath) => trashFile(filePath, trashDir))
    if (!removed) return c.json({ message: 'Theme not found.' }, 404)
    return c.json({ removed: true, slug: slug.data })
  })

  return app
}
