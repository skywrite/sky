import { mkdir, readdir } from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { atomicWrite, hash, readOptional } from '#lib/outbox/files.ts'
import { Id } from '#lib/workstreams/types.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { compileView } from './compile.ts'
import { resolveViewData, staticAppData, viewBindings, type ViewBindings, type ViewLookup } from './dataset.ts'
import { AppSlug, AssignmentView, distinctPhotos, photoRule, ViewPhotoRef, workspacePhotos } from './schema.ts'

export { AppSlug }

export const AppKind = z.enum(['app', 'slides'])
export type AppKind = z.infer<typeof AppKind>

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
  source: z.enum(['agent', 'chat']).default('chat'),
  code: AssignmentView.shape.code,
  data: AssignmentView.shape.data,
  ...viewBindings.shape,
  photos: z.array(ViewPhotoRef).max(24).optional(),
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
  createdAt: z.string().max(40),
  updatedAt: z.string().max(40),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
})
export const SkyAppRecord = appRecord.refine(
  (app) => distinctPhotos({ photos: app.photos, workspacePhotos: app.work?.workspacePhotos }),
  photoRule,
)
export type SkyAppRecord = z.infer<typeof SkyAppRecord>

export const SkyAppSummary = appRecord
  .omit({ work: true, code: true, data: true, dataset: true, datasets: true, photos: true })
  .extend({
    origin: z.enum(['kept', 'agent']).optional(),
  })
export type SkyAppSummary = z.infer<typeof SkyAppSummary>

const summaryFields = z.object(SkyAppSummary.shape)
export function appSummary(record: SkyAppRecord): SkyAppSummary {
  const kind = record.kind ?? (inspectSlideDeckCode(record.code).isDeck ? 'slides' : 'app')
  return summaryFields.parse({ ...record, kind })
}

export const AgentAppsReport = z.strictObject({
  protocol: z.literal(1),
  agent: z.string().max(40),
  apps: z.array(SkyAppSummary).max(60),
})
export type AgentAppsReport = z.infer<typeof AgentAppsReport>

export const AgentAppDetail = z.strictObject({
  protocol: z.literal(1),
  agent: z.string().max(40),
  app: SkyAppRecord,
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
  work?: SkyAppRecord['work'],
  datasets?: ViewBindings['datasets'],
): string {
  return hash(
    JSON.stringify([
      code,
      data ?? '',
      photos ?? [],
      ...(dataset ? [dataset] : []),
      ...(work ? [work] : []),
      ...(datasets ? [{ datasets }] : []),
    ]),
  )
}

export async function compileAppPayload(
  app: Pick<SkyAppRecord, 'title' | 'code' | 'data' | 'photos' | keyof ViewBindings>,
  resolvePhoto?: (folder: string, photoPath: string) => Promise<Buffer | Uint8Array | undefined>,
  lookup?: ViewLookup,
): Promise<
  | {
      ok: true
      payload: {
        compiled: string
        data: Record<string, unknown>
        photos: Record<string, { src: string; alt?: string }>
        title?: string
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

  return { ok: true, payload: { compiled: compiled.compiled, data, photos, title: app.title } }
}

export function createAppsStore(dir: string, now: () => string = () => ZonedDateTime.now().toString()) {
  const fileFor = (slug: string) => path.join(dir, `${AppSlug.parse(slug)}.json`)

  async function get(slug: string): Promise<SkyAppRecord | null> {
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

  async function list(ownerKey?: string): Promise<SkyAppSummary[]> {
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
      const record = await get(slug)
      if (!record) continue
      if (ownerKey && record.ownerKey !== ownerKey) continue
      items.push(appSummary(record))
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async function save(rawInput: SkyAppInput, work?: SkyAppRecord['work']): Promise<SkyAppRecord> {
    const input = SkyAppInput.parse(rawInput)
    const compiled = await compileView(input.code)
    if (!compiled.ok) throw new Error(`App view failed to compile: ${compiled.error}`)
    const slug = input.slug ?? slugifyAppTitle(input.title)
    const existing = await get(slug)
    if (existing?.work && existing.work.id !== work?.id)
      throw new Error('This app belongs to another assignment. Refresh it there or choose a different slug.')
    const stamp = now()
    const data = staticAppData(input)
    const record: SkyAppRecord = SkyAppRecord.parse({
      slug,
      ...(input.kind && { kind: input.kind }),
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
      createdAt: existing?.createdAt ?? stamp,
      updatedAt: stamp,
      ...(work && { work }),
      revision: appRevision(input.code, data, input.photos, input.dataset, work, input.datasets),
    })
    await mkdir(dir, { recursive: true })
    await atomicWrite(fileFor(slug), JSON.stringify(record, null, 2))
    return record
  }

  async function remove(slug: string, moveToTrash: (filePath: string) => Promise<unknown>): Promise<boolean> {
    const parsedSlug = AppSlug.safeParse(slug)
    if (!parsedSlug.success) return false
    const existing = await get(parsedSlug.data)
    if (!existing) return false
    await moveToTrash(fileFor(parsedSlug.data))
    return true
  }

  return { dir, get, list, save, remove }
}

export type AppsStore = ReturnType<typeof createAppsStore>
