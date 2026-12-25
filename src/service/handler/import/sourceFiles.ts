/**
 * Locating, verifying, trashing, and restoring source files for web imports.
 *
 * A browser drop uploads bytes into Sky's staging folder and never reveals the
 * source path. The local service can identify the original on this Mac (same
 * name, size, modified time, and SHA-256), verify that the import landed on
 * disk (a byte-for-byte copy in attachments when the door retains the file, or
 * the saved document for non-copied audio imports), and move the original to
 * the OS Trash.
 */

import { type Dirent, existsSync, realpathSync } from 'node:fs'
import { lstat, readdir, readFile, stat, unlink } from 'node:fs/promises'
import * as path from 'node:path'
import { linkOrRename } from '#lib/nbfs/linkOrRename.ts'
import { sha256File } from '#lib/notebook/attachments.ts'
import { type FileFacts, type Located, locateFile, matchesFacts, whereWord } from '#lib/sys/locateFile.ts'
import { DIR_SKY_LOCAL } from '#shared/config/roots.ts'
import { Document } from '#shared/models/Markdown/mod.ts'
import {
  defaultSearchDirs,
  defaultTrashDir,
  type KeepOptions,
  moveFile,
  sourceFileName,
  trashFile,
} from '../attachments/keep.ts'
import { attachmentCandidates, attachmentDestination } from '../attachments/mod.ts'

export interface LocatedSourceFile {
  /** Absolute path on this Mac */
  path: string
  /** Human-readable folder name: "Downloads", "Desktop", "Documents" */
  where: string
}

export interface LocateSourceResult {
  /** Unambiguous original outside excluded folders, verified by facts and SHA-256 */
  source?: LocatedSourceFile
  /** Identical copies in competing folders when no single likely folder won */
  ambiguousSources?: LocatedSourceFile[]
}

export interface TrashedSourceFile {
  /** Display filename */
  name: string
  /** Folder it was moved from */
  where: string
  /** Original absolute path */
  from: string
  /** Absolute path inside the OS Trash */
  to: string
}

export interface FailedSourceTrash {
  name: string
  where: string
  reason: string
}

export interface SourceTrashState {
  trashed: TrashedSourceFile[]
  failed: FailedSourceTrash[]
  restored?: boolean
}

export interface ImportSourceFilesHost {
  locate: (input: { name: string; size: number; lastModified: number; sha256: string }) => Promise<LocateSourceResult>
  verifyCopiedAttachments: (filedDocs: string[], expectedHashes: string[]) => Promise<Set<string>>
  verifyFiledDocuments: (filedDocs: string[]) => Promise<boolean>
  trash: (input: {
    sourcePath: string
    name: string
    size: number
    lastModified: number | null
    sha256: string
  }) => Promise<{ ok: true; to: string } | { ok: false; reason: string }>
  restore: (from: string, to: string) => Promise<'ok' | 'moved-on'>
}

export interface CreateImportSourceFilesOptions {
  markdownBaseDir: string
  /** Tracked notebook root folders (e.g. `time/`, `people/`, `library/`), always excluded from source trashing. */
  markdownDirs?: string[]
  userDataDir: string
  keep?: KeepOptions
  trashDir?: string
}

function canonicalPath(target: string): string {
  const resolved = path.resolve(target)
  try {
    return realpathSync(resolved)
  } catch {
    try {
      return path.join(realpathSync(path.dirname(resolved)), path.basename(resolved))
    } catch {
      return resolved
    }
  }
}

