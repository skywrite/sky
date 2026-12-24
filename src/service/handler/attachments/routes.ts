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
import { readPhotoExifMetadata } from '#lib/photos/exif.ts'
import { type PhotoPlacesAdapter, resolvePhotoCityLocation, type ReverseGeocodeFn } from '#lib/photos/location.ts'
import {
  applyPhotoDatePrefix,
  isDeviceDefaultFilename,
  isMessageDocumentPath,
  isPhotoFile,
} from '#lib/photos/mediaTypes.ts'
import { loadSkyConfig, photosConfig } from '#shared/config/loader.ts'
import type { PhotosConfig } from '#shared/config/types.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { decodeRoutePath, resolveMarkdownPreviewRequest } from '../markdown-preview/mod.ts'
import { createKeeper, factsOf, type KeepOptions, listFiles, moveRequestOf } from './keep.ts'
import { attachmentDestination, type AttachmentDestination, storeAttachment } from './mod.ts'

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

export function createAttachmentRoutes(options: AttachmentRoutesOptions): Hono {
  const { markdownBaseDir, markdownDirs, userDataDir } = options
  const destinationFor =
    options.destinationFor ?? ((relativePath: string) => attachmentDestination(relativePath, userDataDir))
  const readConfig = options.readPhotosConfig ?? (() => photosConfig(loadSkyConfig()))
  const keeper = createKeeper(options.keep)
  const app = new Hono()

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
    const data = new Uint8Array(await c.req.arrayBuffer())
    if (data.byteLength === 0) return c.json({ message: 'Empty file' }, 400)
    try {
      const { relativePath } = document.value
      const destination = destinationFor(relativePath)
      let desiredName = name
      let namingStatus: 'preserved' | 'described' | 'fallback' = 'preserved'
      let namingError: string | undefined
      let suggestedCaption: string | undefined
      let locationRef: string | undefined
      let locationLabel: string | undefined

      const isNonMessagePhoto = !isMessageDocumentPath(relativePath) && isPhotoFile(name)
      const shouldDescribe =
        c.req.query('describe') !== '0' &&
        isNonMessagePhoto &&
        isDeviceDefaultFilename(name) &&
        readConfig().autoDescribe

      if (isNonMessagePhoto) {
        const stagingDir = path.join(userDataDir, 'tmp')
        await mkdir(stagingDir, { recursive: true })
        const staging = path.join(stagingDir, `describe-${randomUUID()}${path.extname(name)}`)
        try {
          await writeFile(staging, data)
          const exif = await readPhotoExifMetadata(staging)
          const exifPrefix = exif.taken?.prefix ?? null
          if (exifPrefix) desiredName = applyPhotoDatePrefix(name, exifPrefix)
          if (exif.location && (options.placesStore || options.reverseGeocode)) {
            const resolvedCity = await resolvePhotoCityLocation({
              coordinates: exif.location,
              reverseGeocode: options.reverseGeocode,
              placesStore: options.placesStore,
              savePlace: Boolean(options.placesStore),
            }).catch(() => null)
            if (resolvedCity?.ref) {
              locationRef = resolvedCity.ref
              locationLabel = resolvedCity.label
            }
          }
          if (shouldDescribe) {
            const described = await describePhoto({
              sourcePath: staging,
              originalFilename: name,
              datePrefix: destination.day ?? PlainDate.today().ymd,
              definitiveDatePrefix: exifPrefix,
              timeoutMs: 20_000,
              callModel: options.describeCaller,
            })
            if (described?.suggestedFilename) {
              desiredName = described.suggestedFilename
              namingStatus = 'described'
              if (described.caption) suggestedCaption = described.caption
            } else {
              namingStatus = 'fallback'
            }
          }
        } catch (err) {
          if (shouldDescribe) {
            namingStatus = 'fallback'
            namingError = err instanceof Error ? err.message : String(err)
            console.warn('[photos] auto-describe fallback:', namingError)
          }
        } finally {
          await rm(staging, { force: true })
        }
      }

      const stored = await storeAttachment({ userDataDir, relativePath, name: desiredName, data }, destination)
      return c.json({
        ...stored,
        ...(namingStatus !== 'preserved' ? { namingStatus, originalName: name } : {}),
        ...(namingError ? { namingError } : {}),
        ...(suggestedCaption ? { suggestedCaption } : {}),
        ...(locationRef ? { locationRef, locationLabel } : {}),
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
    const { dir } = destinationFor(document.value.relativePath)
    return c.json(await keeper.locate(dir, facts))
  })

  // The move: only a file the look found, still as the look saw it.
  app.post(`${ATTACHMENT_MOUNT}/attach-move/*`, async (c) => {
    const document = documentOf(c.req.url, 'attach-move')
    if (!document.ok) return c.json({ message: document.message }, document.status)
    const request = moveRequestOf(await c.req.json().catch(() => null))
    if (!request) return c.json({ message: 'a file name is required' }, 400)
    const { dir, day } = destinationFor(document.value.relativePath)

    let desiredName = request.name
    let namingStatus: 'preserved' | 'described' | 'fallback' = 'preserved'
    let namingError: string | undefined
    let suggestedCaption: string | undefined
    let locationRef: string | undefined
    let locationLabel: string | undefined

    const isNonMessagePhoto = !isMessageDocumentPath(document.value.relativePath) && isPhotoFile(request.name)
    const shouldDescribe =
      c.req.query('describe') !== '0' &&
      isNonMessagePhoto &&
      isDeviceDefaultFilename(request.name) &&
      readConfig().autoDescribe

    if (isNonMessagePhoto) {
      const exif = await readPhotoExifMetadata(request.path)
      const exifPrefix = exif.taken?.prefix ?? null
      if (exifPrefix) desiredName = applyPhotoDatePrefix(request.name, exifPrefix)
      if (exif.location && (options.placesStore || options.reverseGeocode)) {
        const resolvedCity = await resolvePhotoCityLocation({
          coordinates: exif.location,
          reverseGeocode: options.reverseGeocode,
          placesStore: options.placesStore,
          savePlace: Boolean(options.placesStore),
        }).catch(() => null)
        if (resolvedCity?.ref) {
          locationRef = resolvedCity.ref
          locationLabel = resolvedCity.label
        }
      }
      if (shouldDescribe) {
        try {
          const described = await describePhoto({
            sourcePath: request.path,
            originalFilename: request.name,
            datePrefix: day ?? PlainDate.today().ymd,
            definitiveDatePrefix: exifPrefix,
            timeoutMs: 20_000,
            callModel: options.describeCaller,
          })
          if (described?.suggestedFilename) {
            desiredName = described.suggestedFilename
            namingStatus = 'described'
            if (described.caption) suggestedCaption = described.caption
          } else {
            namingStatus = 'fallback'
          }
        } catch (err) {
          namingStatus = 'fallback'
          namingError = err instanceof Error ? err.message : String(err)
          console.warn('[photos] auto-describe fallback:', namingError)
        }
      }
    }

    const moved = await keeper.move(dir, { ...request, name: desiredName })
    if ('refused' in moved) return c.json({ message: moved.refused }, 409)
    return c.json({
      file: moved.name,
      ...(day ? { day } : {}),
      moveId: moved.moveId,
      from: moved.from,
      ...(namingStatus !== 'preserved' ? { namingStatus, originalName: request.name } : {}),
      ...(namingError ? { namingError } : {}),
      ...(suggestedCaption ? { suggestedCaption } : {}),
      ...(locationRef ? { locationRef, locationLabel } : {}),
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
