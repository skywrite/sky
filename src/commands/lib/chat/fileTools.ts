/**
 * read_file — the chat tool that brings a local or Slack document into the conversation.
 *
 * The model names a path; the tool loads it (PDFs and images as bytes, Office,
 * Apple, spreadsheet and text formats as text — see lib/documents), copies it
 * into the day's notebook attachments unless it is already a notebook
 * Markdown record, which the host records in `rel:` instead. It hands the
 * content to the model as the tool result. Full chat hosts read a PDF as its text by page,
 * whole when it fits one read, and transcribe images. The private browser reader retains native file parts. From
 * then on its recorded findings and source reference remain available;
 * native payloads are reopened when a later question needs more detail.
 *
 * Built in like the web tools rather than a @AIChatTool command: its output
 * is the document itself, which has no meaning outside a model turn.
 */

import { Buffer } from 'node:buffer'
import { realpath } from 'node:fs/promises'
import * as path from 'node:path'
import { jsonSchema, type Tool, tool, type UserContent } from 'ai'
import {
  fetchSlackFile,
  isSlackFileUrl,
  parseSlackFileTarget,
  type SlackFileTarget,
} from '#commands/all/slack/read/lib/slackImages.ts'
import { IMAGE_EXTENSIONS, loadDocument, type LoadedDocument, PDF_EXTENSIONS } from '#lib/documents/loadDocument.ts'
import { copyToDayAttachments, safeAttachmentName, writeBytesToDayAttachments } from '#lib/notebook/attachments.ts'
import { slugify } from '#lib/string/mod.ts'
import { type AttachmentRead, documentAttachmentReads } from '#shared/models/Chat/attachmentReads.ts'
import type { Attachment } from '#shared/models/Markdown/Document/attachment.ts'
import { Document } from '#shared/models/Markdown/mod.ts'
import type { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { imageReadError, type ImageReader, type ImageReading } from './imageReader.ts'
import { PdfReader, type PdfReading, type PdfRequest, readOriginalPdfPage } from './pdfReader.ts'
import { type FileLookupFailure, pathInside, resolveReadFile } from './resolveReadFile.ts'

export { resolveFilePath } from './resolveReadFile.ts'
export type { ReadFileInput } from '#shared/models/Chat/attachmentReads.ts'

/** What toModelOutput returns — the SDK exports the hook's type but not its result's. */
export type ToolResultOutput = Awaited<ReturnType<NonNullable<Tool['toModelOutput']>>>

export const READ_FILE_TOOL = 'read_file'

/**
 * Shared import limit for local files, uploads and the private browser.
 * Native image and browser inputs also have to fit after base64 encoding.
 */
export const MAX_FILE_BYTES = 20 * 1024 * 1024

/** Text past this is cut: a document is read into context, not instead of it. */
export const MAX_TEXT_CHARS = 200_000

export interface FileToolsOptions {
  /** Retain successful PDF readings across turns of this chat only. */
  pdfReader?: PdfReader
  /** The chat's notebook day — the copy lands in this day's attachments */
  today: PlainDate
  /** The attachments root (DIR_DAY_ATTACHMENTS) */
  attachmentsRoot: string
  /** Where a relative path resolves from — the user's shell directory */
  cwd: string
  /** A private browser task may read its downloads only, never profiles, logs, or provider state. */
  allowedRoot?: string
  /** The name a copy goes by, when the file's own says less */
  copyAs?: string
  /** Fires once per read with the copy's attachment ref — the host carries it into the transcript */
  onAttachments: (files: Attachment[]) => void
  /** Show the original name while a downloaded Slack file is still being read. */
  onSlackFile?: (tool: 'read_file' | 'read_image', callId: string, name: string) => void
  /** Full chat hosts record reads of existing notebook Markdown without importing another copy. */
  notebook?: {
    dir: string
    attachmentReads?: () => Promise<AttachmentRead[]>
    onRead: (paths: string[], attachments?: AttachmentRead[]) => void
  }
}

export type ReadChatFileInput = PdfRequest & {
  originals?: boolean
  path?: string
  document?: string
  slackFile?: string
  workspace?: string
}

type ImageOptions = {
  reader?: ImageReader
  only?: boolean
  question?: string
  signal?: AbortSignal
  onSlackFile?: (name: string) => void
}

export type ReadFileOutput =
  | ({
      success: true
      /** The source, resolved */
      path: string
      kind: LoadedDocument['kind']
      mediaType?: string
      bytes: number
      reading?: ImageReading
      pdf?: PdfReading
      /** Text documents: characters handed to the model, after any cut */
      chars?: number
      /** Text documents: characters in the whole document, when it was cut */
      totalChars?: number
      attachmentReads?: AttachmentRead[]
      sourceDocument?: string
      slack?: {
        fileId?: string
        name: string
        title?: string
        link?: string
        workspace: string
        preview?: boolean
      }
    } & ReadFileLocation)
  | FileLookupFailure

type ReadFileLocation =
  | { source: 'attachment'; attachment: string; attachmentPath: string; notebookPath?: never }
  | { source: 'notebook'; notebookPath: string; attachment?: never; attachmentPath?: never }

export type ReadFileSuccess = Extract<ReadFileOutput, { success: true }>

/**
 * What execute loaded, kept for toModelOutput by tool call id — the raw
 * output stays small JSON (it is logged and token-estimated as such) while
 * the document itself is built into the model-facing result. Bounded: a
 * session reads a handful of files, and a miss re-reads the copy.
 */
const loaded = new Map<string, LoadedDocument>()
const MAX_REMEMBERED = 8

function remember(toolCallId: string, document: LoadedDocument): void {
  loaded.set(toolCallId, document)
  while (loaded.size > MAX_REMEMBERED) {
    const oldest = loaded.keys().next().value
    if (oldest === undefined) break
    loaded.delete(oldest)
  }
}

/** `<day>_Chat_<slugged stem><ext>` — the same shape Slack and email captures use. */
export function attachmentFileName(day: PlainDate, filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  const stem = path.basename(filePath, path.extname(filePath))
  const slug = slugify(stem, { preserveCase: true, suggestedLength: 60 }) || 'file'
  return `${day.ymd}_Chat_${slug}${ext}`
}

export async function retainAttachment(resolved: string, options: FileToolsOptions) {
  const copied = await copyToDayAttachments({
    sourcePath: resolved,
    attachmentsRoot: options.attachmentsRoot,
    day: options.today,
    fileName: attachmentFileName(options.today, options.copyAs ?? resolved),
  })
  if (copied) options.onAttachments([copied.attachment])
  return copied
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Cut text documents to the budget, reporting the whole length. */
function fitText(document: LoadedDocument): { document: LoadedDocument; totalChars?: number } {
  if (document.kind !== 'text' || document.text.length <= MAX_TEXT_CHARS) return { document }
  return { document: { kind: 'text', text: document.text.slice(0, MAX_TEXT_CHARS) }, totalChars: document.text.length }
}

/** The lines above the content: where it came from, where the copy lives, what it is. */
function describe(output: ReadFileSuccess): string {
  const lines = [`File: ${output.path}`]
  if (output.slack) {
    const idPart = output.slack.fileId ? ` (${output.slack.fileId})` : ''
    const linkPart = output.slack.link ? ` — ${output.slack.link}` : ''
    const previewPart = output.slack.preview ? ' [Slack raster preview]' : ''
    lines.push(`Slack file: ${output.slack.name}${idPart}${linkPart}${previewPart}`)
  }
  if (output.sourceDocument) lines.push(`Source note: ${output.sourceDocument}`)
  if (output.source === 'notebook') {
    lines.push(`Notebook record: ${output.notebookPath} (recorded for this chat's rel)`)
  } else {
    lines.push(
      `Saved copy: ${output.attachmentPath}`,
      `Attachment: ${output.attachment} (copied into the day's notebook attachments and recorded on this chat)`,
    )
  }
  for (const read of output.attachmentReads ?? [])
    lines.push(`${read.name} — read_file ${JSON.stringify(read.read_file)}`)
  if (output.kind === 'text') {
    if (path.extname(output.path).toLowerCase() === '.xlsx')
      lines.push('XLSX preview. Displayed numbers may be rounded and formula results may be stale.')
    const size = `${(output.chars ?? 0).toLocaleString('en-US')} characters`
    lines.push(
      output.totalChars !== undefined
        ? `Type: text, cut to the first ${size} of ${output.totalChars.toLocaleString('en-US')}`
        : `Type: text, ${size}`,
    )
  } else if (output.pdf?.originalPage) {
    lines.push(`PDF page ${output.pdf.originalPage} of ${output.pdf.totalPages}. Only this page is shown below.`)
  } else {
    lines.push(`Type: ${output.kind === 'pdf' ? 'PDF' : 'image'}, ${formatBytes(output.bytes)} — attached below`)
  }
  return lines.join('\n')
}

/** Native files for the isolated browser, images and explicitly rendered PDF pages. */
export function toModelContent(output: ReadFileSuccess, document: LoadedDocument): ToolResultOutput {
  const header = describe(output)
  if (document.kind === 'text') {
    return { type: 'content', value: [{ type: 'text', text: `${header}\n\n${document.text}` }] }
  }
  const page = output.pdf?.originalPage
  const filename = output.attachment ?? path.basename(output.path)
  return {
    type: 'content',
    value: [
      { type: 'text', text: header },
      {
        type: 'file',
        mediaType: document.mediaType,
        filename: page ? `${path.parse(filename).name}-page-${page}.jpg` : filename,
        data: { type: 'data', data: Buffer.from(document.data).toString('base64') },
        providerOptions: {
          sky: {
            sourcePath: output.path,
            attachmentPath: output.attachmentPath ?? output.path,
            ...(page && { pdfPage: page }),
          },
        },
      },
    ],
  }
}

/** A browser upload joins the user's message, with the same reading and text budget as read_file. */
export function toUserContent(output: ReadFileSuccess, document: LoadedDocument): Exclude<UserContent, string> {
  if (document.kind === 'pdf') {
    const input = { path: output.attachmentPath ?? output.path }
    return [
      {
        type: 'text',
        text: `PDF saved (${formatBytes(output.bytes)}). Contents not yet read. Use read_file ${JSON.stringify(input)} before discussing this file. It returns the text by page, whole when it fits one read. Follow nextCursor for the rest of a longer PDF.`,
      },
    ]
  }
  const header = describe(output)
  if (document.kind === 'text') return [{ type: 'text', text: `${header}\n\n${document.text}` }]
  const data = Buffer.from(document.data).toString('base64')
  const providerOptions = { sky: { sourcePath: output.path, attachmentPath: output.attachmentPath ?? output.path } }
  // Images ride as file parts too; the SDK's `image` part is deprecated.
  return [
    { type: 'text', text: header },
    {
      type: 'file',
      data,
      mediaType: document.mediaType,
      filename: output.attachment ?? path.basename(output.path),
      providerOptions,
    },
  ]
}

async function notebookRecord(file: string, options: FileToolsOptions) {
  if (!options.notebook || options.allowedRoot) return undefined
  try {
    const [root, source, attachments] = await Promise.all([
      realpath(options.notebook.dir),
      realpath(file),
      realpath(options.attachmentsRoot).catch(() => undefined),
    ])
    const relative = pathInside(root, source)
    if (!relative || path.extname(source).toLowerCase() !== '.md' || (attachments && pathInside(attachments, source)))
      return undefined
    return { path: source, relative, onRead: options.notebook.onRead }
  } catch {
    return undefined
  }
}

async function readSlackFile(
  target: SlackFileTarget,
  options: FileToolsOptions,
  images?: ImageOptions,
): Promise<{ output: ReadFileOutput; document?: LoadedDocument }> {
  const fail = (error: string) => ({ output: { success: false, error } as ReadFileOutput })
  let fetched
  try {
    fetched = await fetchSlackFile(target, {
      maxBytes: MAX_FILE_BYTES,
      signal: images?.signal,
      imagesOnly: images?.only,
    })
  } catch (error) {
    images?.signal?.throwIfAborted()
    return fail(
      `Could not read Slack file "${target.label}". ${error instanceof Error ? error.message : 'Check your Slack connection.'}`,
    )
  }
  images?.onSlackFile?.(fetched.name)
  const saved = await writeBytesToDayAttachments({
    data: fetched.data,
    attachmentsRoot: options.attachmentsRoot,
    day: options.today,
    fileName: attachmentFileName(options.today, safeAttachmentName(fetched.name)),
  })
  options.onAttachments([saved.attachment])
  images?.signal?.throwIfAborted()
  const result =
    fetched.kind === 'image'
      ? {
          success: true as const,
          document: { kind: 'image' as const, data: fetched.data, mediaType: fetched.mediaType },
        }
      : await loadDocument(saved.path)
  images?.signal?.throwIfAborted()
  if (!result.success)
    return fail(`Saved "${fetched.name}" to ${saved.path} but could not read its contents. ${result.error}`)
  const { document, totalChars } = fitText(result.document)
  const output: ReadFileSuccess = {
    success: true,
    path: saved.path,
    source: 'attachment',
    attachment: saved.attachment.file,
    attachmentPath: saved.path,
    kind: document.kind,
    bytes: fetched.data.byteLength,
    slack: {
      ...(fetched.fileId ? { fileId: fetched.fileId } : {}),
      name: fetched.name,
      ...(fetched.title ? { title: fetched.title } : {}),
      ...(fetched.link ? { link: fetched.link } : {}),
      workspace: fetched.workspace,
      ...(fetched.preview ? { preview: true } : {}),
    },
  }
  return finishRead(output, document, totalChars, images)
}

/** Load and record the source; only imported files need a copy in attachments. */
export async function readFile(
  input: ReadChatFileInput,
  options: FileToolsOptions,
  images?: ImageOptions,
): Promise<{ output: ReadFileOutput; document?: LoadedDocument }> {
  images?.signal?.throwIfAborted()
  const fail = (error: string) => ({ output: { success: false, error } as ReadFileOutput })
  const slackFile = input.slackFile?.trim()
  const workspace = input.workspace?.trim()
  const rawPath = input.path?.trim()
  if (!slackFile && !rawPath) {
    return fail(
      options.allowedRoot
        ? 'Provide the path of a downloaded file.'
        : 'Provide a path or a Slack file ID or link in slackFile.',
    )
  }

  const slackInput = Boolean(slackFile) || (input.document === undefined && Boolean(rawPath && isSlackFileUrl(rawPath)))
  if (slackInput) {
    if (options.allowedRoot) {
      return fail('This browser task can read only its downloaded files.')
    }
    if (input.document !== undefined || (slackFile && rawPath))
      return fail(
        'Pass the Slack file reference by itself, with its optional workspace. Omit the local path and source document.',
      )
    const target = parseSlackFileTarget({ slackFile, path: rawPath, workspace })
    if (!target) {
      return fail('Pass a Slack file ID (F…), a Slack file link, or a files.slack.com URL in slackFile.')
    }
    return readSlackFile(target, options, images)
  }

  const found = await resolveReadFile({ path: rawPath!, document: input.document }, options)
  if ('error' in found) return { output: found }
  const { file: resolved, info } = found
  if (info.isDirectory()) return fail(`${resolved} is a directory — name a file`)
  if (images?.only && !IMAGE_EXTENSIONS.has(path.extname(resolved).toLowerCase()))
    return fail(`"${resolved}" is not a supported image. Use a PNG, JPEG, GIF or WebP, or read_file for a document.`)

  const notebook = await notebookRecord(resolved, options)
  const source = notebook?.path ?? resolved
  const ext = path.extname(source).toLowerCase()
  if ((PDF_EXTENSIONS.has(ext) || IMAGE_EXTENSIONS.has(ext)) && info.size > MAX_FILE_BYTES) {
    return fail(
      `${path.basename(resolved)} is ${formatBytes(info.size)}. The PDF and image limit is ${formatBytes(MAX_FILE_BYTES)}. Supply a smaller copy or the relevant pages.`,
    )
  }

  const result = await loadDocument(source)
  if (!result.success) return fail(result.error)
  const { document, totalChars } = fitText(result.document)

  let location: ReadFileLocation
  let attachmentReads: AttachmentRead[] = []
  if (notebook) {
    if (document.kind === 'text')
      attachmentReads = documentAttachmentReads(notebook.relative, Document.fromMarkdown(document.text))
    notebook.onRead([notebook.relative], attachmentReads)
    location = { source: 'notebook', notebookPath: notebook.relative }
  } else {
    const copied = await retainAttachment(resolved, options)
    if (!copied) return fail(`No such file: ${resolved}`)
    location = { source: 'attachment', attachment: copied.attachment.file, attachmentPath: copied.path }
  }

  const output: ReadFileSuccess = {
    success: true,
    path: source,
    ...location,
    kind: document.kind,
    bytes: info.size,
    ...(found.sourceDocument ? { sourceDocument: found.sourceDocument } : {}),
    ...(attachmentReads.length ? { attachmentReads } : {}),
  }
  return finishRead(output, document, totalChars, options.allowedRoot ? undefined : images)
}

async function finishRead(
  output: ReadFileSuccess,
  document: LoadedDocument,
  totalChars: number | undefined,
  images?: ImageOptions,
): Promise<{ output: ReadFileOutput; document?: LoadedDocument }> {
  if (document.kind === 'text') {
    output.chars = document.text.length
    if (totalChars !== undefined) output.totalChars = totalChars
  } else {
    output.mediaType = document.mediaType
  }
  if (document.kind === 'image' && images?.reader) {
    try {
      output.reading = await images.reader.read(document, images.signal, images.question)
    } catch (error) {
      images.signal?.throwIfAborted()
      return {
        output: {
          success: false,
          error: imageReadError(output.slack?.name ?? output.path, output.attachmentPath ?? output.path, error),
        },
      }
    }
  }
  return { output, document }
}

/** The document behind a successful read: what execute loaded, else the copy re-read. */
async function documentFor(toolCallId: string, output: ReadFileSuccess): Promise<LoadedDocument | undefined> {
  const kept = loaded.get(toolCallId)
  if (kept) return kept
  const reread = await loadDocument(output.attachmentPath ?? output.path)
  return reread.success ? fitText(reread.document).document : undefined
}

export function createFileTools(options: FileToolsOptions, reader?: ImageReader): Record<string, unknown> {
  const notebookReads = options.notebook && !options.allowedRoot
  const pdf = options.allowedRoot ? undefined : (options.pdfReader ?? new PdfReader())
  // Keep page bytes out of tool records. Repetition annotations copy the outer result.
  const originals = new WeakMap<PdfReading, Uint8Array>()
  return {
    [READ_FILE_TOOL]: tool({
      description: [
        'Read a local file by path: PDF, image (png, jpg, gif, webp), Word/Pages, PowerPoint/Keynote, Excel/Numbers, CSV, markdown, or plain text.',
        ...(!options.allowedRoot
          ? [
              'For a Slack document use the read_file input from slack_read_* (slackFile and workspace) or its Slack file link. Supply either path or slackFile. Downloads the original up to 20 MB and returns its saved path for follow-up tools.',
              'For XLSX formulas, stored results and references use inspect_workbook on the saved copy.',
            ]
          : []),
        ...(pdf
          ? [
              'PDFs return their text by page: the whole PDF when it fits one read, otherwise the first part. Follow nextCursor with the same options for the rest.',
            ]
          : ['PDFs are attached.']),
        reader
          ? 'Images return a transcription and description. For related screenshots, pass their inputs together to read_image.'
          : 'Images are attached.',
        notebookReads
          ? "Existing notebook Markdown records are read from their original paths and linked in this chat's rel; other files are copied into today's notebook attachments and recorded on this chat."
          : "Files are copied into today's notebook attachments and recorded on this chat.",
        ...(notebookReads
          ? [
              'Use the read_file input on a notebook attachment to open it directly. A filename alone matches attachments in this chat. If several match, choose by source and date.',
            ]
          : []),
        'Record task-relevant findings before reading the next document. Earlier binary contents become file references; reopen the saved copy when details are needed. Inspect large files one at a time. Call it whenever the user points at a file on disk to read, summarize, review, or discuss.',
      ].join(' '),
      inputSchema: jsonSchema<ReadChatFileInput>({
        type: 'object',
        properties: {
          ...(pdf
            ? {
                question: {
                  type: 'string' as const,
                  maxLength: 2000,
                  description:
                    'A self-contained question for the PDF reader, for a PDF longer than one read. Include page to have it look at that page’s pictures, layout, charts or scans.',
                },
                page: {
                  type: 'integer' as const,
                  minimum: 1,
                  description: 'Read just this PDF page, counting from 1.',
                },
                originals: {
                  type: 'boolean' as const,
                  description:
                    'Show one rendered PDF page directly in chat. Requires page. Omit question, search, model and cursor.',
                },
                model: {
                  type: 'string' as const,
                  maxLength: 200,
                  description:
                    'Only when requested, override the PDF reader for this question or scan with a Sky role (e.g. frontier) or saved preset name.',
                },
                search: {
                  type: 'string' as const,
                  maxLength: 200,
                  description: 'Find a phrase in PDF text, ignoring case and whitespace. Omit question.',
                },
                cursor: {
                  type: 'string' as const,
                  description: 'PDF nextCursor from the previous result. Keep all other options.',
                },
              }
            : {}),
          ...(!options.allowedRoot
            ? {
                slackFile: {
                  type: 'string' as const,
                  description: 'Slack file ID (F…) or Slack file link from slack_read_*. Omit path and document.',
                },
                workspace: {
                  type: 'string' as const,
                  description: 'Saved Slack workspace URL or name returned with slackFile.',
                },
              }
            : {}),
          ...(notebookReads
            ? {
                document: {
                  type: 'string' as const,
                  description:
                    'Source document path from the attachment’s read_file input. Pass path exactly as recorded on that document.',
                },
              }
            : {}),
          path: {
            type: 'string',
            description:
              "Absolute path, ~/path, a path relative to the user's shell directory, or a filename from a note's attachments: list",
          },
        },
        ...(options.allowedRoot ? { required: ['path'] } : {}),
      }),
      execute: async (input: ReadChatFileInput, execution): Promise<ReadFileOutput> => {
        if (input.originals != null && typeof input.originals !== 'boolean')
          return { success: false, error: 'Use true or false for originals.' }
        const pdfOnly = input.originals || input.model != null
        if (pdfOnly && !pdf) return { success: false, error: 'PDF overrides are unavailable in this browser task.' }
        const { output, document } = await readFile(input, options, {
          reader: pdfOnly ? undefined : reader,
          signal: execution.abortSignal,
          onSlackFile: (name) => options.onSlackFile?.('read_file', execution.toolCallId, name),
        })
        if (pdfOnly && output.success && document?.kind !== 'pdf')
          return {
            success: false,
            error: `"${output.path}" is not a PDF. Omit model and originals. Use read_image for image originals.`,
          }
        if (pdf && document?.kind === 'pdf' && output.success) {
          try {
            if (input.originals) {
              const { page, totalPages, image } = await readOriginalPdfPage(document.data, input, execution.abortSignal)
              output.pdf = { totalPages, from: page, through: page, originalPage: page, warnings: [] }
              originals.set(output.pdf, image)
              return output
            }
            output.pdf = await pdf.read(document.data, input, execution.abortSignal)
            return output
          } catch (error) {
            execution.abortSignal?.throwIfAborted()
            const reason = error instanceof Error ? error.message : 'Try a smaller excerpt.'
            return {
              ...output,
              success: false,
              error: `Could not read PDF "${output.attachmentPath ?? output.path}". ${reason}`,
            }
          }
        }
        if (document && output.success && !output.reading) remember(execution.toolCallId, document)
        return output
      },
      toModelOutput: async ({ toolCallId, output }) => {
        if (output.success && output.pdf?.originalPage) {
          const data = originals.get(output.pdf)
          if (!data)
            return {
              type: 'error-text',
              value: `Reopen PDF page ${output.pdf.originalPage} of "${output.attachmentPath ?? output.path}" with originals=true.`,
            }
          return toModelContent(output, { kind: 'image', data, mediaType: 'image/jpeg' })
        }
        if (!output.success || output.reading || (pdf && output.kind === 'pdf')) return { type: 'json', value: output }
        const document = await documentFor(toolCallId, output)
        if (!document) {
          return {
            type: 'json',
            value: { ...output, error: `The file at ${output.attachmentPath ?? output.path} could not be read back` },
          }
        }
        return toModelContent(output, document)
      },
    }),
  }
}
