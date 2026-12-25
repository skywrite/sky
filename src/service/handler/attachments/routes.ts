/**
 * A file kept beside a document (CLP-16): pasted or dropped into the editor,
 * or added from the rail. The bytes land as a copy through PUT; the rail
 * first asks where the original is and, when this Mac has it, moves it in —
 * nothing uploads. Notebook files use the day or non-day attachment root.
 * A route for state-owned documents can provide its own destination.
 */

import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Hono } from 'hono'
import { type DescribeModelCaller, describePhoto } from '#lib/photos/describe.ts'
import { readMediaCaptureMetadata } from '#lib/photos/exif.ts'
import { type PhotoPlacesAdapter, resolvePhotoCityLocation, type ReverseGeocodeFn } from '#lib/photos/location.ts'
import {
  applyPhotoDatePrefix,
  isDeviceDefaultFilename,
  isMessageDocumentPath,
  isVideoFile,
  isVisualMediaFile,
} from '#lib/photos/mediaTypes.ts'
import { readVisualMediaMetadata, SHORT_VIDEO_MAX_SECONDS } from '#lib/photos/preview.ts'
import { loadSkyConfig, photosConfig } from '#shared/config/loader.ts'
import type { PhotosConfig } from '#shared/config/types.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { decodeRoutePath, resolveMarkdownPreviewRequest } from '../markdown-preview/mod.ts'
import { createKeeper, factsOf, type KeepOptions, listFiles, moveRequestOf } from './keep.ts'
import { attachmentDestination, type AttachmentDestination, safeAttachmentName, storeAttachment } from './mod.ts'

/** Where these routes live, mounted at the root; the document's path follows the route name. */
export const ATTACHMENT_MOUNT = '/docs/_api'

export interface AttachmentRoutesOptions {
  markdownBaseDir: string
  markdownDirs: string[]
  userDataDir: string
  destinationFor?: (relativePath: string) => AttachmentDestination
  keep?: KeepOptions
  readPhotosConfig?: () => PhotosConfig
  describeCaller?: DescribeModelCaller
  placesStore?: PhotoPlacesAdapter | null
  reverseGeocode?: ReverseGeocodeFn
}

interface PreparedVisualDrop {
  desiredName: string
  namingStatus: 'preserved' | 'described' | 'fallback'
  namingError?: string
  suggestedCaption?: string
  locationRef?: string
  locationLabel?: string
}

