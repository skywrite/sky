import * as path from 'node:path'
import type { OutputHandler } from '#commands/lib/output/OutputHandler.ts'
import { safeAttachmentName } from '#lib/notebook/attachments.ts'
import type { TagCount } from '#lib/notebook/enrich/corpus.ts'
import {
  type DescribeModelCaller,
  describePhoto,
  type MomentTitleCaller,
  suggestMomentTitle,
} from '#lib/photos/describe.ts'
import { readMediaCaptureMetadata } from '#lib/photos/exif.ts'
import { type PhotoPlacesAdapter, resolvePhotoCityLocation, type ReverseGeocodeFn } from '#lib/photos/location.ts'
import {
  applyPhotoDatePrefix,
  isDeviceDefaultFilename,
  isVideoFile,
  isVisualMediaFile,
} from '#lib/photos/mediaTypes.ts'
import { readVisualMediaMetadata, SHORT_VIDEO_MAX_SECONDS } from '#lib/photos/preview.ts'
import { loadSkyConfig, photosConfig } from '#shared/config/loader.ts'
import type { PhotosConfig } from '#shared/config/types.ts'
import { PlainDateTime, When } from '#universal/dates/nbdt/mod.ts'
import type { MomentTagEnricher } from './enrichTags.ts'

export interface MomentMediaDeps {
  /** Pre-split media paths (preserves filenames containing commas when invoked in-process from web import). */
  mediaPaths?: readonly string[]
  readPhotosConfig?: () => PhotosConfig
  describeCaller?: DescribeModelCaller
  suggestTitleCaller?: MomentTitleCaller
  placesStore?: PhotoPlacesAdapter | null
  reverseGeocode?: ReverseGeocodeFn
  /** In-process scored notebook tag menu (falls back to GraphQL on CLI when omitted). */
  tagMenu?: () => TagCount[]
  /** Test seam overriding Moment tag enrichment. */
  enrichTags?: MomentTagEnricher
}

export interface PreparedMomentMediaItem {
  filePath: string
  desiredName: string
  sceneSummary?: string
  caption?: string
  locationRef?: string
}

export interface PreparedMomentMedia {
  summary: string
  when: PlainDateTime
  endWhen?: PlainDateTime
  /** Canonical `When` value (single timestamp or `YYYY-MM-DD HH:MM - HH:MM` range across the batch). */
  whenRange: When
  where?: string
  items: PreparedMomentMediaItem[]
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return (h ?? 0) * 60 + (m ?? 0)
}

function formatMinutes(total: number): string {
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

function buildMomentWhenRange(start: PlainDateTime, end: PlainDateTime | undefined): When {
  if (!end) return When.from(start)
  const startMins = toMinutes(start.time)
  let endMins: number | null = null
  if (end.date === start.date) {
    endMins = toMinutes(end.time)
  } else if (end.date === start.plainDate.addDays(1).ymd) {
    const candidate = 24 * 60 + toMinutes(end.time)
    if (candidate - startMins <= 12 * 60) endMins = candidate
  }
  if (endMins !== null && endMins > startMins) {
    try {
      return When.fromYaml(`${start.date} ${start.time} - ${formatMinutes(endMins)}`)
    } catch {
      // Fall back to single start timestamp when extended range cannot be represented cleanly.
    }
  }
  return When.from(start)
}

const DESCRIBE_CONCURRENCY = 3

export function readableMediaFallbackTitle(fileNames: readonly string[]): string {
  for (const raw of fileNames) {
    const base = path.basename(raw)
    if (isDeviceDefaultFilename(base)) continue
    const stem = base
      .replace(/\.[^.]+$/, '')
      .replace(/^\d{4}-\d{2}-\d{2}(?:[_-]\d{2}-?\d{2}(?:\d{2})?)?[_-]?/, '')
      .replace(/[-_]+/g, ' ')
      .trim()
    if (stem.length > 0) return stem
  }
  return 'Moment'
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  if (items.length === 0) return
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      if (signal?.aborted) return
      const current = items[next++]!
      await worker(current)
    }
  })
  await Promise.all(runners)
}

