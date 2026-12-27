/**
 * Document-scoped media routes:
 * - Thumbnails & video poster frames (`GET /docs/_api/media/thumb/*`)
 * - Dimensions, duration, and OS reveal capability (`GET /docs/_api/media/meta/*`)
 * - Local OS file manager reveal (`POST /docs/_api/media/reveal/*` — Show in Finder/Explorer/Files)
 * - Crop and rotate in place (`POST /docs/_api/media/edit/*`)
 * - A photo's earlier versions: list, show, put back, reveal (`/docs/_api/media/history*`)
 * - Scene description & caption suggestion (`POST /docs/_api/media/describe/*`)
 * - Local ONNX face recognition (`GET/POST /docs/_api/media/faces/*`)
 */

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readFile, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Hono } from 'hono'
import { linkOrRename } from '#lib/nbfs/linkOrRename.ts'
import { sha256File } from '#lib/notebook/attachments.ts'
import { withLock } from '#lib/outbox/files.ts'
import { type DescribeModelCaller, describePhoto } from '#lib/photos/describe.ts'
import { PhotoEditRefused, photoEditSupport } from '#lib/photos/edit.ts'
import { readMediaCaptureMetadata, readMediaTakenPrefix } from '#lib/photos/exif.ts'
import { downloadFaceModelPack, FACE_MODEL_PACKS, getFaceModelStatus } from '#lib/photos/faces/models.ts'
import { createOnnxFaceEngine, type FaceDetectionEngine, releaseOnnxSessions } from '#lib/photos/faces/onnxEngine.ts'
import type { NormalizedFaceBox } from '#lib/photos/faces/scrfd.ts'
import { type FaceMatchDecision, LocalFaceStore } from '#lib/photos/faces/store.ts'
import {
  listPhotoVersions,
  movePhotoHistory,
  photoHistoryDir,
  type PhotoHomes,
  PhotoVersionMissing,
  photoVersionPath,
  restorePhotoVersion,
} from '#lib/photos/history.ts'
import { type PhotoPlacesAdapter, resolvePhotoCityLocation, type ReverseGeocodeFn } from '#lib/photos/location.ts'
import {
  applyPhotoDatePrefix,
  type AttachmentOrigin,
  buildPersonAwarePhotoFilename,
  isDeviceDefaultFilename,
  isMessageDocumentPath,
  isPhotoFile,
  isVideoFile,
  isVisualMediaFile,
  needsImageConversion,
  sanitizeAttachmentRename,
} from '#lib/photos/mediaTypes.ts'
import { photoGroupsFromStore, resolvePeopleFilenameGrouping } from '#lib/photos/peopleGrouping.ts'
import { getMediaPreviewJpeg, readVisualMediaMetadata, SHORT_VIDEO_MAX_SECONDS } from '#lib/photos/preview.ts'
import { revealLabelFor, showInFileManager } from '#lib/photos/reveal.ts'
import { rewriteAttachmentReferencesInMarkdown } from '#lib/photos/rewriteMarkdown.ts'
import { loadSkyConfig, photosConfig } from '#shared/config/loader.ts'
import { DIR_SKY_LOCAL } from '#shared/config/roots.ts'
import type { FaceRecognitionModelId, PhotosConfig } from '#shared/config/types.ts'
import { walk } from '#shared/fs/mod.ts'
import type MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { dayDir, parseTimePath } from '#shared/nbfs/mod.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { changesPicture, photoEditOf, rectAfterEdit } from '#universal/photos/edit.ts'
import {
  joinFrontmatter,
  readAttachmentEntries,
  splitFrontmatter,
  updateAttachmentMetadata,
} from '../../../web/client/frontmatter/model.ts'
import { localRequestsOnly } from '../localRequest.ts'
import {
  decodeRoutePath,
  isPathWithinRoot,
  isPathWithinRoots,
  resolveMarkdownPreviewRequest,
} from '../markdown-preview/mod.ts'
import type { MapsHost } from '../places/types.ts'
import { attachmentCandidates, attachmentDestination } from './mod.ts'
import { createFaceMoves, replacePhoto } from './photoEdit.ts'

export interface MediaRoutesOptions {
  markdownBaseDir: string
  markdownDirs: string[]
  userDataDir: string
  /** Optional MarkdownStore kept in sync when an attachment rename rewrites notes on disk. */
  markdownStore?: MarkdownStore | null
  /** Optional PlacesStore for matching/saving city-level photo locations. */
  placesStore?: PhotoPlacesAdapter | null
  /** Optional Google Maps host for browser map config and reverse-geocoding. */
  mapsHost?: MapsHost | null
  /** Test seam overriding reverse-geocoding of EXIF GPS coordinates. */
  reverseGeocode?: ReverseGeocodeFn
  /** Override host-local directory (`DIR_SKY_LOCAL`) in tests. */
  skyLocalDir?: string
  /** Override disposable preview cache directory in tests. */
  cacheDir?: string
  /** Override live photos config reader in tests. */
  readPhotosConfig?: () => PhotosConfig
  /** Override OS file reveal executor in tests. */
  reveal?: (absolutePath: string) => Promise<{ ok: true; label: string } | { ok: false; message: string }>
  /** Override platform for reveal label in tests. */
  platform?: NodeJS.Platform
  /** Override vision model caller in tests. */
  describeCaller?: DescribeModelCaller
  /** Override local ONNX face detection/embedding engine in tests. */
  faceEngine?: (modelId: FaceRecognitionModelId) => FaceDetectionEngine
  /** Override fetch for model pack downloads in tests. */
  downloadFetch?: typeof fetch
}

export interface ResolvedMediaTarget {
  /** Absolute disk path of the attachment after symlink verification. */
  filePath: string
  /** Pre-realpath candidate path so mutating routes can reject symlinks via `lstat`. */
  logicalPath: string
  /** Relative path segment passed to the route. */
  relativeFilePath: string
  /** Owning document notebook-relative path when `?document=` was supplied. */
  documentPath?: string
}

const FORBIDDEN_USER_DATA_DIRS = new Set([
  'money',
  'state',
  'tmp',
  'trash',
  'sessions',
  'secrets',
  'outbox',
  'import',
  'jobs',
  'cache',
  'logs',
])

export function isAllowedMediaRealPath(
  realFile: string,
  realMarkdownDirs: readonly string[],
  realMediaRoot: string,
): boolean {
  if (realMarkdownDirs.some((root) => isPathWithinRoot(realFile, root))) return true
  if (!isPathWithinRoot(realFile, realMediaRoot)) return false
  const rel = path.relative(realMediaRoot, realFile).replaceAll('\\', '/')
  const top = rel.split('/')[0]?.toLowerCase() ?? ''
  return top.length > 0 && !FORBIDDEN_USER_DATA_DIRS.has(top)
}

