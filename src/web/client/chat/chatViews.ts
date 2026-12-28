import type { RenderViewOutput } from '#lib/views/chatTool.ts'
import { viewBindings } from '#lib/views/dataset.ts'
import type { SavedAppLink } from '../views/InlineViewCard.tsx'

function extractRenderViewOutput(output: unknown): { view: RenderViewOutput['view']; savedApp?: SavedAppLink } | null {
  if (!output || typeof output !== 'object') return null
  const record = output as Record<string, unknown>
  if (record.ok !== true || !record.view || typeof record.view !== 'object') return null
  const view = record.view as Record<string, unknown>
  if (typeof view.title !== 'string' || typeof view.code !== 'string') return null
  const bindings = viewBindings.safeParse(view)
  const savedApp =
    typeof record.slug === 'string' && typeof record.url === 'string'
      ? {
          slug: record.slug,
          href: record.url,
          ...(record.kind === 'slides' && { kind: 'slides' as const }),
        }
      : undefined
  return {
    view: {
      ...(bindings.success && bindings.data),
      title: view.title,
      code: view.code,
      ...(typeof view.data === 'string' && { data: view.data }),
    },
    ...(savedApp && { savedApp }),
  }
}

export interface ChatRunView {
  key: string
  view: RenderViewOutput['view']
  savedApp?: SavedAppLink
}

/** Extract successfully compiled `render_view` tool outputs belonging to one assistant turn. */
export function viewsOfRuns(
  runs: ReadonlyArray<{ tool: string; status: string | null; callId?: string; output?: unknown }> | undefined,
): ChatRunView[] {
  if (!runs?.length) return []
  const result: ChatRunView[] = []
  for (const [index, run] of runs.entries()) {
    if (run.tool !== 'render_view' || run.status !== 'success') continue
    const extracted = extractRenderViewOutput(run.output)
    if (!extracted) continue
    result.push({
      key: run.callId ?? `view-${index}`,
      view: extracted.view,
      ...(extracted.savedApp && { savedApp: extracted.savedApp }),
    })
  }
  return result
}
