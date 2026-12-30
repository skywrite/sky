import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { atomicWrite, hash, readOptional } from '#lib/outbox/files.ts'
import { Id } from '#lib/workstreams/types.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { compileView } from './compile.ts'
import { resolveViewData, staticAppData, viewBindings, type ViewBindings, type ViewLookup } from './dataset.ts'
import { DeckEdits, normalizeDeckEdits } from './deckEdits.ts'
import {
  AppMediaAsset,
  type AppMediaMime,
  AppSlug,
  AssignmentView,
  distinctPhotos,
  InlineMediaRef,
  PhotoId,
  photoRule,
  ViewPhotoRef,
  workspacePhotos,
} from './schema.ts'
import { sanitizeSvgBytes } from './themes.ts'
import { AssetFilename } from './themeTypes.ts'

export { AppMediaAsset, AppSlug, DeckEdits, InlineMediaRef }

export const AppKind = z.enum(['app', 'slides'])
export type AppKind = z.infer<typeof AppKind>

const MAX_MEDIA_BYTES = 5 * 1024 * 1024

const MEDIA_MIMES: Record<string, AppMediaMime> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}

export function mediaMimeForName(filename: string): AppMediaMime | null {
  return MEDIA_MIMES[path.extname(filename).toLowerCase()] ?? null
}

function safeMediaFilename(original: string, prefix: string): string {
  const ext = path.extname(original).toLowerCase()
  const stem = path
    .basename(original, path.extname(original))
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return AssetFilename.parse(`${stem || prefix}${ext}`)
}

export function slugifyMediaId(name: string, fallback = 'image'): string {
  const stem = path
    .basename(name, path.extname(name))
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+|-+$/g, '')
    .slice(0, 48)
  return stem || fallback
}

/** Detect whether a `@sky/view` TSX module renders a `<SlideDeck>` and count explicit `<Slide>` elements. */
export function inspectSlideDeckCode(code: string): { isDeck: boolean; slideCount: number } {
  const isDeck = /<SlideDeck\b/.test(code) || /\bSlideDeck\b/.test(code)
  if (!isDeck) return { isDeck: false, slideCount: 0 }
  const slideCount = (code.match(/<Slide(?:\s|>|\/)/g) ?? []).length
  return { isDeck: true, slideCount }
}

export const SkyAppInput = z.strictObject({
  slug: AppSlug.optional(),
  kind: AppKind.optional(),
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().max(240).optional(),
  ownerKey: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .max(80)
    .optional(),
  ownerName: z.string().trim().min(1).max(80).optional(),
  source: z.literal('chat').default('chat'),
  code: AssignmentView.shape.code,
  data: AssignmentView.shape.data,
  ...viewBindings.shape,
  photos: z.array(ViewPhotoRef).max(24).optional(),
  media: z.array(AppMediaAsset).max(24).optional(),
  deckEdits: DeckEdits.optional(),
})
export type SkyAppInput = z.infer<typeof SkyAppInput>

const appRecord = z.strictObject({
  work: z.strictObject({ id: Id, workspacePhotos }).optional(),
  slug: AppSlug,
  kind: AppKind.optional(),
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().max(240).optional(),
  ownerKey: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .max(80)
    .optional(),
  ownerName: z.string().trim().min(1).max(80).optional(),
  source: z.enum(['agent', 'chat']),
  code: AssignmentView.shape.code,
  data: AssignmentView.shape.data,
  ...viewBindings.shape,
  photos: z.array(ViewPhotoRef).max(24).optional(),
  media: z.array(AppMediaAsset).max(24).optional(),
  deckEdits: DeckEdits.optional(),
  createdAt: z.string().max(40),
  updatedAt: z.string().max(40),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
})
export const SkyAppRecord = appRecord.refine(
  (app) => distinctPhotos({ photos: app.photos, workspacePhotos: app.work?.workspacePhotos, media: app.media }),
  photoRule,
)
export type SkyAppRecord = z.infer<typeof SkyAppRecord>

