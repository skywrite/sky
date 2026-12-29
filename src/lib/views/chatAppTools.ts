import { tool } from 'ai'
import { z } from 'zod'
import {
  AppSlug,
  type AppsStore,
  inspectSlideDeckCode,
  SkyAppInput,
  type SkyAppSummary,
  slugifyAppTitle,
} from './apps.ts'
import { compileView } from './compile.ts'
import { resolveViewData, viewBindings, type ViewLookup } from './dataset.ts'
import { type LocalAssetRoots, resolveLocalFile } from './localFiles.ts'
import { AssignmentView, PhotoId } from './schema.ts'

export const CHAT_APP_INSTRUCTIONS = `## Persistent Apps (\`save_app\`, \`list_apps\`, \`read_app\`)

When the owner asks to create, build, save, or update a persistent **App** (such as a dashboard, tracker,
cockpit, calculator, or ongoing workbench they can revisit on \`/apps\`), call \`save_app\` directly instead of
making them click Keep as App:
- Use a stable lowercase URL \`slug\` (e.g. \`"monthly-cash-flow"\`, \`"weekly-cut-cockpit"\`), clear \`title\`, short
  \`summary\`, \`@sky/view\` TSX \`code\`, optional JSON \`data\`, optional live \`datasets\` queries (omitting \`revision\`
  so \`/apps/<slug>\` refreshes live data on open), and optional local \`images: [{ id, path, alt? }]\`.
- Call \`list_apps\` or \`read_app\` first when updating an existing App so you preserve its slug, layout, datasets,
  and attached images cleanly. Re-calling \`save_app\` with the same \`slug\` updates the App in place.
- \`save_app\` automatically renders a live interactive preview card right in Chat with a direct **Open App →** link.
- Keep one-off charts and Slide Decks on \`render_view\`. Never embed remote \`http(s)://\` image URLs or \`fetch()\`.`

export function appsPromptSummary(items: readonly SkyAppSummary[]): string {
  const saved = items.filter((item) => item.kind !== 'slides')
  if (saved.length === 0) return ''
  const lines = [
    'Saved Sky Apps on /apps (call `read_app` before modifying an existing App, and reuse its `slug` in `save_app` to update in place):',
  ]
  for (const app of saved.slice(0, 24)) {
    const live = app.liveData ? ' [live data]' : ''
    const summary = app.summary ? ` — ${app.summary}` : ''
    lines.push(`- \`${app.slug}\`: "${app.title}"${live}${summary}`)
  }
  return lines.join('\n')
}

const ChatAppImageInput = z.strictObject({
  id: PhotoId.describe('Short identifier referenced via <PhotoFocus photoId="..." /> or <SlideMedia id="..." />.'),
  path: z.string().trim().min(1).max(600).describe('Local path to a PNG, JPG, WebP, or SVG image file.'),
  alt: z.string().trim().max(200).optional(),
})

const ChatSaveAppInput = z.strictObject({
  slug: AppSlug.optional().describe('Lowercase URL slug, e.g. "weekly-budget". Derived from title if omitted.'),
  title: SkyAppInput.shape.title,
  summary: SkyAppInput.shape.summary,
  code: AssignmentView.shape.code,
  data: AssignmentView.shape.data,
  ...viewBindings.shape,
  images: z.array(ChatAppImageInput).max(24).optional(),
})

export interface ChatAppToolsOptions {
  lookup?: ViewLookup
  roots?: LocalAssetRoots
}

/**
 * Regular Sky Chat tools for creating, listing, inspecting, and updating persistent Apps on `/apps`.
 */
