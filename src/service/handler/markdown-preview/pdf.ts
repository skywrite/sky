import { exportMarkdownPdf } from '#lib/markdownPdf/mod.ts'
import type { MarkdownPreviewTheme } from './types.ts'

/** Exports a previewed markdown file to a new PDF in the output folder and returns its path. */
export async function exportMarkdownPreviewPdf(filePath: string, theme: MarkdownPreviewTheme): Promise<string> {
  const { pdfPath } = await exportMarkdownPdf(filePath, { theme })
  return pdfPath
}