export async function resolveSafeMediaFile(
  fileParam: string,
  documentParam: string | undefined,
  options: Pick<MediaRoutesOptions, 'markdownBaseDir' | 'markdownDirs' | 'userDataDir'>,
): Promise<{ ok: true; value: ResolvedMediaTarget } | { ok: false; status: 400 | 403 | 404; message: string }> {
  if (!fileParam || path.isAbsolute(fileParam)) {
    return { ok: false, status: 400, message: 'Missing file path' }
  }
  const base = path.resolve(options.markdownBaseDir)
  const media = path.resolve(options.userDataDir)
  const normalized = path.normalize(fileParam)
  const notebookCandidate = path.resolve(base, normalized)

  if (!isPathWithinRoot(notebookCandidate, base) || !isPathWithinRoots(notebookCandidate, options.markdownDirs)) {
    return { ok: false, status: 403, message: 'Requested file is outside the notebook' }
  }

  let validatedDoc: string | undefined
  if (documentParam) {
    const docCheck = resolveMarkdownPreviewRequest(
      documentParam,
      undefined,
      options.markdownBaseDir,
      options.markdownDirs,
    )
    if (!docCheck.ok) return { ok: false, status: docCheck.status as 400 | 403 | 404, message: docCheck.message }
    validatedDoc = docCheck.value.relativePath
  }

  const candidates = [
    notebookCandidate,
    ...attachmentCandidates(normalized, media, validatedDoc).filter((candidate) => isPathWithinRoot(candidate, media)),
  ]

  const resolveReal = async (root: string): Promise<string> => {
    try {
      return await realpath(root)
    } catch {
      return path.resolve(root)
    }
  }
  const [realMarkdownDirs, realMediaRoot] = await Promise.all([
    Promise.all(options.markdownDirs.map(resolveReal)),
    resolveReal(media),
  ])

  for (const candidate of candidates) {
    try {
      const info = await stat(candidate)
      if (!info.isFile()) continue
      const real = await realpath(candidate)
      if (!isAllowedMediaRealPath(real, realMarkdownDirs, realMediaRoot)) {
        return { ok: false, status: 403, message: 'Requested file resolves outside allowed roots' }
      }
      return {
        ok: true,
        value: {
          filePath: real,
          logicalPath: candidate,
          relativeFilePath: normalized,
          documentPath: validatedDoc,
        },
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') continue
      throw err
    }
  }

  return { ok: false, status: 404, message: 'File not found' }
}

export interface AnalyzedFaceRegionResponse {
  regionId: string
  box: NormalizedFaceBox
  score: number
  decision: FaceMatchDecision
  pendingAutoTag: boolean
  ignored?: boolean
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

function isLoopbackUrl(rawUrl: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(rawUrl).hostname)
  } catch {
    return false
  }
}

function attachmentRelPath(relativeFilePath: string, documentPath: string | undefined): string {
  const normFile = relativeFilePath.replaceAll('\\', '/')
  if (!documentPath) return path.posix.basename(normFile)
  const docDir = path.posix.dirname(documentPath.replaceAll('\\', '/'))
  if (docDir && docDir !== '.' && normFile.startsWith(`${docDir}/`)) {
    return normFile.slice(docDir.length + 1)
  }
  return path.posix.basename(normFile)
}

function datePrefixForDocument(documentPath: string | undefined, userDataDir: string): string {
  if (documentPath) {
    const dest = attachmentDestination(documentPath, userDataDir)
    if (dest.day) return dest.day
    const fromPath = /\b(\d{4}-\d{2}-\d{2})\b/.exec(documentPath)
    if (fromPath?.[1]) return fromPath[1]
  }
  return PlainDate.today().ymd
}

async function renameFileSafely(
  oldAbsPath: string,
  desiredBase: string,
  autoSuffix: boolean,
): Promise<{ ok: true; newBase: string; newAbsPath: string } | { ok: false; status: 409; message: string }> {
  const dir = path.dirname(oldAbsPath)
  const oldBase = path.basename(oldAbsPath)
  if (oldBase === desiredBase) {
    return { ok: true, newBase: oldBase, newAbsPath: oldAbsPath }
  }

  // Case-only rename on case-insensitive filesystems (macOS APFS / Windows NTFS) requires a 2-step hop.
  if (oldBase.toLowerCase() === desiredBase.toLowerCase()) {
    const tempPath = path.join(dir, `.sky-rename-${randomUUID()}${path.extname(desiredBase)}`)
    const finalPath = path.join(dir, desiredBase)
    await rename(oldAbsPath, tempPath)
    try {
      await rename(tempPath, finalPath)
    } catch (err) {
      await rename(tempPath, oldAbsPath).catch(() => {})
      throw err
    }
    return { ok: true, newBase: desiredBase, newAbsPath: finalPath }
  }

  const ext = path.extname(desiredBase)
  const stem = desiredBase.slice(0, desiredBase.length - ext.length)
  let candidateBase = desiredBase

  // Use atomic linkOrRename (throws EEXIST instead of overwriting an existing file) so concurrent renames never destroy photos.
  for (let counter = 1; ; counter++) {
    candidateBase = counter === 1 ? desiredBase : `${stem}_${counter}${ext}`
    const candidatePath = path.join(dir, candidateBase)
    try {
      const outcome = await linkOrRename(oldAbsPath, candidatePath)
      if (outcome === 'linked') await unlink(oldAbsPath)
      return { ok: true, newBase: candidateBase, newAbsPath: candidatePath }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
        if (!autoSuffix) {
          return {
            ok: false,
            status: 409,
            message: `A file named “${desiredBase}” already exists in this folder. Choose another name.`,
          }
        }
        continue
      }
      throw err
    }
  }
}

async function atomicWriteMarkdown(absPath: string, content: string): Promise<void> {
  const partial = `${absPath}.${process.pid}.${randomUUID()}.partial`
  try {
    await writeFile(partial, content, 'utf8')
    await rename(partial, absPath)
  } finally {
    await rm(partial, { force: true }).catch(() => {})
  }
}

async function collectCandidateNotesForRename(
  docPath: string | undefined,
  options: Pick<MediaRoutesOptions, 'markdownBaseDir' | 'markdownDirs' | 'userDataDir'>,
): Promise<string[]> {
  if (!docPath) return []
  const base = path.resolve(options.markdownBaseDir)
  const owningAbs = path.resolve(base, docPath)
  const out = new Set<string>()
  if (
    isPathWithinRoot(owningAbs, base) &&
    isPathWithinRoots(owningAbs, options.markdownDirs) &&
    existsSync(owningAbs)
  ) {
    out.add(owningAbs)
  }
  // For day attachments, scan the entire day root (not just journal/ or actions/notes/) so day.md and sibling notes stay in sync.
  const dest = attachmentDestination(docPath, options.userDataDir)
  let scanDir: string | null = null
  if (dest.day) {
    const parsedTime = parseTimePath(docPath)
    const dayRoot = parsedTime ? path.join(base, 'time', dayDir(parsedTime.start)) : null
    scanDir = dayRoot && existsSync(dayRoot) ? dayRoot : path.dirname(owningAbs)
  }
  if (scanDir && isPathWithinRoot(scanDir, base) && existsSync(scanDir)) {
    for await (const entry of walk(scanDir, { exts: ['.md'] })) {
      if (entry.isFile && isPathWithinRoots(entry.path, options.markdownDirs)) {
        out.add(path.resolve(entry.path))
      }
    }
  }
  return [...out]
}