export function createChatAppTools(apps: AppsStore, options: ChatAppToolsOptions = {}) {
  const { lookup, roots } = options

  const list_apps = tool({
    description: 'List persistent Sky Apps currently saved on /apps so you can reference or update them in place.',
    inputSchema: z.strictObject({}),
    execute: async () => {
      const items = (await apps.list()).filter((item) => item.kind !== 'slides')
      return {
        ok: true as const,
        apps: items.map((item) => ({
          slug: item.slug,
          title: item.title,
          ...(item.summary && { summary: item.summary }),
          url: `/apps/${encodeURIComponent(item.slug)}`,
          liveData: Boolean(item.liveData),
          ownerName: item.ownerName ?? 'Sky',
          updatedAt: item.updatedAt,
        })),
      }
    },
  })

  const read_app = tool({
    description:
      'Read the current TSX code, JSON data, dataset queries, and attached images of an existing Sky App before updating it.',
    inputSchema: z.strictObject({ slug: AppSlug }),
    execute: async ({ slug }) => {
      const record = await apps.get(slug)
      if (!record) {
        return { ok: false as const, error: `App “${slug}” was not found. Call list_apps to see saved slugs.` }
      }
      const kind = record.kind ?? (inspectSlideDeckCode(record.code).isDeck ? 'slides' : 'app')
      return {
        ok: true as const,
        app: {
          slug: record.slug,
          kind,
          title: record.title,
          ...(record.summary && { summary: record.summary }),
          url:
            kind === 'slides'
              ? `/slides/${encodeURIComponent(record.slug)}`
              : `/apps/${encodeURIComponent(record.slug)}`,
          code: record.code,
          ...(record.data !== undefined && { data: record.data }),
          ...(record.dataset && { dataset: record.dataset }),
          ...(record.datasets && { datasets: record.datasets }),
          ...(record.media?.length && {
            media: record.media.map((m) => ({ id: m.id, ...(m.alt && { alt: m.alt }) })),
          }),
          updatedAt: record.updatedAt,
        },
      }
    },
  })

  const save_app = tool({
    description:
      'Create or update a persistent Sky App on /apps (dashboard, tracker, calculator, or interactive tool) using @sky/view TSX, optional JSON data, live dataset bindings, and optional local images. Renders a live preview inline in Chat.',
    inputSchema: ChatSaveAppInput,
    execute: async (input, execOptions) => {
      const compiled = await compileView(input.code)
      if (!compiled.ok) {
        return {
          ok: false as const,
          error: `App failed to compile: ${compiled.error} Fix the TSX imports/syntax and retry.`,
        }
      }

      let previewData = input.data
      if (input.dataset || input.datasets) {
        const resolved = await resolveViewData(input, lookup, execOptions.abortSignal)
        if (!resolved.ok) return resolved
        previewData = JSON.stringify(resolved.data)
        if (!AssignmentView.shape.data.safeParse(previewData).success) {
          return { ok: false as const, error: 'Select fewer rows or columns to fit this App.' }
        }
      }

      const targetSlug = input.slug ?? slugifyAppTitle(input.title)
      const existing = await apps.get(targetSlug)
      if (existing?.work) {
        return {
          ok: false as const,
          error: 'This App belongs to an agent assignment. Choose a different slug or edit it on that agent’s page.',
        }
      }

      const deck = inspectSlideDeckCode(input.code)
      const kind = deck.isDeck ? ('slides' as const) : ('app' as const)

      const warnings: string[] = []
      const resolvedImages: Array<{ id: string; sourcePath: string; alt?: string }> = []
      if (input.images?.length) {
        const seen = new Set<string>()
        for (const img of input.images) {
          if (seen.has(img.id)) continue
          seen.add(img.id)
          const found = await resolveLocalFile(img.path, roots ?? {})
          if (!found) {
            warnings.push(`Image “${img.id}” was not found at ${img.path}.`)
            continue
          }
          resolvedImages.push({ id: img.id, sourcePath: found, ...(img.alt && { alt: img.alt }) })
        }
      }

      let saved = await apps.save({
        slug: targetSlug,
        kind,
        title: input.title,
        ...(input.summary && { summary: input.summary }),
        ownerName: 'Sky',
        source: 'chat',
        code: input.code,
        ...(input.data !== undefined && { data: input.data }),
        ...(input.dataset && { dataset: input.dataset }),
        ...(input.datasets && { datasets: input.datasets }),
      })

      if (resolvedImages.length && apps.filesDir) {
        for (const img of resolvedImages) {
          try {
            const added = await apps.addMediaFromPath(saved.slug, img)
            saved = added.record
          } catch (err) {
            warnings.push(`Image “${img.id}” skipped: ${err instanceof Error ? err.message : 'could not attach file.'}`)
          }
        }
      }

      const url =
        kind === 'slides' ? `/slides/${encodeURIComponent(saved.slug)}` : `/apps/${encodeURIComponent(saved.slug)}`

      return {
        ok: true as const,
        action: existing ? ('updated' as const) : ('created' as const),
        kind,
        slug: saved.slug,
        url,
        title: saved.title,
        ...(saved.summary && { summary: saved.summary }),
        liveData: Boolean(saved.dataset || saved.datasets),
        revision: saved.revision,
        view: {
          title: saved.title,
          code: saved.code,
          ...(previewData !== undefined && { data: previewData }),
          ...(saved.media?.length && { mediaSlug: saved.slug }),
        },
        ...(warnings.length > 0 && { warnings }),
      }
    },
  })

  return { save_app, list_apps, read_app }
}