async function prepareDroppedVisualMedia(input: {
  sourcePath: string
  name: string
  day?: string
  allowDescribe: boolean
  config: PhotosConfig
  describeCaller?: DescribeModelCaller
  placesStore?: PhotoPlacesAdapter | null
  reverseGeocode?: ReverseGeocodeFn
}): Promise<PreparedVisualDrop> {
  let desiredName = input.name
  let namingStatus: 'preserved' | 'described' | 'fallback' = 'preserved'
  let namingError: string | undefined
  let suggestedCaption: string | undefined
  let locationRef: string | undefined
  let locationLabel: string | undefined

  const isVideo = isVideoFile(input.name)
  const isGenericName = isDeviceDefaultFilename(input.name)

  const capture = await readMediaCaptureMetadata(input.sourcePath)
  const capturePrefix = capture.taken?.prefix ?? null
  if (capturePrefix) desiredName = applyPhotoDatePrefix(input.name, capturePrefix)

  if (capture.location && (input.placesStore || input.reverseGeocode)) {
    const resolvedCity = await resolvePhotoCityLocation({
      coordinates: capture.location,
      reverseGeocode: input.reverseGeocode,
      placesStore: input.placesStore,
      savePlace: Boolean(input.placesStore),
    }).catch(() => null)
    if (resolvedCity?.ref) {
      locationRef = resolvedCity.ref
      locationLabel = resolvedCity.label
    }
  }

  let shouldDescribe = false
  if (input.allowDescribe && input.config.autoDescribe) {
    if (!isVideo) {
      shouldDescribe = isGenericName
    } else {
      const meta = await readVisualMediaMetadata(input.sourcePath)
      shouldDescribe =
        meta.hasVideo !== false && (meta.durationSeconds == null || meta.durationSeconds <= SHORT_VIDEO_MAX_SECONDS)
    }
  }

  if (shouldDescribe) {
    try {
      const described = await describePhoto({
        sourcePath: input.sourcePath,
        originalFilename: input.name,
        datePrefix: input.day ?? PlainDate.today().ymd,
        definitiveDatePrefix: capturePrefix,
        timeoutMs: 20_000,
        callModel: input.describeCaller,
      })
      if (described?.caption) suggestedCaption = described.caption
      if (isGenericName) {
        if (described?.suggestedFilename) {
          desiredName = described.suggestedFilename
          namingStatus = 'described'
        } else {
          namingStatus = 'fallback'
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (isGenericName) {
        namingStatus = 'fallback'
        namingError = msg
      }
      console.warn('[photos] auto-describe fallback:', msg)
    }
  }

  return {
    desiredName,
    namingStatus,
    ...(namingError ? { namingError } : {}),
    ...(suggestedCaption ? { suggestedCaption } : {}),
    ...(locationRef ? { locationRef, locationLabel } : {}),
  }
}

const MAX_ATTACH_UPLOAD_BYTES = 500 * 1024 * 1024

export function createAttachmentRoutes(options: AttachmentRoutesOptions): Hono {
  const { markdownBaseDir, markdownDirs, userDataDir } = options
  const destinationFor =
    options.destinationFor ?? ((relativePath: string) => attachmentDestination(relativePath, userDataDir))
  const readConfig = options.readPhotosConfig ?? (() => photosConfig(loadSkyConfig()))
  const keeper = createKeeper(options.keep)
  const app = new Hono()

  app.onError((err, c) => {
    return c.json({ message: err instanceof Error ? err.message : 'Attachment request failed.' }, 500)
  })

  /** The document a route names, resolved and checked against the notebook's roots. */
  const documentOf = (url: string, route: string) =>
    resolveMarkdownPreviewRequest(
      decodeRoutePath(url, `${ATTACHMENT_MOUNT}/${route}/`),
      undefined,
      markdownBaseDir,
      markdownDirs,
    )

  // What is beside the document already: the files of its directory, by name.
  app.get(`${ATTACHMENT_MOUNT}/attach/*`, async (c) => {
    const document = documentOf(c.req.url, 'attach')
    if (!document.ok) return c.json({ message: document.message }, document.status)
    const { dir } = destinationFor(document.value.relativePath)
    return c.json({ files: await listFiles(dir) })
  })

  // The bytes, as a copy — the name the copy carries comes back.
  app.put(`${ATTACHMENT_MOUNT}/attach/*`, async (c) => {
    const document = documentOf(c.req.url, 'attach')
    if (!document.ok) return c.json({ message: document.message }, document.status)
    const name = c.req.query('name')?.trim()
    if (!name) return c.json({ message: 'Missing file name' }, 400)
    const contentLength = Number(c.req.header('content-length') ?? '')
    if (Number.isFinite(contentLength) && contentLength > MAX_ATTACH_UPLOAD_BYTES) {
      return c.json({ message: 'This file is too large to upload here.' }, 413)
    }
    const data = new Uint8Array(await c.req.arrayBuffer())
    if (data.byteLength === 0) return c.json({ message: 'Empty file' }, 400)
    if (data.byteLength > MAX_ATTACH_UPLOAD_BYTES) {
      return c.json({ message: 'This file is too large to upload here.' }, 413)
    }
    try {
      const { relativePath } = document.value
      const destination = destinationFor(relativePath)
      let prepared: PreparedVisualDrop = { desiredName: name, namingStatus: 'preserved' }

      if (!isMessageDocumentPath(relativePath) && isVisualMediaFile(name)) {
        const stagingDir = path.join(userDataDir, 'tmp')
        await mkdir(stagingDir, { recursive: true, mode: 0o700 })
        const safeExt = path.extname(safeAttachmentName(name))
        const staging = path.join(stagingDir, `describe-${randomUUID()}${safeExt}`)
        try {
          await writeFile(staging, data, { mode: 0o600 })
          prepared = await prepareDroppedVisualMedia({
            sourcePath: staging,
            name,
            day: destination.day,
            allowDescribe: c.req.query('describe') !== '0',
            config: readConfig(),
            describeCaller: options.describeCaller,
            placesStore: options.placesStore,
            reverseGeocode: options.reverseGeocode,
          })
        } finally {
          await rm(staging, { force: true })
        }
      }

      const stored = await storeAttachment({ userDataDir, relativePath, name: prepared.desiredName, data }, destination)
      return c.json({
        ...stored,
        ...(prepared.namingStatus !== 'preserved' ? { namingStatus: prepared.namingStatus, originalName: name } : {}),
        ...(prepared.namingError ? { namingError: prepared.namingError } : {}),
        ...(prepared.suggestedCaption ? { suggestedCaption: prepared.suggestedCaption } : {}),
        ...(prepared.locationRef ? { locationRef: prepared.locationRef, locationLabel: prepared.locationLabel } : {}),
      })
    } catch (err) {
      return c.json({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  })

  // Where the original is, from the three facts a drop carries.
  app.post(`${ATTACHMENT_MOUNT}/attach-locate/*`, async (c) => {
    const document = documentOf(c.req.url, 'attach-locate')
    if (!document.ok) return c.json({ message: document.message }, document.status)
    const facts = factsOf(await c.req.json().catch(() => null))
    if (!facts) return c.json({ message: 'expected {name, size, lastModified}' }, 400)
    const { dir, prefix } = destinationFor(document.value.relativePath)
    const located = await keeper.locate(dir, facts)
    return c.json(located.already && prefix ? { ...located, alreadyFile: `${prefix}/${facts.name}` } : located)
  })

  // The move: only a file the look found, still as the look saw it.
  app.post(`${ATTACHMENT_MOUNT}/attach-move/*`, async (c) => {
    const document = documentOf(c.req.url, 'attach-move')
    if (!document.ok) return c.json({ message: document.message }, document.status)
    const request = moveRequestOf(await c.req.json().catch(() => null))
    if (!request) return c.json({ message: 'a file name is required' }, 400)
    // Validate the locate token and file facts BEFORE reading request.path or calling external APIs.
    const verified = await keeper.verify(request)
    if ('refused' in verified) return c.json({ message: verified.refused }, 409)
    const { dir, day, prefix } = destinationFor(document.value.relativePath)

    let prepared: PreparedVisualDrop = { desiredName: request.name, namingStatus: 'preserved' }

    if (!isMessageDocumentPath(document.value.relativePath) && isVisualMediaFile(request.name)) {
      prepared = await prepareDroppedVisualMedia({
        sourcePath: request.path,
        name: request.name,
        day,
        allowDescribe: c.req.query('describe') !== '0',
        config: readConfig(),
        describeCaller: options.describeCaller,
        placesStore: options.placesStore,
        reverseGeocode: options.reverseGeocode,
      })
    }

    const moved = await keeper.move(dir, { ...request, name: prepared.desiredName })
    if ('refused' in moved) return c.json({ message: moved.refused }, 409)
    const listed = prefix ? `${prefix}/${moved.name}` : moved.name
    return c.json({
      file: listed,
      ...(day ? { day } : {}),
      moveId: moved.moveId,
      from: moved.from,
      ...(prepared.namingStatus !== 'preserved'
        ? { namingStatus: prepared.namingStatus, originalName: request.name }
        : {}),
      ...(prepared.namingError ? { namingError: prepared.namingError } : {}),
      ...(prepared.suggestedCaption ? { suggestedCaption: prepared.suggestedCaption } : {}),
      ...(prepared.locationRef ? { locationRef: prepared.locationRef, locationLabel: prepared.locationLabel } : {}),
    })
  })

  // Back where it came from, while the note is still up.
  app.post(`${ATTACHMENT_MOUNT}/attach-undo`, async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    const moveId = typeof body?.moveId === 'string' ? body.moveId : ''
    const undone = await keeper.undo(moveId)
    if (undone === 'nothing') return c.json({ message: 'nothing to undo' }, 404)
    if (undone === 'moved-on') return c.json({ message: 'the file has moved on' }, 409)
    return c.json({ ok: true })
  })

  return app
}
