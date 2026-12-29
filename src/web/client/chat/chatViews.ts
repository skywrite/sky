import type { RenderViewOutput } from '#lib/views/chatTool.ts'
import { viewBindings } from '#lib/views/dataset.ts'
import { InlineMediaRef } from '#lib/views/schema.ts'
import type { SavedAppLink } from '../views/InlineViewCard.tsx'

function extractRenderViewOutput(
  toolName: string,
  output: unknown,
): { view: RenderViewOutput['view']; savedApp?: SavedAppLink; themeHref?: string } | null {
  if (!output || typeof output !== 'object') return null
  const record = output as Record<string, unknown>
  if (record.ok !== true || !record.view || typeof record.view !== 'object') return null
  const view = record.view as Record<string, unknown>
  if (typeof view.title !== 'string' || typeof view.code !== 'string') return null
  const bindings = viewBindings.safeParse(view)
  if (toolName === 'save_theme') {
    const themeHref = typeof record.themeHref === 'string' ? record.themeHref : '/made/themes'
    return {
      view: {
        title: view.title,
        code: view.code,
        ...(typeof view.data === 'string' && { data: view.data }),
      },
      themeHref,
    }
  }
  const savedApp =
    typeof record.slug === 'string' && typeof record.url === 'string'
      ? {
          slug: record.slug,
          href: record.url,
          ...(record.kind === 'slides' && { kind: 'slides' as const }),
        }
      : undefined
  const parsedInlineMedia = Array.isArray(view.inlineMedia)
    ? view.inlineMedia
        .map((item) => InlineMediaRef.safeParse(item))
        .filter((r) => r.success)
        .map((r) => r.data)
    : []
  return {
    view: {
      ...(bindings.success && bindings.data),
      title: view.title,
      code: view.code,
      ...(typeof view.data === 'string' && { data: view.data }),
      ...(parsedInlineMedia.length > 0 && { inlineMedia: parsedInlineMedia }),
      ...(typeof view.mediaSlug === 'string' && { mediaSlug: view.mediaSlug }),
    },
    ...(savedApp && { savedApp }),
  }
}

export interface ChatRunView {
  key: string
  view: RenderViewOutput['view']
  savedApp?: SavedAppLink
  /** Set when this view is a live theme preview returned by `save_theme`. */
  themeHref?: string
}

/** Extract successfully compiled `render_view`, `save_app`, and `save_theme` preview outputs belonging to one assistant turn. */
export function viewsOfRuns(
  runs: ReadonlyArray<{ tool: string; status: string | null; callId?: string; output?: unknown }> | undefined,
): ChatRunView[] {
  if (!runs?.length) return []
  const result: ChatRunView[] = []
  for (const [index, run] of runs.entries()) {
    if (
      (run.tool !== 'render_view' && run.tool !== 'save_app' && run.tool !== 'save_theme') ||
      run.status !== 'success'
    )
      continue
    const extracted = extractRenderViewOutput(run.tool, run.output)
    if (!extracted) continue
    result.push({
      key: run.callId ?? `view-${index}`,
      view: extracted.view,
      ...(extracted.savedApp && { savedApp: extracted.savedApp }),
      ...(extracted.themeHref && { themeHref: extracted.themeHref }),
    })
  }
  return result
}