/**
 * Process a batch of dropped photos and short video clips into a ready-to-save Moment:
 * 1. Reads EXIF/QuickTime capture time and GPS metadata across all files in parallel.
 * 2. Resolves unique GPS coordinates into city-level Sky Places (`where:` + photo `rel:`).
 * 3. Describes generic photos and short clips concurrently to generate EXIF-prefixed filenames
 *    and captions via the registered `photo-description` task model.
 * 4. Synthesizes one cohesive Moment title across all described files when no title was supplied.
 */
export async function prepareMomentMedia(input: {
  mediaPaths: readonly string[]
  summary?: string
  where?: string
  when: PlainDateTime
  whenWasStated: boolean
  includeTagStep?: boolean
  output: Pick<OutputHandler, 'plan' | 'stage' | 'tick'>
  signal?: AbortSignal
  deps?: MomentMediaDeps
}): Promise<PreparedMomentMedia> {
  const { mediaPaths, output, signal, deps } = input
  const countLabel = mediaPaths.length === 1 ? 'photo' : `${mediaPaths.length} photos & clips`
  const explicitSummary = input.summary?.trim() || undefined

  output.plan([
    { id: 'inspect', label: `Reading ${countLabel}` },
    { id: 'describe', label: `Describing ${countLabel}` },
    ...(explicitSummary ? [] : [{ id: 'name', label: 'Naming this moment' }]),
    ...(input.includeTagStep ? [{ id: 'tags', label: 'Adding tags' }] : []),
    { id: 'save', label: 'Saving the moment' },
  ])
  output.stage('inspect', `Reading capture times & locations`)

  const cfg = (deps?.readPhotosConfig ?? (() => photosConfig(loadSkyConfig())))()
  const captures = await Promise.all(
    mediaPaths.map(async (filePath) => {
      const name = safeAttachmentName(path.basename(filePath))
      const visual = isVisualMediaFile(filePath) || isVisualMediaFile(name)
      const capture = visual
        ? await readMediaCaptureMetadata(filePath).catch(() => ({ taken: null, location: null }))
        : { taken: null, location: null }
      return { filePath, name, visual, capture }
    }),
  )

  let when = input.when
  let endWhen: PlainDateTime | undefined
  if (!input.whenWasStated) {
    const takenSorted = captures
      .map((item) => item.capture.taken)
      .filter((taken): taken is NonNullable<typeof taken> => taken !== null)
      .sort((a, b) => a.prefix.localeCompare(b.prefix))
    const earliest = takenSorted[0]
    const latest = takenSorted.at(-1)
    if (earliest) {
      const hhmm = earliest.time.replace('-', ':')
      try {
        when = new PlainDateTime(`${earliest.date} ${hhmm}`)
      } catch {
        // Keep existing notebook time when EXIF date is malformed.
      }
    }
    if (latest && earliest && latest.prefix !== earliest.prefix) {
      const hhmm = latest.time.replace('-', ':')
      try {
        endWhen = new PlainDateTime(`${latest.date} ${hhmm}`)
      } catch {
        // Ignore malformed end capture timestamp.
      }
    }
  }
  const whenRange = buildMomentWhenRange(when, endWhen)

  // Deduplicate GPS lookups across files captured near the same spot (~110 m).
  const locationByBucket = new Map<string, string | null>()
  let resolvedWhere = input.where?.trim() || undefined
  if (deps?.placesStore || deps?.reverseGeocode) {
    const buckets = new Map<string, { latitude: number; longitude: number }>()
    for (const item of captures) {
      const loc = item.capture.location
      if (!loc) continue
      const key = `${loc.latitude.toFixed(3)},${loc.longitude.toFixed(3)}`
      if (!buckets.has(key)) buckets.set(key, loc)
    }
    for (const [key, coordinates] of buckets) {
      if (signal?.aborted) break
      const city = await resolvePhotoCityLocation({
        coordinates,
        reverseGeocode: deps.reverseGeocode,
        placesStore: deps.placesStore,
        savePlace: Boolean(deps.placesStore),
      }).catch(() => null)
      const ref = city?.ref ?? null
      locationByBucket.set(key, ref)
      if (!resolvedWhere && ref) resolvedWhere = ref
    }
  }

  const items: PreparedMomentMediaItem[] = captures.map((item) => {
    const capturePrefix = item.capture.taken?.prefix ?? null
    const desiredName = capturePrefix ? applyPhotoDatePrefix(item.name, capturePrefix) : item.name
    const loc = item.capture.location
    const locationRef = loc
      ? (locationByBucket.get(`${loc.latitude.toFixed(3)},${loc.longitude.toFixed(3)}`) ?? undefined)
      : undefined
    return {
      filePath: item.filePath,
      desiredName,
      ...(locationRef ? { locationRef } : {}),
    }
  })

  if (cfg.autoDescribe && !signal?.aborted) {
    const describeIndices: number[] = []
    for (const [index, item] of captures.entries()) {
      if (!item.visual) continue
      const isVideo = isVideoFile(item.name)
      const isGeneric = isDeviceDefaultFilename(item.name)
      if (!isVideo) {
        if (isGeneric || !explicitSummary) describeIndices.push(index)
      } else {
        const meta = await readVisualMediaMetadata(item.filePath).catch(() => ({
          durationSeconds: undefined,
          hasVideo: undefined,
        }))
        if (
          meta.hasVideo !== false &&
          (meta.durationSeconds == null || meta.durationSeconds <= SHORT_VIDEO_MAX_SECONDS)
        ) {
          describeIndices.push(index)
        }
      }
    }

    if (describeIndices.length > 0) {
      output.stage(
        'describe',
        `Describing ${describeIndices.length === 1 ? 'photo' : `${describeIndices.length} photos & clips`}`,
      )
      let completed = 0
      await runWithConcurrency(
        describeIndices,
        DESCRIBE_CONCURRENCY,
        async (index) => {
          const item = captures[index]!
          const target = items[index]!
          const isGeneric = isDeviceDefaultFilename(item.name)
          const capturePrefix = item.capture.taken?.prefix ?? null
          try {
            const described = await describePhoto({
              sourcePath: item.filePath,
              originalFilename: item.name,
              datePrefix: when.plainDate.ymd,
              definitiveDatePrefix: capturePrefix,
              timeoutMs: 20_000,
              signal,
              callModel: deps?.describeCaller,
            })
            if (described?.sceneSummary) target.sceneSummary = described.sceneSummary
            if (described?.caption) target.caption = described.caption
            if (isGeneric && described?.suggestedFilename) target.desiredName = described.suggestedFilename
          } catch {
            // Optional vision description must never block saving the moment.
          } finally {
            completed += 1
            output.tick(completed, describeIndices.length, 'files')
          }
        },
        signal,
      )
    }
  }

  let summary = explicitSummary
  if (!summary) {
    output.stage('name', 'Naming this moment')
    const describedForTitle = items
      .filter((item) => item.sceneSummary || item.caption)
      .map((item) => ({ sceneSummary: item.sceneSummary, caption: item.caption }))
    const synthesized =
      describedForTitle.length > 0 && !signal?.aborted
        ? await suggestMomentTitle(describedForTitle, {
            when,
            endWhen,
            signal,
            callModel: deps?.suggestTitleCaller,
          })
        : null
    summary = synthesized ?? readableMediaFallbackTitle(captures.map((item) => item.name))
  }

  return {
    summary: summary.trim(),
    when,
    ...(endWhen ? { endWhen } : {}),
    whenRange,
    ...(resolvedWhere ? { where: resolvedWhere } : {}),
    items,
  }
}
