import type { MadeRun } from '#lib/made/types.ts'

const fields = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}

/** Playable results belong in the reply even when the activity list folds away. */
export function playsInReply(run: MadeRun): boolean {
  return run.tool === 'ai_podcast' && madeByRun(run)
}

/**
 * Whether a finished run made something Sky Made lists, so the chat can point there. It mirrors
 * what the service records: a PDF that is not a draft, an image run, a recorded podcast, a Notion
 * page, and a Google mission only when it created or changed a file.
 */
export function madeByRun(run: MadeRun): boolean {
  if (run.status !== 'success' || !run.callId) return false
  const input = fields(run.input)
  const output = fields(run.output)
  if (output.success === false) return false
  if (run.tool === 'markdown_pdf')
    return input.draft !== true && output.draft !== true && typeof output.pdfPath === 'string'
  if (run.tool === 'ai_image') return Array.isArray(output.images) || Array.isArray(output.imageArtifacts)
  if (run.tool === 'ai_podcast') return typeof output.path === 'string' && output.path.trim() !== ''
  if (run.tool === 'notion_new' || run.tool === 'notion_table_new' || run.tool === 'notion_edit')
    return typeof output.url === 'string'
  if (run.tool === 'google_agent')
    return (
      Array.isArray(output.files) &&
      output.files.some((file) => ['created', 'updated'].includes(String(fields(file).action)))
    )
  if (run.tool === 'render_view')
    return output.ok === true && output.kind === 'slides' && typeof output.url === 'string'
  return false
}
