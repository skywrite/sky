import { viewQuery } from '#lib/datasets/protocol.ts'
import type { RenderViewOutput } from '#lib/views/chatTool.ts'

function extractRenderViewOutput(output: unknown): RenderViewOutput['view'] | null {
  if (!output || typeof output !== 'object') return null
  const record = output as Record<string, unknown>
  if (record.ok !== true || !record.view || typeof record.view !== 'object') return null
  const view = record.view as Record<string, unknown>
  if (typeof view.title !== 'string' || typeof view.code !== 'string') return null
  const dataset = viewQuery.safeParse(view.dataset)
  return {
    ...(dataset.success && { dataset: dataset.data }),
    title: view.title,
    code: view.code,
    ...(typeof view.data === 'string' && { data: view.data }),
  }
}

export interface ChatRunView {
  key: string
  view: RenderViewOutput['view']
}

/** Extract successfully compiled `render_view` tool outputs belonging to one assistant turn. */
export function viewsOfRuns(
  runs: ReadonlyArray<{ tool: string; status: string | null; callId?: string; output?: unknown }> | undefined,
): ChatRunView[] {
  if (!runs?.length) return []
  const result: ChatRunView[] = []
  for (const [index, run] of runs.entries()) {
    if (run.tool !== 'render_view' || run.status !== 'success') continue
    const view = extractRenderViewOutput(run.output)
    if (!view) continue
    result.push({ key: run.callId ?? `view-${index}`, view })
  }
  return result
}
