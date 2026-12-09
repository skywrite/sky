import { realpath, stat } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { attachmentCandidates, chatFileLinkPath } from '#lib/notebook/attachmentPaths.ts'
import { dayAttachmentCandidates } from '#lib/notebook/attachments.ts'
import type { AttachmentRead, ReadFileInput } from '#shared/models/Chat/attachmentReads.ts'
import { isRelativeAttachmentPath } from '#shared/models/Markdown/Document/attachment.ts'
import type { FileToolsOptions } from './fileTools.ts'

export function resolveFilePath(given: string, cwd: string): string {
  const trimmed = given.trim()
  if (trimmed === '~') return os.homedir()
  if (trimmed.startsWith('~/')) return path.join(os.homedir(), trimmed.slice(2))
  return path.isAbsolute(trimmed) ? path.normalize(trimmed) : path.resolve(cwd, trimmed)
}

/** The relative path of a file beneath a root, excluding the root itself. */
export function pathInside(root: string, file: string): string | undefined {
  const relative = path.relative(root, file)
  return relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
    ? relative
    : undefined
}

async function firstExisting(files: string[], options: { filesOnly?: boolean; checkedPaths?: string[] } = {}) {
  for (const file of files) {
    options.checkedPaths?.push(file)
    try {
      const info = await stat(file)
      if (!options.filesOnly || info.isFile()) return { file, info }
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
  }
}

export type FileLookupFailure = {
  success: false
  error: string
  matches?: AttachmentRead[]
  checkedPaths?: string[]
}

type FileLookup =
  | (NonNullable<Awaited<ReturnType<typeof firstExisting>>> & { sourceDocument?: string })
  | FileLookupFailure

async function openReference(input: ReadFileInput, options: FileToolsOptions, source?: string): Promise<FileLookup> {
  const checkedPaths: string[] = []
  const owner = input.document ?? source ?? 'this chat'
  try {
    let candidates: string[]
    if (input.document !== undefined) {
      if (!options.notebook || !isRelativeAttachmentPath(input.document) || !isRelativeAttachmentPath(input.path)) {
        return { success: false, error: 'Pass the notebook-relative source document and its recorded attachment path.' }
      }
      const beside = path.join(path.dirname(input.document), input.path)
      candidates = [
        path.join(options.notebook.dir, beside),
        ...attachmentCandidates(beside, path.dirname(options.attachmentsRoot), input.document, options.attachmentsRoot),
      ]
    } else {
      candidates = [chatFileLinkPath(options.attachmentsRoot, input.path)]
    }
    const found = await firstExisting(candidates, { filesOnly: true, checkedPaths })
    if (found) return { ...found, sourceDocument: input.document }
    return {
      success: false,
      error: `Attachment "${input.path}" from "${owner}" is missing. Check the attachment in its source message.`,
      checkedPaths,
    }
  } catch (error) {
    return {
      success: false,
      error: `Could not open "${input.path}" from "${owner}". ${(error as Error).message}`,
      checkedPaths,
    }
  }
}

async function contextualFile(
  given: string,
  reads: AttachmentRead[],
  options: FileToolsOptions,
): Promise<FileLookup | undefined> {
  const names = (read: AttachmentRead) => [read.name, read.read_file.path, path.basename(read.read_file.path)]
  const exact = reads.filter((read) => names(read).includes(given))
  const fold = (name: string) => name.normalize('NFC').toLowerCase()
  const folded = fold(given)
  const matching = exact.length ? exact : reads.filter((read) => names(read).some((name) => fold(name) === folded))
  const matches = new Map(matching.map((read) => [JSON.stringify(read.read_file), read]))
  if (!matches.size) return undefined
  // Two source notes can point at the same original. Distinguish actual files before asking for a version.
  const versions = new Map<string, { read: AttachmentRead; result: FileLookup }>()
  for (const [key, read] of matches) {
    const result = await openReference(read.read_file, options, read.source)
    const version = 'file' in result ? result.file : key
    if (!versions.has(version)) versions.set(version, { read, result })
  }
  if (versions.size === 1) return versions.values().next().value!.result
  return {
    success: false,
    error: `Several attachments match "${given}". Choose the intended date and source, then pass its read_file input.`,
    matches: [...versions.values()].map(({ read }) => read),
  }
}

export async function resolveReadFile(input: ReadFileInput, options: FileToolsOptions): Promise<FileLookup> {
  const given = input.path.trim()
  const requested = resolveFilePath(given, options.cwd)
  if (options.allowedRoot) {
    try {
      const [root, file] = await Promise.all([realpath(options.allowedRoot), realpath(requested)])
      if (input.document === undefined && pathInside(root, file)) return { file, info: await stat(file) }
    } catch {
      /* Outside the download folder or unavailable. */
    }
    return { success: false, error: 'This browser task can read only its downloaded files.' }
  }

  if (input.document !== undefined || (options.notebook && given.startsWith('/chat/files/'))) {
    return openReference(input, options)
  }
  const relative = given !== '~' && !given.startsWith('~/') && isRelativeAttachmentPath(given)
  if (relative && options.notebook?.attachmentReads) {
    const match = await contextualFile(given, await options.notebook.attachmentReads(), options)
    if (match) return match
  }
  const candidates = dayAttachmentCandidates(requested, options.attachmentsRoot, relative ? given : undefined)
  const checkedPaths = [requested, ...candidates]
  try {
    const found = await firstExisting(checkedPaths)
    if (found) return found
    if (candidates.length || (relative && options.notebook?.attachmentReads)) {
      return {
        success: false,
        error: `Could not find "${given}". For a notebook attachment, pass its source document and recorded path to read_file.`,
        checkedPaths,
      }
    }
    return { success: false, error: `No such file: ${requested}` }
  } catch (error) {
    return { success: false, error: `Could not read "${given}". ${(error as Error).message}` }
  }
}