export const SkyAppSummary = appRecord
  .omit({
    work: true,
    code: true,
    data: true,
    dataset: true,
    datasets: true,
    photos: true,
    media: true,
    deckEdits: true,
  })
  .extend({
    origin: z.enum(['kept', 'agent']).optional(),
    liveData: z.boolean().optional(),
    workId: Id.optional(),
    offline: z.boolean().optional(),
    server: z.enum(['starting', 'running', 'offline']).optional(),
    serverRevision: appRecord.shape.revision.optional(),
  })
export type SkyAppSummary = z.infer<typeof SkyAppSummary>

// Only this description crosses the VM boundary. Launch commands and listening ports stay in the guest.
export const HostedApp = SkyAppSummary.pick({
  slug: true,
  title: true,
  summary: true,
  workId: true,
  serverRevision: true,
  createdAt: true,
  updatedAt: true,
  revision: true,
}).extend({
  server: SkyAppSummary.shape.server.unwrap(),
  source: z.literal('agent'),
  kind: z.literal('app'),
})
export type HostedApp = z.infer<typeof HostedApp>

const summaryFields = z.object(SkyAppSummary.shape)
export function appSummary(record: SkyAppRecord): SkyAppSummary {
  const kind = record.kind ?? (inspectSlideDeckCode(record.code).isDeck ? 'slides' : 'app')
  const liveData = Boolean(record.dataset || record.datasets)
  return summaryFields.parse({
    ...record,
    kind,
    ...(record.work && { workId: record.work.id }),
    ...(liveData && { liveData }),
  })
}

export const AgentAppsReport = z.strictObject({
  protocol: z.literal(1),
  agent: z.string().max(40),
  apps: z.array(HostedApp).max(60),
})
export type AgentAppsReport = z.infer<typeof AgentAppsReport>

export const AgentAppDetail = z.strictObject({
  protocol: z.literal(1),
  agent: z.string().max(40),
  app: HostedApp,
})
export type AgentAppDetail = z.infer<typeof AgentAppDetail>

export function slugifyAppTitle(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56)
  if (!base || base === '_api' || base === 'new') return 'view-app'
  return base
}

export function appRevision(
  code: string,
  data?: string,
  photos?: readonly z.infer<typeof ViewPhotoRef>[],
  dataset?: ViewBindings['dataset'],
  datasets?: ViewBindings['datasets'],
  media?: readonly AppMediaAsset[],
): string {
  return hash(
    JSON.stringify([
      code,
      data ?? '',
      photos ?? [],
      ...(dataset ? [dataset] : []),
      ...(datasets ? [{ datasets }] : []),
      ...(media?.length ? [{ media }] : []),
    ]),
  )
}

export async function compileAppPayload(
  app: Pick<SkyAppRecord, 'title' | 'code' | 'data' | 'photos' | 'media' | 'deckEdits' | keyof ViewBindings>,
  resolvePhoto?: (folder: string, photoPath: string) => Promise<Buffer | Uint8Array | undefined>,
  lookup?: ViewLookup,
  resolveMedia?: (asset: AppMediaAsset) => Promise<string | undefined>,
): Promise<
  | {
      ok: true
      payload: {
        compiled: string
        data: Record<string, unknown>
        photos: Record<string, { src: string; alt?: string }>
        title?: string
        deckEdits?: DeckEdits
      }
    }
  | { ok: false; error: string }
> {
  const compiled = await compileView(app.code)
  if (!compiled.ok) return { ok: false, error: compiled.error }

  const result = await resolveViewData(app, lookup)
  if (!result.ok) return result
  const { data } = result

  const photos: Record<string, { src: string; alt?: string }> = {}
  if (app.photos?.length && resolvePhoto) {
    await Promise.all(
      app.photos.map(async (ref) => {
        const bytes = await resolvePhoto(ref.folder, ref.path).catch(() => undefined)
        if (!bytes) return
        photos[ref.id] = {
          src: `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`,
          ...(ref.alt && { alt: ref.alt }),
        }
      }),
    )
  }

  if (app.media?.length && resolveMedia) {
    await Promise.all(
      app.media.map(async (asset) => {
        const src = await resolveMedia(asset).catch(() => undefined)
        if (!src) return
        photos[asset.id] = {
          src,
          ...(asset.alt && { alt: asset.alt }),
        }
      }),
    )
  }

  return {
    ok: true,
    payload: {
      compiled: compiled.compiled,
      data,
      photos,
      title: app.title,
      ...(app.deckEdits && { deckEdits: app.deckEdits }),
    },
  }
}

