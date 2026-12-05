import { MARKDOWN_PDF_THEMES, type MarkdownPdfTheme } from '#lib/markdownPdf/mod.ts'

export const MARKDOWN_PREVIEW_THEMES = MARKDOWN_PDF_THEMES

export type MarkdownPreviewTheme = MarkdownPdfTheme

export interface MarkdownPreviewRequest {
  filePath: string
  relativePath: string
  theme: MarkdownPreviewTheme
}