async function attachmentOriginFor(
  docPath: string | undefined,
  relFile: string,
  options: Pick<MediaRoutesOptions, 'markdownBaseDir' | 'markdownDirs'>,
  fallbackRelPath?: string,
): Promise<AttachmentOrigin> {
  if (isMessageDocumentPath(docPath) || (!docPath && isMessageDocumentPath(fallbackRelPath))) return 'message'
  if (!docPath) return 'attached'
  const base = path.resolve(options.markdownBaseDir)
  const owningAbs = path.resolve(base, docPath)
  if (!isPathWithinRoot(owningAbs, base) || !isPathWithinRoots(owningAbs, options.markdownDirs)) return 'attached'
  try {
    const raw = await readFile(owningAbs, 'utf8')
    const { frontmatter } = splitFrontmatter(raw)
    if (!frontmatter) return 'inline'
    const listed = readAttachmentEntries(frontmatter).some((entry) => entry.file === relFile)
    return listed ? 'attached' : 'inline'
  } catch {
    return 'attached'
  }
}

export function createMediaRoutes(options: MediaRoutesOptions): Hono {
  const app = new Hono()
  const skyLocalDir = options.skyLocalDir ?? DIR_SKY_LOCAL
  const faceStore = new LocalFaceStore(options.markdownBaseDir, skyLocalDir)
  const readConfig = options.readPhotosConfig ?? (() => photosConfig(loadSkyConfig()))
  const platform = options.platform ?? process.platform
  const photoHomes: PhotoHomes = { userDataDir: options.userDataDir, notebookDir: options.markdownBaseDir }
  const faceMoves = createFaceMoves()

  /** A photo the viewer may change: one of the person's own, not pulled in from a message and not a symlink. */
  const editablePhoto = async (
    fileParam: string | undefined,
    documentParam: string | undefined,
  ): Promise<
    | { ok: true; filePath: string; faceDoc: string; relFile: string; historyDir: string }
    | { ok: false; status: 400 | 403 | 404 | 409; message: string }
  > => {
    if (!fileParam) return { ok: false, status: 400, message: 'Invalid file path.' }
    const resolved = await resolveSafeMediaFile(fileParam, documentParam, options)
    if (!resolved.ok) return resolved
    const support = photoEditSupport(resolved.value.filePath, platform)
    if (!support.ok) return { ok: false, status: 400, message: support.reason }
    const docPath = resolved.value.documentPath
    const relFile = attachmentRelPath(resolved.value.relativeFilePath, docPath)
    const origin = await attachmentOriginFor(docPath, relFile, options, resolved.value.relativeFilePath)
    if (origin === 'message') {
      return {
        ok: false,
        status: 409,
        message: 'Photos pulled in from messages stay as they arrived, so this one can’t be edited here.',
      }
    }
    const logicalStat = await lstat(resolved.value.logicalPath).catch(() => null)
    if (logicalStat?.isSymbolicLink()) {
      return { ok: false, status: 409, message: 'Symlinked attachments cannot be edited in place.' }
    }
    const historyDir = await photoHistoryDir(resolved.value.filePath, photoHomes)
    if (!historyDir) {
      return {
        ok: false,
        status: 409,
        message: 'Sky has nowhere to keep this photo’s earlier versions, so it was left alone.',
      }
    }
    return {
      ok: true,
      filePath: resolved.value.filePath,
      // The face store knows a photo by the document and file name the face check used.
      faceDoc: docPath ?? resolved.value.relativeFilePath,
      relFile,
      historyDir,
    }
  }
  const getEngine =
    options.faceEngine ?? ((modelId: FaceRecognitionModelId) => createOnnxFaceEngine(modelId, { skyLocalDir }))

  app.onError((err, c) => {
    return c.json({ message: err instanceof Error ? err.message : 'Media request failed.' }, 500)
  })

  // Thumbnail (photos, HEIC/TIFF converted) or poster frame (videos).
  app.get('/docs/_api/media/thumb/*', async (c) => {
    const fileParam = decodeRoutePath(c.req.url, '/docs/_api/media/thumb/')
    if (!fileParam) return c.json({ message: 'Invalid file path.' }, 400)
    const resolved = await resolveSafeMediaFile(fileParam, c.req.query('document'), options)
    if (!resolved.ok) return c.json({ message: resolved.message }, resolved.status)
    if (!isVisualMediaFile(resolved.value.filePath)) {
      return c.json({ message: 'Preview is only available for photos and videos.' }, 400)
    }
    const rawWidth = c.req.query('w')
    const width = rawWidth !== undefined && Number.isFinite(Number(rawWidth)) ? Number(rawWidth) : 640
    const fileInfo = await stat(resolved.value.filePath).catch(() => null)
    const etag = fileInfo ? `W/"${fileInfo.size}-${Math.trunc(fileInfo.mtimeMs)}-${width}"` : null
    if (etag && c.req.header('if-none-match') === etag) {
      return c.body(null, 304, { etag, 'cache-control': 'private, no-cache' })
    }
    try {
      const jpeg = await getMediaPreviewJpeg(resolved.value.filePath, {
        cacheDir: options.cacheDir,
        width,
      })
      return c.body(jpeg as Uint8Array<ArrayBuffer>, 200, {
        'content-type': 'image/jpeg',
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-cache',
        ...(etag ? { etag } : {}),
      })
    } catch {
      return c.json({ message: 'Preview could not be generated for this file.' }, 404)
    }
  })

  // Metadata for a document attachment: dimensions/duration, OS reveal availability, pending Sky auto-tags.
  app.get('/docs/_api/media/meta/*', async (c) => {
    const fileParam = decodeRoutePath(c.req.url, '/docs/_api/media/meta/')
    if (!fileParam) return c.json({ message: 'Invalid file path.' }, 400)
    const resolved = await resolveSafeMediaFile(fileParam, c.req.query('document'), options)
    if (!resolved.ok) return c.json({ message: resolved.message }, resolved.status)
    const meta = await readVisualMediaMetadata(resolved.value.filePath)
    const exif = isVisualMediaFile(resolved.value.filePath)
      ? await readMediaCaptureMetadata(resolved.value.filePath)
      : { taken: null, location: null }
    const exifDatePrefix = exif.taken?.prefix ?? null
    const exifLocation = exif.location ?? undefined
    const mapsConfig = exifLocation
      ? options.mapsHost
        ? await options.mapsHost.config()
        : {
            browserKey: '',
            mapId: '',
            searchAvailable: Boolean(options.reverseGeocode),
            configurable: false,
          }
      : undefined
    const docPath = resolved.value.documentPath ?? ''
    const fileName = attachmentRelPath(resolved.value.relativeFilePath, resolved.value.documentPath)
    const origin = await attachmentOriginFor(resolved.value.documentPath, fileName, options)
    const pendingAutoTags =
      docPath && origin === 'attached' ? await faceStore.pendingAutoTagsFor(docPath, fileName) : []
    const config = readConfig()
    const editSupport =
      origin !== 'message' && isPhotoFile(resolved.value.filePath)
        ? photoEditSupport(resolved.value.filePath, platform)
        : null
    return c.json({
      ...meta,
      origin,
      canRename: origin !== 'message',
      canEdit: editSupport?.ok === true,
      ...(editSupport && !editSupport.ok ? { editBlocked: editSupport.reason } : {}),
      allowAutoFaceRecognition: origin === 'attached',
      revealLabel: revealLabelFor(platform),
      canReveal: isLoopbackUrl(c.req.url),
      firstNamesInFilenames: origin === 'attached' && config.firstNamesInFilenames,
      autoDescribe: origin === 'attached' && config.autoDescribe,
      datePrefix: exifDatePrefix ?? datePrefixForDocument(resolved.value.documentPath, options.userDataDir),
      ...(exifDatePrefix ? { exifDatePrefix } : {}),
      ...(exifLocation ? { exifLocation, mapsConfig } : {}),
      pendingAutoTags: pendingAutoTags.map((t) => ({
        personName: t.personName,
        personPath: t.personPath,
        boxKey: t.boxKey,
      })),
    })
  })

  // Reverse-geocode a photo or video's GPS coordinates to a city-level Sky Place, optionally saving the place record.
  app.post('/docs/_api/media/location/*', async (c) => {
    const fileParam = decodeRoutePath(c.req.url, '/docs/_api/media/location/')
    if (!fileParam) return c.json({ message: 'Invalid file path.' }, 400)
    const resolved = await resolveSafeMediaFile(fileParam, c.req.query('document'), options)
    if (!resolved.ok) return c.json({ message: resolved.message }, resolved.status)
    if (!isVisualMediaFile(resolved.value.filePath)) {
      return c.json({ found: false })
    }
    const body = (await c.req.json().catch(() => ({}))) as { savePlace?: unknown }
    const savePlace = body.savePlace === true
    const docPath = resolved.value.documentPath
    const relFile = attachmentRelPath(resolved.value.relativeFilePath, docPath)
    const origin = await attachmentOriginFor(docPath, relFile, options)
    if (savePlace && origin === 'message') {
      return c.json({ message: 'Files pulled in from messages stay read-only.' }, 409)
    }
    const exif = await readMediaCaptureMetadata(resolved.value.filePath)
    if (!exif.location) return c.json({ found: false })

    const reverseGeocode = options.reverseGeocode ?? options.mapsHost?.reverseGeocode
    const mapsCfg = options.mapsHost ? await options.mapsHost.config().catch(() => null) : null
    const geocodeAvailable = Boolean(options.reverseGeocode || mapsCfg?.searchAvailable)

    try {
      const city = await resolvePhotoCityLocation({
        coordinates: exif.location,
        reverseGeocode,
        placesStore: options.placesStore,
        savePlace,
      })
      return c.json({
        found: true,
        coordinates: exif.location,
        city,
        geocodeAvailable,
      })
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : 'Could not resolve this photo’s location.' }, 502)
    }
  })

  // Rename an attachment on disk and rewrite frontmatter + inline Markdown links across its document (and sibling day notes).
  app.post('/docs/_api/media/rename/*', localRequestsOnly(), async (c) => {
    const fileParam = decodeRoutePath(c.req.url, '/docs/_api/media/rename/')
    if (!fileParam) return c.json({ message: 'Invalid file path.' }, 400)
    const resolved = await resolveSafeMediaFile(fileParam, c.req.query('document'), options)
    if (!resolved.ok) return c.json({ message: resolved.message }, resolved.status)

    const body = (await c.req.json().catch(() => null)) as {
      newName?: unknown
      people?: unknown
      previousPeople?: unknown
      autoSuffix?: unknown
      describeIfGeneric?: unknown
      autoDescribe?: unknown
      updateCaption?: unknown
      renameFile?: unknown
      restoreCaption?: unknown
    } | null

    const docPath = resolved.value.documentPath
    const oldRelFile = attachmentRelPath(resolved.value.relativeFilePath, docPath)
    const origin = await attachmentOriginFor(docPath, oldRelFile, options, resolved.value.relativeFilePath)
    if (origin === 'message') {
      return c.json(
        {
          message: 'Files pulled in from messages keep their archived names so message links and sync remain intact.',
        },
        409,
      )
    }
    const logicalStat = await lstat(resolved.value.logicalPath).catch(() => null)
    if (logicalStat?.isSymbolicLink()) {
      return c.json({ message: 'Symlinked attachments cannot be renamed in place.' }, 409)
    }
    const oldDir = path.posix.dirname(oldRelFile)
    const oldBase = path.posix.basename(oldRelFile)
    const docDatePrefix = datePrefixForDocument(docPath, options.userDataDir)
    const exifPrefix = isVisualMediaFile(resolved.value.filePath)
      ? await readMediaTakenPrefix(resolved.value.filePath)
      : null
    const datePrefix = exifPrefix ?? docDatePrefix

    const shouldUpdateCaption = body?.updateCaption === true
    const shouldRenameFile = body?.renameFile !== false
    const hasRestoreCaption = body?.restoreCaption !== undefined
    const restoreCaptionValue = typeof body?.restoreCaption === 'string' ? body.restoreCaption : ''

    const applyCaptionToMarkdown = (
      markdown: string,
      targetFile: string,
      nextCaption: string,
    ): { markdown: string; frontmatter: string | null; changed: boolean; previousCaption: string } => {
      const parts = splitFrontmatter(markdown)
      if (!parts.frontmatter) return { markdown, frontmatter: null, changed: false, previousCaption: '' }
      const existing = readAttachmentEntries(parts.frontmatter).find((entry) => entry.file === targetFile)
      const previousCaption = existing?.caption ?? ''
      if (!existing || previousCaption.trim() === nextCaption.trim()) {
        return { markdown, frontmatter: parts.frontmatter, changed: false, previousCaption }
      }
      const nextFrontmatter = updateAttachmentMetadata(parts.frontmatter, targetFile, { caption: nextCaption }).replace(
        /\n$/,
        '',
      )
      return {
        markdown: joinFrontmatter(nextFrontmatter, parts.body),
        frontmatter: nextFrontmatter,
        changed: true,
        previousCaption,
      }
    }

    let desiredRelFile: string | null = null
    let suggestedCaption: string | undefined
    let autoSuffix = body?.autoSuffix === true

    if (typeof body?.newName === 'string' && body.newName.trim().length > 0) {
      let proposedName = body.newName.trim()
      // Allow callers (such as Undo for Moment attachments) to pass the unchanged subfolder prefix (`moments/<slug>/<file>`).
      if (oldDir && oldDir !== '.' && proposedName.startsWith(`${oldDir}/`)) {
        proposedName = proposedName.slice(oldDir.length + 1)
      }
      desiredRelFile = sanitizeAttachmentRename(proposedName, oldRelFile)
      if (!desiredRelFile) {
        return c.json(
          {
            message:
              'Filename must be a single name without slashes or invalid characters, keeping the original file extension.',
          },
          400,
        )
      }
    } else if (body?.autoDescribe === true) {
      if (origin !== 'attached' || !isVisualMediaFile(oldBase)) {
        return c.json({ ok: true, oldFile: oldRelFile, newFile: oldRelFile, unchanged: true, updatedDocs: [] })
      }
      let nextRel = exifPrefix ? applyPhotoDatePrefix(oldRelFile, exifPrefix) : oldRelFile
      const isVideo = isVideoFile(oldBase)
      const isGenericName = isDeviceDefaultFilename(oldBase)
      let shouldDescribe = false
      if (readConfig().autoDescribe) {
        if (!isVideo) {
          shouldDescribe = isGenericName
        } else {
          const meta = await readVisualMediaMetadata(resolved.value.filePath)
          shouldDescribe =
            meta.hasVideo !== false && (meta.durationSeconds == null || meta.durationSeconds <= SHORT_VIDEO_MAX_SECONDS)
        }
      }
      if (shouldDescribe) {
        try {
          const described = await describePhoto({
            sourcePath: resolved.value.filePath,
            originalFilename: oldBase,
            datePrefix: docDatePrefix,
            definitiveDatePrefix: exifPrefix,
            timeoutMs: 20_000,
            callModel: options.describeCaller,
          })
          if (isGenericName && described?.suggestedFilename) {
            nextRel =
              oldDir && oldDir !== '.' ? `${oldDir}/${described.suggestedFilename}` : described.suggestedFilename
          }
          if (described?.caption) suggestedCaption = described.caption
        } catch (err) {
          console.warn('[photos] auto-describe fallback:', err instanceof Error ? err.message : String(err))
        }
      }
      desiredRelFile = nextRel
      autoSuffix = true
    } else if (Array.isArray(body?.people)) {
      if (origin !== 'attached') {
        return c.json({ ok: true, oldFile: oldRelFile, newFile: oldRelFile, unchanged: true, updatedDocs: [] })
      }
      const people = body.people.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      const previousPeople = Array.isArray(body.previousPeople)
        ? body.previousPeople.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        : undefined
      const groups = photoGroupsFromStore(options.markdownStore)
      const nextGrouping = resolvePeopleFilenameGrouping(people, { groups })
      const prevGrouping = previousPeople ? resolvePeopleFilenameGrouping(previousPeople, { groups }) : null
      const baseLower = oldBase.toLowerCase()
      const alreadyHasGroupSegment =
        nextGrouping?.kind === 'group' &&
        (baseLower.includes(`_${nextGrouping.segment.toLowerCase()}-`) ||
          baseLower.includes(`_${nextGrouping.segment.toLowerCase()}_`) ||
          baseLower.includes(`_${nextGrouping.segment.toLowerCase()}.`) ||
          baseLower.startsWith(`${nextGrouping.segment.toLowerCase()}-`) ||
          baseLower.startsWith(`${nextGrouping.segment.toLowerCase()}_`))
      const exifAlreadyApplied = !exifPrefix || oldBase.startsWith(`${exifPrefix}_`)

      // When adding another member to an already-collapsed group/family (e.g. person #6, #7, #8
      // in the same two families), keep the stable filename without re-calling the vision model.
      if (
        !hasRestoreCaption &&
        nextGrouping?.kind === 'group' &&
        prevGrouping?.kind === 'group' &&
        nextGrouping.segment.toLowerCase() === prevGrouping.segment.toLowerCase() &&
        alreadyHasGroupSegment &&
        exifAlreadyApplied
      ) {
        return c.json({ ok: true, oldFile: oldRelFile, newFile: oldRelFile, unchanged: true, updatedDocs: [] })
      }

      let sceneSummary: string | undefined
      let canDescribeWithPeople =
        body.describeIfGeneric !== false && isVisualMediaFile(oldBase) && readConfig().autoDescribe
      if (canDescribeWithPeople && isVideoFile(oldBase)) {
        const meta = await readVisualMediaMetadata(resolved.value.filePath)
        canDescribeWithPeople =
          meta.hasVideo !== false && (meta.durationSeconds == null || meta.durationSeconds <= SHORT_VIDEO_MAX_SECONDS)
      }
      if (canDescribeWithPeople) {
        try {
          const described = await describePhoto({
            sourcePath: resolved.value.filePath,
            originalFilename: oldBase,
            datePrefix: docDatePrefix,
            definitiveDatePrefix: exifPrefix,
            people,
            groups,
            timeoutMs: 20_000,
            callModel: options.describeCaller,
          })
          if (described?.sceneSummary) sceneSummary = described.sceneSummary
          if (described?.caption) suggestedCaption = described.caption
        } catch (err) {
          console.warn('[photos] person-rename describe fallback:', err instanceof Error ? err.message : String(err))
          // Fall back to deterministic EXIF/date + first names / group label if vision model is unavailable or times out.
        }
      }
      desiredRelFile = shouldRenameFile
        ? buildPersonAwarePhotoFilename({
            datePrefix,
            definitiveDatePrefix: exifPrefix ?? undefined,
            people,
            previousPeople,
            groups,
            sceneSummary,
            currentFilename: oldRelFile,
          })
        : oldRelFile
      autoSuffix = true
      if (!desiredRelFile) desiredRelFile = oldRelFile
    } else {
      return c.json({ message: 'Provide either newName, people, or autoDescribe to rename this file.' }, 400)
    }

    const captionToWrite = hasRestoreCaption
      ? restoreCaptionValue
      : shouldUpdateCaption && suggestedCaption?.trim()
        ? suggestedCaption.trim()
        : undefined

    const base = path.resolve(options.markdownBaseDir)
    const owningAbs = docPath ? path.resolve(base, docPath) : null
    const lockFile = path.join(path.dirname(resolved.value.filePath), '.sky-media-rename.lock')

    return await withLock(lockFile, async () => {
      if (desiredRelFile === oldRelFile) {
        let owningFrontmatter: string | null | undefined
        let captionUpdated = false
        let previousCaption: string | undefined
        const updatedDocs: string[] = []
        if (captionToWrite !== undefined && owningAbs && existsSync(owningAbs)) {
          const raw = await readFile(owningAbs, 'utf8')
          const applied = applyCaptionToMarkdown(raw, oldRelFile, captionToWrite)
          owningFrontmatter = applied.frontmatter
          if (applied.changed) {
            await atomicWriteMarkdown(owningAbs, applied.markdown)
            options.markdownStore?.set(owningAbs, applied.markdown)
            updatedDocs.push(path.relative(base, owningAbs).replaceAll('\\', '/'))
            captionUpdated = true
            previousCaption = applied.previousCaption
          }
        }
        return c.json({
          ok: true,
          oldFile: oldRelFile,
          newFile: oldRelFile,
          unchanged: true,
          updatedDocs,
          ...(owningFrontmatter !== undefined ? { frontmatter: owningFrontmatter } : {}),
          ...(suggestedCaption ? { suggestedCaption } : {}),
          ...(captionUpdated ? { captionUpdated: true, previousCaption } : {}),
        })
      }

      const desiredBase = path.posix.basename(desiredRelFile)
      const renamed = await renameFileSafely(resolved.value.filePath, desiredBase, autoSuffix)
      if (!renamed.ok) return c.json({ message: renamed.message }, renamed.status)

      const finalRelFile = oldDir && oldDir !== '.' ? `${oldDir}/${renamed.newBase}` : renamed.newBase
      const candidateNotes = await collectCandidateNotesForRename(docPath, options)
      const updatedDocs: string[] = []
      let owningFrontmatter: string | null | undefined
      let captionUpdated = false
      let previousCaption: string | undefined

      for (const noteAbs of candidateNotes) {
        const isOwner = Boolean(owningAbs && path.resolve(noteAbs) === owningAbs)
        try {
          const raw = await readFile(noteAbs, 'utf8')
          const rewritten = rewriteAttachmentReferencesInMarkdown(raw, oldRelFile, finalRelFile)
          let nextMarkdown = rewritten.changed ? rewritten.markdown : raw
          let changed = rewritten.changed

          if (isOwner && captionToWrite !== undefined) {
            const applied = applyCaptionToMarkdown(nextMarkdown, finalRelFile, captionToWrite)
            if (applied.changed) {
              nextMarkdown = applied.markdown
              changed = true
              captionUpdated = true
              previousCaption = applied.previousCaption
            }
          }

          if (changed) {
            await atomicWriteMarkdown(noteAbs, nextMarkdown)
            options.markdownStore?.set(noteAbs, nextMarkdown)
            updatedDocs.push(path.relative(base, noteAbs).replaceAll('\\', '/'))
          }
          if (isOwner) {
            owningFrontmatter = splitFrontmatter(nextMarkdown).frontmatter
          }
        } catch (err) {
          if (isOwner) {
            // Roll back disk rename if the owning document could not be updated so links never dangle.
            await rename(renamed.newAbsPath, resolved.value.filePath).catch(() => {})
            return c.json(
              {
                message: `Could not update ${docPath} after renaming ${oldBase}: ${err instanceof Error ? err.message : String(err)}`,
              },
              500,
            )
          }
          // Skip unreadable sibling notes without blocking the completed rename.
        }
      }

      if (docPath) {
        await faceStore.renameAttachment(docPath, oldRelFile, finalRelFile).catch((err) => {
          console.warn('[photos] faceStore rename sync warning:', err instanceof Error ? err.message : String(err))
        })
      }
      const [historyBefore, historyAfter] = await Promise.all([
        photoHistoryDir(resolved.value.filePath, photoHomes),
        photoHistoryDir(renamed.newAbsPath, photoHomes),
      ])
      if (historyBefore && historyAfter) {
        await movePhotoHistory(historyBefore, historyAfter).catch((err) => {
          console.warn('[photos] history rename warning:', err instanceof Error ? err.message : String(err))
        })
      }

      return c.json({
        ok: true,
        oldFile: oldRelFile,
        newFile: finalRelFile,
        unchanged: false,
        updatedDocs,
        ...(owningFrontmatter !== undefined ? { frontmatter: owningFrontmatter } : {}),
        ...(suggestedCaption ? { suggestedCaption } : {}),
        ...(captionUpdated ? { captionUpdated: true, previousCaption } : {}),
      })
    })
  })

  // Crop or rotate a photo in place: the edited picture takes the photo's name, and both it and the
  // picture it replaces are kept as versions. Frontmatter and links are untouched because the name
  // does not change.
  app.post('/docs/_api/media/edit/*', localRequestsOnly(), async (c) => {
    const edit = photoEditOf(await c.req.json().catch(() => null))
    if (!edit) return c.json({ message: 'That edit could not be read. The photo is unchanged.' }, 400)
    if (!changesPicture(edit)) {
      return c.json({ message: 'Turn or crop the photo first; there is nothing to save yet.' }, 400)
    }
    const photo = await editablePhoto(decodeRoutePath(c.req.url, '/docs/_api/media/edit/'), c.req.query('document'))
    if (!photo.ok) return c.json({ message: photo.message }, photo.status)

    // The rename lock: a rename and an edit of the same folder never interleave.
    const lockFile = path.join(path.dirname(photo.filePath), '.sky-media-rename.lock')
    return await withLock(lockFile, async () => {
      let saved: Awaited<ReturnType<typeof replacePhoto>>
      try {
        saved = await replacePhoto(photo.filePath, edit, photo.historyDir)
      } catch (err) {
        if (err instanceof PhotoEditRefused) return c.json({ message: err.message }, 400)
        console.warn('[photos] edit failed:', err instanceof Error ? err.message : String(err))
        return c.json(
          {
            message: `${path.posix.basename(photo.relFile)} could not be saved with your changes. The photo is unchanged.`,
          },
          500,
        )
      }

      const faces = await faceStore
        .replaceAttachmentImage({
          docPath: photo.faceDoc,
          file: photo.relFile,
          previousDigest: saved.previousDigest,
          digest: saved.digest,
          mapBox: (box) => rectAfterEdit(box, edit),
        })
        .catch((err) => {
          console.warn('[photos] faceStore edit sync warning:', err instanceof Error ? err.message : String(err))
          return null
        })
      if (faces) faceMoves.remember(photo.filePath, { previous: saved.previous, digest: saved.digest, faces })

      return c.json({ ok: true, width: saved.width, height: saved.height, previous: saved.previous })
    })
  })

  // A photo's versions, newest first, with the one it is now marked. Empty until Sky has edited it.
  app.get('/docs/_api/media/history/*', async (c) => {
    const fileParam = decodeRoutePath(c.req.url, '/docs/_api/media/history/')
    if (!fileParam) return c.json({ message: 'Invalid file path.' }, 400)
    const resolved = await resolveSafeMediaFile(fileParam, c.req.query('document'), options)
    if (!resolved.ok) return c.json({ message: resolved.message }, resolved.status)
    const historyDir = await photoHistoryDir(resolved.value.filePath, photoHomes)
    return c.json({ versions: historyDir ? await listPhotoVersions(historyDir, resolved.value.filePath) : [] })
  })

  // One version's picture: a thumbnail with `?w=`, the whole picture without. A browser cannot show
  // HEIC, so a HEIC version is always sent as a JPEG made from it.
  app.get('/docs/_api/media/history-file/*', async (c) => {
    const fileParam = decodeRoutePath(c.req.url, '/docs/_api/media/history-file/')
    if (!fileParam) return c.json({ message: 'Invalid file path.' }, 400)
    const resolved = await resolveSafeMediaFile(fileParam, c.req.query('document'), options)
    if (!resolved.ok) return c.json({ message: resolved.message }, resolved.status)
    const historyDir = await photoHistoryDir(resolved.value.filePath, photoHomes)
    const versionFile = historyDir ? photoVersionPath(historyDir, c.req.query('version') ?? '') : null
    if (!versionFile || !isPhotoFile(versionFile) || !existsSync(versionFile)) {
      return c.json({ message: 'That version is no longer in this photo’s history.' }, 404)
    }
    const rawWidth = c.req.query('w')
    const width = rawWidth !== undefined && Number.isFinite(Number(rawWidth)) ? Number(rawWidth) : undefined
    const headers = { 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=31536000, immutable' }
    if (width !== undefined || needsImageConversion(versionFile)) {
      try {
        const jpeg = await getMediaPreviewJpeg(versionFile, { cacheDir: options.cacheDir, width: width ?? 0 })
        return c.body(jpeg as Uint8Array<ArrayBuffer>, 200, { ...headers, 'content-type': 'image/jpeg' })
      } catch {
        return c.json({ message: 'This version could not be shown on this computer.' }, 404)
      }
    }
    const support = photoEditSupport(versionFile, platform)
    if (!support.ok) return c.json({ message: support.reason }, 404)
    const data = await readFile(versionFile)
    return c.body(data as Uint8Array<ArrayBuffer>, 200, { ...headers, 'content-type': `image/${support.format}` })
  })

  // Put an earlier version back in the photo's place. The picture it replaces is a version too, so
  // nothing is lost and the answer's `previous` undoes it.
  app.post('/docs/_api/media/history-restore/*', localRequestsOnly(), async (c) => {
    const body = (await c.req.json().catch(() => null)) as { version?: unknown } | null
    const version = typeof body?.version === 'string' ? body.version : ''
    const photo = await editablePhoto(
      decodeRoutePath(c.req.url, '/docs/_api/media/history-restore/'),
      c.req.query('document'),
    )
    if (!photo.ok) return c.json({ message: photo.message }, photo.status)

    const lockFile = path.join(path.dirname(photo.filePath), '.sky-media-rename.lock')
    return await withLock(lockFile, async () => {
      const digestBefore = await sha256File(photo.filePath)
      let restored: Awaited<ReturnType<typeof restorePhotoVersion>>
      try {
        restored = await restorePhotoVersion(photo.historyDir, photo.filePath, version)
      } catch (err) {
        if (err instanceof PhotoVersionMissing) return c.json({ message: err.message }, 404)
        console.warn('[photos] restore failed:', err instanceof Error ? err.message : String(err))
        return c.json({ message: 'That version could not be put back. The photo is unchanged.' }, 500)
      }
      // Undoing the latest edit puts confirmed faces back exactly; any other restore leaves them be.
      const faces = faceMoves.take(photo.filePath, version, digestBefore)
      if (faces && restored.changed) {
        await faceStore.restoreAttachmentImage(faces).catch((err) => {
          console.warn('[photos] faceStore restore sync warning:', err instanceof Error ? err.message : String(err))
        })
      }
      const meta = await readVisualMediaMetadata(photo.filePath)
      return c.json({ ok: true, width: meta.width, height: meta.height, previous: restored.previous })
    })
  })

  // Show the photo's earlier versions in the file manager, newest selected. Local host only.
  app.post('/docs/_api/media/history-reveal/*', localRequestsOnly(), async (c) => {
    if (!isLoopbackUrl(c.req.url)) {
      return c.json({ message: 'Show in file manager is only available directly on this computer.' }, 403)
    }
    const fileParam = decodeRoutePath(c.req.url, '/docs/_api/media/history-reveal/')
    if (!fileParam) return c.json({ message: 'Invalid file path.' }, 400)
    const resolved = await resolveSafeMediaFile(fileParam, c.req.query('document'), options)
    if (!resolved.ok) return c.json({ message: resolved.message }, resolved.status)
    const historyDir = await photoHistoryDir(resolved.value.filePath, photoHomes)
    const newest = historyDir ? (await listPhotoVersions(historyDir, resolved.value.filePath))[0] : undefined
    if (!historyDir || !newest) return c.json({ message: 'This photo has no earlier versions yet.' }, 404)
    const target = path.join(historyDir, newest.id)
    const result = options.reveal ? await options.reveal(target) : await showInFileManager(target, { platform })
    if (!result.ok) return c.json({ message: result.message }, 500)
    return c.json({ ok: true, label: result.label })
  })

  // Reveal the attachment in the host OS file manager (Finder / Explorer / Files) — local host only.
  app.post('/docs/_api/media/reveal/*', localRequestsOnly(), async (c) => {
    if (!isLoopbackUrl(c.req.url)) {
      return c.json({ message: 'Show in file manager is only available directly on this computer.' }, 403)
    }
    const fileParam = decodeRoutePath(c.req.url, '/docs/_api/media/reveal/')
    if (!fileParam) return c.json({ message: 'Invalid file path.' }, 400)
    const resolved = await resolveSafeMediaFile(fileParam, c.req.query('document'), options)
    if (!resolved.ok) return c.json({ message: resolved.message }, resolved.status)
    const result = options.reveal
      ? await options.reveal(resolved.value.filePath)
      : await showInFileManager(resolved.value.filePath, { platform })
    if (!result.ok) return c.json({ message: result.message }, 500)
    return c.json({ ok: true, label: result.label, file: path.basename(resolved.value.filePath) })
  })

  // Explicit scene description & suggested caption/filename for an existing photo or video (never auto-saves).
  app.post('/docs/_api/media/describe/*', async (c) => {
    const fileParam = decodeRoutePath(c.req.url, '/docs/_api/media/describe/')
    if (!fileParam) return c.json({ message: 'Invalid file path.' }, 400)
    const resolved = await resolveSafeMediaFile(fileParam, c.req.query('document'), options)
    if (!resolved.ok) return c.json({ message: resolved.message }, resolved.status)
    if (!isVisualMediaFile(resolved.value.filePath)) {
      return c.json({ message: 'Descriptions are only available for photos and videos.' }, 400)
    }
    const body = (await c.req.json().catch(() => ({}))) as { datePrefix?: string; people?: unknown }
    const people = Array.isArray(body.people)
      ? body.people.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : undefined
    const exifPrefix = await readMediaTakenPrefix(resolved.value.filePath)
    const groups = photoGroupsFromStore(options.markdownStore)
    const originalRel = attachmentRelPath(resolved.value.relativeFilePath, resolved.value.documentPath)
    const datePrefix =
      typeof body.datePrefix === 'string' && body.datePrefix.trim()
        ? body.datePrefix.trim()
        : datePrefixForDocument(resolved.value.documentPath, options.userDataDir)
    try {
      const result = await describePhoto({
        sourcePath: resolved.value.filePath,
        originalFilename: originalRel,
        datePrefix,
        definitiveDatePrefix: exifPrefix,
        people,
        groups,
        allowUnchanged: true,
        timeoutMs: 20_000,
        callModel: options.describeCaller,
      })
      if (!result) {
        return c.json({ message: 'Could not produce a description for this file.' }, 502)
      }
      const unchanged = Boolean(
        result.suggestedFilename && path.posix.basename(result.suggestedFilename) === path.posix.basename(originalRel),
      )
      return c.json({ ...result, unchanged })
    } catch (err) {
      return c.json(
        {
          message:
            err instanceof Error
              ? err.message
              : 'Photo descriptions are unavailable. Check Settings → AI → Models → By Task.',
        },
        503,
      )
    }
  })

  // Local face recognition status, pack info, and host-only example counts.
  app.get('/docs/_api/media/faces/status', async (c) => {
    const config = readConfig()
    const model = await getFaceModelStatus(config.faceModel, skyLocalDir)
    const summary = await faceStore.summary()
    return c.json({
      config,
      model,
      packs: Object.values(FACE_MODEL_PACKS).map((p) => ({
        id: p.id,
        label: p.label,
        description: p.description,
        licenseSummary: p.licenseSummary,
        nonCommercialOnly: p.nonCommercialOnly,
        approxMb: p.files.reduce((sum, f) => sum + f.approxMb, 0),
      })),
      summary,
      revealLabel: revealLabelFor(platform),
    })
  })

  // Download the selected local ONNX model pack into DIR_SKY_LOCAL/models/face/<pack>/ (local host only).
  app.post('/docs/_api/media/faces/download', localRequestsOnly(), async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { modelId?: string }
    const config = readConfig()
    const modelId: FaceRecognitionModelId =
      body.modelId === 'buffalo_l' || body.modelId === 'auraface_v1' ? body.modelId : config.faceModel
    try {
      await downloadFaceModelPack(modelId, { skyLocalDir, fetchImpl: options.downloadFetch })
      const model = await getFaceModelStatus(modelId, skyLocalDir)
      return c.json({ ok: true, model })
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : 'Model download failed.' }, 500)
    }
  })

  // Detect & match faces in one photo locally on the Sky host (never returns raw vectors).
  app.post('/docs/_api/media/faces/analyze/*', async (c) => {
    const fileParam = decodeRoutePath(c.req.url, '/docs/_api/media/faces/analyze/')
    if (!fileParam) return c.json({ message: 'Invalid file path.' }, 400)
    const resolved = await resolveSafeMediaFile(fileParam, c.req.query('document'), options)
    if (!resolved.ok) return c.json({ message: resolved.message }, resolved.status)
    if (!isPhotoFile(resolved.value.filePath)) {
      return c.json({ message: 'Face recognition runs on still photos only.' }, 400)
    }
    const config = readConfig()
    const docPath = resolved.value.documentPath ?? resolved.value.relativeFilePath
    const fileName = attachmentRelPath(resolved.value.relativeFilePath, resolved.value.documentPath)
    const origin = await attachmentOriginFor(resolved.value.documentPath, fileName, options)
    if (origin === 'message') {
      return c.json({
        enabled: false,
        origin,
        modelId: config.faceModel,
        firstNamesInFilenames: false,
        regions: [],
        autoMatchedNames: [],
      })
    }
    if (!config.faceRecognition) {
      return c.json({ enabled: false, origin, modelId: config.faceModel, regions: [] })
    }

    const body = (await c.req.json().catch(() => ({}))) as { recordAutoTags?: boolean }
    const modelId = config.faceModel
    const engine = getEngine(modelId)

    try {
      const fileDigest = await sha256File(resolved.value.filePath)
      const detected = await engine.detectAndEmbed(resolved.value.filePath)
      const snapshot = await faceStore.snapshot()
      const pendingByBox = new Set(
        snapshot.autoTags.filter((t) => t.docPath === docPath && t.file === fileName).map((t) => t.boxKey),
      )
      const ignoredBoxes = new Set(snapshot.ignored.filter((i) => i.fileDigest === fileDigest).map((i) => i.boxKey))
      const allowAutoTags = origin === 'attached' && Boolean(body.recordAutoTags)

      const regions: AnalyzedFaceRegionResponse[] = []
      const autoMatchedNames: string[] = []

      for (const face of detected) {
        const cached = faceStore.cacheRegion({
          modelId,
          docPath,
          file: fileName,
          fileDigest,
          box: face.box,
          embedding: face.embedding,
        })
        if (ignoredBoxes.has(cached.boxKey)) {
          regions.push({
            regionId: cached.regionId,
            box: cached.box,
            score: face.score,
            decision: { kind: 'unnamed', similarity: 0 },
            pendingAutoTag: false,
            ignored: true,
          })
          continue
        }
        const alreadyConfirmed = faceStore.confirmedExampleFromSnapshot(snapshot, fileDigest, cached.boxKey, modelId)
        if (alreadyConfirmed) {
          regions.push({
            regionId: cached.regionId,
            box: cached.box,
            score: face.score,
            decision: {
              kind: 'auto',
              personName: alreadyConfirmed.example.personName,
              personPath: alreadyConfirmed.example.personPath,
              similarity: 1,
              confirmedPhotos: alreadyConfirmed.confirmedPhotos,
            },
            pendingAutoTag: false,
          })
          continue
        }
        const decision = faceStore.matchFromSnapshot(snapshot, face.embedding, {
          modelId,
          fileDigest,
          boxKey: cached.boxKey,
        })
        let isPendingAuto = pendingByBox.has(cached.boxKey)
        if (decision.kind === 'auto' && allowAutoTags) {
          await faceStore.recordAutoTag({
            modelId,
            docPath,
            file: fileName,
            fileDigest,
            personName: decision.personName,
            personPath: decision.personPath,
            boxKey: cached.boxKey,
          })
          isPendingAuto = true
          if (!autoMatchedNames.includes(decision.personName)) autoMatchedNames.push(decision.personName)
        }
        regions.push({
          regionId: cached.regionId,
          box: cached.box,
          score: face.score,
          decision,
          pendingAutoTag: isPendingAuto || decision.kind === 'auto',
        })
      }

      return c.json({
        enabled: true,
        origin,
        modelId,
        fileDigest,
        firstNamesInFilenames: origin === 'attached' && config.firstNamesInFilenames,
        regions,
        autoMatchedNames,
      })
    } catch (err) {
      return c.json(
        {
          enabled: true,
          modelId,
          regions: [],
          unavailable: err instanceof Error ? err.message : 'Local face recognition is unavailable.',
        },
        200,
      )
    }
  })

  // Confirm or assign a person to a detected face region, teaching the host-local store.
  app.post('/docs/_api/media/faces/confirm', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      regionId?: unknown
      personName?: unknown
      personPath?: unknown
    } | null
    const regionId = typeof body?.regionId === 'string' ? body.regionId : ''
    const personName = typeof body?.personName === 'string' ? body.personName.trim() : ''
    const personPath =
      typeof body?.personPath === 'string' && body.personPath.trim() ? body.personPath.trim() : undefined
    if (!regionId || !personName) return c.json({ message: 'regionId and personName are required.' }, 400)

    const region = faceStore.getCachedRegion(regionId)
    if (!region) {
      return c.json({ message: 'This face check expired. Run Check faces again to confirm.' }, 409)
    }
    await faceStore.confirmRegion({ region, personName, personPath })
    const summary = await faceStore.summary()
    return c.json({ ok: true, personName, summary })
  })

  // Dismiss or reject a suggested/auto-matched face pairing.
  app.post('/docs/_api/media/faces/reject', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      regionId?: unknown
      personName?: unknown
      personPath?: unknown
    } | null
    const regionId = typeof body?.regionId === 'string' ? body.regionId : ''
    const personName = typeof body?.personName === 'string' ? body.personName.trim() : undefined
    const personPath = typeof body?.personPath === 'string' ? body.personPath.trim() : undefined
    if (!regionId) return c.json({ message: 'regionId is required.' }, 400)

    const region = faceStore.getCachedRegion(regionId)
    if (!region) return c.json({ message: 'This face check expired.' }, 409)
    await faceStore.rejectRegion({ region, personName, personPath })
    const summary = await faceStore.summary()
    return c.json({ ok: true, summary })
  })

  // Ignore or restore a background/stranger face region for this photo (host-local only).
  app.post('/docs/_api/media/faces/ignore', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { regionId?: unknown; ignored?: unknown } | null
    const regionId = typeof body?.regionId === 'string' ? body.regionId : ''
    const ignored = body?.ignored !== false
    if (!regionId) return c.json({ message: 'regionId is required.' }, 400)

    const region = faceStore.getCachedRegion(regionId)
    if (!region) return c.json({ message: 'This face check expired. Run Check faces again.' }, 409)
    if (ignored) await faceStore.ignoreRegion(region)
    else await faceStore.unignoreRegion(region)
    return c.json({ ok: true, ignored })
  })

  // Forget one person's local recognition examples (preserves visible document rel tags, captions, and files).
  app.post('/docs/_api/media/faces/forget', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { personName?: unknown; personPath?: unknown } | null
    const personName = typeof body?.personName === 'string' ? body.personName.trim() : ''
    const personPath = typeof body?.personPath === 'string' ? body.personPath.trim() : undefined
    if (!personName) return c.json({ message: 'personName is required.' }, 400)
    const removed = await faceStore.forgetPerson(personName, personPath)
    const summary = await faceStore.summary()
    return c.json({ ok: true, removed, summary })
  })

  // Clear all local recognition data for this notebook (preserves visible document rel tags, captions, and files).
  app.post('/docs/_api/media/faces/clear', async (c) => {
    await faceStore.clearAll()
    await releaseOnnxSessions()
    const summary = await faceStore.summary()
    return c.json({ ok: true, summary })
  })

  return app
}