export function createAppsStore(
  dir: string,
  now: () => string = () => ZonedDateTime.now().toString(),
  filesDir?: string,
) {
  const fileFor = (slug: string) => path.join(dir, `${AppSlug.parse(slug)}.json`)
  const mediaDirFor = (slug: string) => {
    if (!filesDir) throw new Error('Media storage is not configured for this apps store.')
    return path.join(filesDir, AppSlug.parse(slug))
  }
  const inlineMediaDir = () => {
    if (!filesDir) throw new Error('Media storage is not configured for this apps store.')
    return path.join(filesDir, '_inline')
  }

  async function readRecord(slug: string): Promise<SkyAppRecord | null> {
    const parsedSlug = AppSlug.safeParse(slug)
    if (!parsedSlug.success) return null
    const raw = await readOptional(fileFor(parsedSlug.data))
    if (!raw) return null
    try {
      return SkyAppRecord.parse(JSON.parse(raw))
    } catch {
      return null
    }
  }

  // Old snapshots are read-only migration inputs. Keep them out of Chat tools and every kept-app mutation.
  function archived(record: SkyAppRecord) {
    return record.source === 'agent' || !!record.work
  }

  async function get(slug: string) {
    const record = await readRecord(slug)
    return record && !archived(record) ? record : null
  }

  async function forSave(slug: string) {
    const existing = await readRecord(slug)
    if (existing && archived(existing)) throw new Error('This is an archived agent app. Choose a different slug.')
    return existing
  }

  async function listRecords(ownerKey: string | undefined, archives: boolean): Promise<SkyAppSummary[]> {
    let entries: string[]
    try {
      entries = await readdir(dir)
    } catch {
      return []
    }
    const items: SkyAppSummary[] = []
    for (const name of entries) {
      if (!name.endsWith('.json')) continue
      const slug = name.slice(0, -5)
      const record = await readRecord(slug)
      if (!record || archived(record) !== archives) continue
      if (ownerKey && record.ownerKey !== ownerKey) continue
      items.push(appSummary(record))
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async function save(rawInput: SkyAppInput): Promise<SkyAppRecord> {
    const input = SkyAppInput.parse(rawInput)
    const compiled = await compileView(input.code)
    if (!compiled.ok) throw new Error(`App view failed to compile: ${compiled.error}`)
    const slug = input.slug ?? slugifyAppTitle(input.title)
    const existing = await forSave(slug)
    const stamp = now()
    const data = staticAppData(input)
    const media = input.media !== undefined ? input.media : existing?.media
    const deckEdits = input.deckEdits !== undefined ? normalizeDeckEdits(input.deckEdits) : existing?.deckEdits
    const record: SkyAppRecord = SkyAppRecord.parse({
      slug,
      ...(input.kind ? { kind: input.kind } : existing?.kind ? { kind: existing.kind } : {}),
      title: input.title,
      ...(input.summary && { summary: input.summary }),
      ...(input.ownerKey && { ownerKey: input.ownerKey }),
      ...(input.ownerName && { ownerName: input.ownerName }),
      source: input.source,
      code: input.code,
      ...(data !== undefined && { data }),
      ...(input.dataset && { dataset: input.dataset }),
      ...(input.datasets && { datasets: input.datasets }),
      ...(input.photos?.length && { photos: input.photos }),
      ...(media?.length && { media }),
      ...(deckEdits && { deckEdits }),
      createdAt: existing?.createdAt ?? stamp,
      updatedAt: stamp,
      revision: appRevision(input.code, data, input.photos, input.dataset, input.datasets, media),
    })
    await mkdir(dir, { recursive: true })
    await atomicWrite(fileFor(slug), JSON.stringify(record, null, 2))
    return record
  }

  async function patchDeckEdits(slug: string, rawEdits: DeckEdits | null): Promise<SkyAppRecord | null> {
    const existing = await get(slug)
    if (!existing) return null
    const parsed = rawEdits === null ? undefined : normalizeDeckEdits(DeckEdits.parse(rawEdits))
    const { deckEdits: _old, ...rest } = existing
    const updated = SkyAppRecord.parse({
      ...rest,
      ...(parsed && { deckEdits: parsed }),
      updatedAt: now(),
    })
    await atomicWrite(fileFor(existing.slug), JSON.stringify(updated, null, 2))
    return updated
  }

  async function addMedia(
    slug: string,
    file: { id?: string; name: string; bytes: Uint8Array; alt?: string },
  ): Promise<{ record: SkyAppRecord; asset: AppMediaAsset }> {
    const existing = await get(slug)
    if (!existing) throw new Error(`App “${slug}” does not exist.`)
    const mime = mediaMimeForName(file.name)
    if (!mime) throw new Error('Image must be a PNG, JPEG, WebP, or SVG file.')
    if (file.bytes.byteLength === 0 || file.bytes.byteLength > MAX_MEDIA_BYTES) {
      throw new Error('Image file must be between 1 byte and 5 MB.')
    }
    const cleanBytes = mime === 'image/svg+xml' ? sanitizeSvgBytes(file.bytes) : file.bytes
    const existingIds = new Set((existing.media ?? []).map((m) => m.id))
    let id = file.id?.trim() ? PhotoId.parse(file.id.trim()) : slugifyMediaId(file.name, 'image')
    if (!file.id?.trim()) {
      const base = id
      let suffix = 2
      while (existingIds.has(id)) {
        id = `${base}-${suffix++}`.slice(0, 64)
      }
      id = PhotoId.parse(id)
    }
    const filename = safeMediaFilename(`${id}${path.extname(file.name).toLowerCase()}`, id)
    const targetDir = mediaDirFor(existing.slug)
    await mkdir(targetDir, { recursive: true })
    await writeFile(path.join(targetDir, filename), cleanBytes)
    const asset = AppMediaAsset.parse({
      id,
      filename,
      mime,
      ...(file.alt?.trim() && { alt: file.alt.trim() }),
    })
    const prev = (existing.media ?? []).filter((m) => m.id !== id)
    const nextMedia = [...prev, asset]
    const { createdAt: _c, updatedAt: _u, revision: _r, work: _work, ...rest } = existing
    const record = await save({ ...rest, source: 'chat', media: nextMedia })
    return { record, asset }
  }

  async function addMediaFromPath(
    slug: string,
    opts: { id: string; sourcePath: string; alt?: string },
  ): Promise<{ record: SkyAppRecord; asset: AppMediaAsset }> {
    const info = await stat(opts.sourcePath).catch(() => null)
    if (!info?.isFile()) throw new Error(`Image file not found at ${opts.sourcePath}.`)
    if (info.size > MAX_MEDIA_BYTES) throw new Error('Image file exceeds 5 MB limit.')
    const bytes = new Uint8Array(await readFile(opts.sourcePath))
    return addMedia(slug, { id: opts.id, name: path.basename(opts.sourcePath), bytes, alt: opts.alt })
  }

  async function removeMedia(
    slug: string,
    id: string,
    moveToTrash: (filePath: string) => Promise<unknown>,
  ): Promise<SkyAppRecord | null> {
    const existing = await get(slug)
    if (!existing) return null
    const parsedId = PhotoId.safeParse(id)
    if (!parsedId.success) return existing
    const targetAsset = (existing.media ?? []).find((m) => m.id === parsedId.data)
    if (targetAsset && filesDir) {
      const targetPath = path.join(mediaDirFor(existing.slug), targetAsset.filename)
      if ((await stat(targetPath).catch(() => null))?.isFile()) {
        await moveToTrash(targetPath)
      }
    }
    const remaining = (existing.media ?? []).filter((m) => m.id !== parsedId.data)
    const { createdAt: _c, updatedAt: _u, revision: _r, media: _old, work: _work, ...rest } = existing
    return save({ ...rest, source: 'chat', media: remaining })
  }

  async function readMediaDataUri(slug: string, asset: AppMediaAsset): Promise<string | undefined> {
    if (!filesDir) return undefined
    const parsedSlug = AppSlug.safeParse(slug)
    const parsedFile = AssetFilename.safeParse(asset.filename)
    if (!parsedSlug.success || !parsedFile.success) return undefined
    try {
      const bytes = await readFile(path.join(filesDir, parsedSlug.data, parsedFile.data))
      return `data:${asset.mime};base64,${Buffer.from(bytes).toString('base64')}`
    } catch {
      return undefined
    }
  }

  async function saveInlineMediaFromPath(opts: {
    id: string
    sourcePath: string
    alt?: string
  }): Promise<InlineMediaRef> {
    const info = await stat(opts.sourcePath).catch(() => null)
    if (!info?.isFile()) throw new Error(`Image file not found at ${opts.sourcePath}.`)
    if (info.size > MAX_MEDIA_BYTES) throw new Error('Image file exceeds 5 MB limit.')
    const mime = mediaMimeForName(opts.sourcePath)
    if (!mime) throw new Error('Image must be a PNG, JPEG, WebP, or SVG file.')
    const raw = new Uint8Array(await readFile(opts.sourcePath))
    const bytes = mime === 'image/svg+xml' ? sanitizeSvgBytes(raw) : raw
    const digest = hash(Buffer.from(bytes).toString('base64')).slice(0, 16)
    const ext = path.extname(opts.sourcePath).toLowerCase()
    const filename = AssetFilename.parse(`${digest}${ext}`)
    const targetDir = inlineMediaDir()
    await mkdir(targetDir, { recursive: true })
    await writeFile(path.join(targetDir, filename), bytes)
    return InlineMediaRef.parse({
      id: PhotoId.parse(opts.id),
      filename,
      mime,
      ...(opts.alt?.trim() && { alt: opts.alt.trim() }),
    })
  }

  async function readInlineMediaDataUri(ref: InlineMediaRef): Promise<string | undefined> {
    if (!filesDir) return undefined
    const parsedFile = AssetFilename.safeParse(ref.filename)
    if (!parsedFile.success) return undefined
    try {
      const bytes = await readFile(path.join(inlineMediaDir(), parsedFile.data))
      return `data:${ref.mime};base64,${Buffer.from(bytes).toString('base64')}`
    } catch {
      return undefined
    }
  }

  async function adoptInlineMedia(slug: string, refs: readonly InlineMediaRef[]): Promise<AppMediaAsset[]> {
    if (!filesDir || refs.length === 0) return []
    await forSave(slug)
    const targetDir = mediaDirFor(slug)
    await mkdir(targetDir, { recursive: true })
    const adopted: AppMediaAsset[] = []
    for (const ref of refs) {
      const parsed = InlineMediaRef.safeParse(ref)
      if (!parsed.success) continue
      const srcPath = path.join(inlineMediaDir(), parsed.data.filename)
      if (!(await stat(srcPath).catch(() => null))?.isFile()) continue
      const ext = path.extname(parsed.data.filename).toLowerCase()
      const destFilename = safeMediaFilename(`${parsed.data.id}${ext}`, parsed.data.id)
      await copyFile(srcPath, path.join(targetDir, destFilename))
      adopted.push(
        AppMediaAsset.parse({
          id: parsed.data.id,
          filename: destFilename,
          mime: parsed.data.mime,
          ...(parsed.data.alt && { alt: parsed.data.alt }),
        }),
      )
    }
    return adopted
  }

  async function remove(slug: string, moveToTrash: (filePath: string) => Promise<unknown>): Promise<boolean> {
    const parsedSlug = AppSlug.safeParse(slug)
    if (!parsedSlug.success) return false
    const existing = await get(parsedSlug.data)
    if (!existing) return false
    await moveToTrash(fileFor(parsedSlug.data))
    if (filesDir) {
      const assetsDir = path.join(filesDir, parsedSlug.data)
      if ((await stat(assetsDir).catch(() => null))?.isDirectory()) {
        await moveToTrash(assetsDir)
      }
    }
    return true
  }

  return {
    dir,
    filesDir,
    get,
    list: (ownerKey?: string) => listRecords(ownerKey, false),
    migration: { get: readRecord, list: (ownerKey: string) => listRecords(ownerKey, true) },
    save,
    patchDeckEdits,
    addMedia,
    addMediaFromPath,
    removeMedia,
    readMediaDataUri,
    saveInlineMediaFromPath,
    readInlineMediaDataUri,
    adoptInlineMedia,
    remove,
  }
}

export type AppsStore = ReturnType<typeof createAppsStore>