/** Whether `candidate` sits inside `dir` (or equals `dir`), resolving symlinks like `/tmp` → `/private/tmp`. */
function isInsideDir(candidate: string, dir: string): boolean {
  const rel = path.relative(canonicalPath(dir), canonicalPath(candidate))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

async function filterVerifiedCandidates(
  candidates: Located[],
  sha256: string,
  isExcluded: (candidatePath: string) => boolean,
): Promise<LocatedSourceFile[]> {
  const verified: LocatedSourceFile[] = []
  for (const candidate of candidates) {
    if (isExcluded(candidate.path)) continue
    const hash = await sha256File(candidate.path).catch(() => null)
    if (hash === sha256) verified.push({ path: candidate.path, where: candidate.where })
  }
  return verified
}

/**
 * Resolve every attachment file referenced by the filed document(s) and return
 * the subset of `expectedHashes` confirmed present on disk with identical bytes.
 */
export async function verifyFiledAttachments(
  markdownBaseDir: string,
  userDataDir: string,
  filedDocs: string[],
  expectedHashes: string[],
): Promise<Set<string>> {
  const wanted = new Set(expectedHashes.filter(Boolean))
  const verified = new Set<string>()
  if (wanted.size === 0 || filedDocs.length === 0) return verified

  const checkedPaths = new Set<string>()
  for (const relDoc of filedDocs) {
    if (verified.size === wanted.size) break
    const docPath = path.resolve(markdownBaseDir, relDoc)
    if (!isInsideDir(docPath, markdownBaseDir)) continue
    let text: string
    try {
      text = await readFile(docPath, 'utf8')
    } catch {
      continue
    }
    const doc = Document.fromMarkdown(text)
    if (doc.attachments.length === 0) continue
    const destination = attachmentDestination(relDoc, userDataDir)
    for (const attachment of doc.attachments) {
      if (verified.size === wanted.size) break
      const directCandidate =
        destination.prefix && attachment.file.startsWith(`${destination.prefix}/`)
          ? path.join(destination.dir, attachment.file.slice(destination.prefix.length + 1))
          : path.join(destination.dir, attachment.file)
      const candidates = [
        directCandidate,
        ...attachmentCandidates(path.posix.join(path.posix.dirname(relDoc), attachment.file), userDataDir, relDoc),
      ]
      for (const candidate of candidates) {
        const resolved = path.resolve(candidate)
        if (checkedPaths.has(resolved) || !isInsideDir(resolved, userDataDir)) continue
        checkedPaths.add(resolved)
        const info = await stat(resolved).catch(() => null)
        if (!info?.isFile()) continue
        const hash = await sha256File(resolved).catch(() => null)
        if (hash && wanted.has(hash)) {
          verified.add(hash)
          break
        }
      }
    }
  }
  return verified
}

/**
 * Confirm every filed document exists as a non-empty regular file inside the
 * notebook before trashing a source file that is not copied into attachments
 * (such as a voice memo or iMessage Audio clip).
 */
export async function verifyFiledDocuments(markdownBaseDir: string, filedDocs: string[]): Promise<boolean> {
  if (filedDocs.length === 0) return false
  for (const relDoc of filedDocs) {
    if (!relDoc) return false
    const docPath = path.resolve(markdownBaseDir, relDoc)
    if (!isInsideDir(docPath, markdownBaseDir)) return false
    const info = await stat(docPath).catch(() => null)
    if (!info?.isFile() || info.size <= 0) return false
  }
  return true
}

async function scanSearchDirsByFacts(searchDirs: string[], size: number, lastModified: number): Promise<Located[]> {
  const homeDir = process.env.HOME ?? ''
  const found: Located[] = []
  const seen = new Set<string>()
  for (const dir of searchDirs) {
    let entries: Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const resolved = path.resolve(dir, entry.name)
      if (seen.has(resolved)) continue
      seen.add(resolved)
      if (await matchesFacts(resolved, { name: entry.name, size, lastModified })) {
        found.push({ path: resolved, where: whereWord(resolved, homeDir) })
      }
    }
  }
  return found
}

export function createImportSourceFilesHost(options: CreateImportSourceFilesOptions): ImportSourceFilesHost {
  const searchDirs = options.keep?.searchDirs ?? defaultSearchDirs()
  const spotlight = options.keep?.spotlight ?? process.platform === 'darwin'
  const trashDir = options.trashDir ?? defaultTrashDir(options.userDataDir)
  // Never mistake Sky's notebook, local runtime data, staging folder, saved attachments, or Trash for a user source file.
  const alwaysExcludedDirs = [
    path.resolve(DIR_SKY_LOCAL),
    path.resolve(options.userDataDir),
    path.resolve(options.userDataDir, 'attachments'),
    path.resolve(trashDir),
    ...(options.markdownDirs ?? []).map((dir) => path.resolve(dir)),
  ]
  const baseDir = path.resolve(options.markdownBaseDir)
  const canonicalBase = canonicalPath(baseDir)
  // Keep explicitly configured source folders (e.g. test Downloads/Desktop fixtures nested under a temp root)
  // working while still excluding the rest of markdownBaseDir and every Sky storage/notebook directory.
  const allowedSearchDirsInsideBase = searchDirs
    .map((dir) => path.resolve(dir))
    .filter(
      (dir) =>
        canonicalPath(dir) !== canonicalBase &&
        isInsideDir(dir, baseDir) &&
        !alwaysExcludedDirs.some((excluded) => isInsideDir(dir, excluded)),
    )
  const isExcluded = (candidatePath: string): boolean => {
    if (alwaysExcludedDirs.some((dir) => isInsideDir(candidatePath, dir))) return true
    if (isInsideDir(candidatePath, baseDir)) {
      return !allowedSearchDirsInsideBase.some((dir) => isInsideDir(candidatePath, dir))
    }
    return false
  }

  return {
    async locate({ name, size, lastModified, sha256 }) {
      if (!Number.isInteger(size) || size <= 0 || !Number.isFinite(lastModified) || lastModified <= 0) {
        return {}
      }
      const roundedModified = Math.floor(lastModified)
      const sourceName = sourceFileName(name)
      // Check Desktop/Downloads by exact name first without scanning directories or spawning Spotlight.
      if (sourceName) {
        const facts: FileFacts = { name: sourceName, size, lastModified: roundedModified }
        const quickHits = await locateFile(facts, { searchDirs, spotlight: false })
        const quickVerified = await filterVerifiedCandidates(quickHits, sha256, isExcluded)
        if (quickVerified.length === 1) return { source: quickVerified[0] }
        if (quickVerified.length > 1) return { ambiguousSources: quickVerified }
      }

      // Fallback inside Desktop/Downloads by size + mtime + SHA-256: survives any browser or macOS filename mangling.
      const scanHits = await scanSearchDirsByFacts(searchDirs, size, roundedModified)
      const scanVerified = await filterVerifiedCandidates(scanHits, sha256, isExcluded)
      if (scanVerified.length === 1) return { source: scanVerified[0] }
      if (scanVerified.length > 1) return { ambiguousSources: scanVerified }

      if (!spotlight || !sourceName) return {}

      const allHits = await locateFile(
        { name: sourceName, size, lastModified: roundedModified },
        { searchDirs: [], spotlight: true },
      )
      const verified = await filterVerifiedCandidates(allHits, sha256, isExcluded)
      if (verified.length === 1) return { source: verified[0] }
      if (verified.length > 1) return { ambiguousSources: verified }
      return {}
    },

    verifyCopiedAttachments(filedDocs, expectedHashes) {
      return verifyFiledAttachments(options.markdownBaseDir, options.userDataDir, filedDocs, expectedHashes)
    },

    verifyFiledDocuments(filedDocs) {
      return verifyFiledDocuments(options.markdownBaseDir, filedDocs)
    },

    async trash({ sourcePath, size, lastModified, sha256 }) {
      const resolved = path.resolve(sourcePath)
      if (isExcluded(resolved)) {
        return { ok: false, reason: 'it is already inside Sky’s storage or Trash' }
      }
      if (!existsSync(resolved)) {
        return { ok: false, reason: 'it is no longer in its original folder' }
      }
      const linkInfo = await lstat(resolved).catch(() => null)
      if (!linkInfo || !linkInfo.isFile()) {
        return { ok: false, reason: 'the file changed since it was dropped' }
      }
      if (lastModified !== null) {
        if (
          !(await matchesFacts(resolved, {
            name: path.basename(resolved),
            size,
            lastModified: Math.floor(lastModified),
          }))
        ) {
          return { ok: false, reason: 'the file changed since it was dropped' }
        }
      }
      const currentHash = await sha256File(resolved).catch(() => null)
      if (currentHash !== sha256) {
        return { ok: false, reason: 'the file changed since it was dropped' }
      }
      try {
        const to = await trashFile(resolved, trashDir)
        return { ok: true, to }
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : String(err) }
      }
    },

    async restore(from, to) {
      if (!isInsideDir(to, trashDir)) return 'moved-on'
      const trashedInfo = await lstat(to).catch(() => null)
      if (!trashedInfo?.isFile()) return 'moved-on'
      // Use lstat (not existsSync) so a broken symlink at `from` is never silently overwritten.
      const existingAtOrigin = await lstat(from).catch(() => null)
      if (existingAtOrigin !== null) return 'moved-on'
      try {
        const outcome = await linkOrRename(to, from)
        if (outcome === 'linked') await unlink(to)
        return 'ok'
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code
        if (code === 'EEXIST') return 'moved-on'
        if (code === 'EXDEV') {
          await moveFile(to, from)
          return 'ok'
        }
        throw err
      }
    },
  }
}
