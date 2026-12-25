import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'
import probeMedia from '#lib/media/ffmpeg/probeMedia.ts'
import runFfmpeg from '#lib/media/ffmpeg/runFfmpeg.ts'
import { runCommand } from '#lib/sys/mod.ts'
import { isPhotoFile, isVideoFile, needsImageConversion } from './mediaTypes.ts'

const CACHE_VERSION = 'v1'
const DEFAULT_THUMB_WIDTH = 640
const MAX_THUMB_WIDTH = 1600
const MIN_THUMB_WIDTH = 120
const MAX_CONCURRENT_GENERATIONS = 4

/** Maximum video duration (in seconds) eligible for automatic drop description/captioning (5 minutes). */
export const SHORT_VIDEO_MAX_SECONDS = 300

let activeJobs = 0
const waiters: Array<() => void> = []

async function withConcurrencyLimit<T>(fn: () => Promise<T>): Promise<T> {
  if (activeJobs >= MAX_CONCURRENT_GENERATIONS) {
    await new Promise<void>((resolve) => waiters.push(resolve))
  }
  activeJobs++
  try {
    return await fn()
  } finally {
    activeJobs--
    waiters.shift()?.()
  }
}

const inFlight = new Map<string, Promise<string>>()

export interface PreviewOptions {
  /** Disposable derivative cache folder; defaults to `os.tmpdir()/sky-media-previews`. */
  cacheDir?: string
  /** Target max width in pixels (120..1600, default 640). Pass `0` for full-size JPEG conversion. */
  width?: number
}

function clampWidth(width?: number): number {
  if (width === 0) return 0
  if (typeof width !== 'number' || !Number.isFinite(width)) return DEFAULT_THUMB_WIDTH
  return Math.max(MIN_THUMB_WIDTH, Math.min(MAX_THUMB_WIDTH, Math.round(width)))
}

async function convertViaSips(input: string, output: string, maxDimension?: number): Promise<void> {
  if (process.platform !== 'darwin') throw new Error('macOS sips is unavailable on this platform.')
  const args = ['-s', 'format', 'jpeg', '-s', 'formatOptions', '86']
  if (maxDimension && maxDimension > 0) args.push('-Z', String(maxDimension))
  args.push(input, '--out', output)
  const result = await runCommand('sips', args)
  if (!result.success) throw new Error(result.stderr.trim() || 'Could not convert image preview.')
}

async function generatePhotoPreview(source: string, partial: string, width: number): Promise<void> {
  // Prefer `sharp` (fast, cross-platform, auto-orients from EXIF and strips metadata);
  // fall back to macOS `sips` for HEIC/HEIF when libheif isn't built into sharp.
  try {
    let pipeline = sharp(source, { limitInputPixels: 100_000_000 }).rotate()
    if (width > 0) pipeline = pipeline.resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
    await pipeline.jpeg({ quality: 84, mozjpeg: true }).toFile(partial)
    return
  } catch (sharpErr) {
    if (process.platform === 'darwin' && needsImageConversion(source)) {
      await convertViaSips(source, partial, width > 0 ? width : undefined)
      return
    }
    throw sharpErr
  }
}

async function generateVideoPoster(source: string, partial: string, width: number): Promise<void> {
  const targetWidth = width > 0 ? width : DEFAULT_THUMB_WIDTH
  const scale = `scale='min(${targetWidth},iw)':-2`
  try {
    await runFfmpeg(
      'ffmpeg',
      ['-y', '-ss', '00:00:00.5', '-i', source, '-frames:v', '1', '-vf', scale, '-q:v', '4', partial],
      { describe: `Could not extract poster frame from ${path.basename(source)}` },
    )
    if ((await stat(partial)).size > 0) return
  } catch {
    // Very short clips (<0.5s) fail at 0.5s seek — retry at 0s.
  }
  await runFfmpeg('ffmpeg', ['-y', '-ss', '0', '-i', source, '-frames:v', '1', '-vf', scale, '-q:v', '4', partial], {
    describe: `Could not extract poster frame from ${path.basename(source)}`,
  })
}

/**
 * Return cached JPEG bytes for a photo thumbnail/conversion or a video poster frame.
 * Derivatives are keyed by source path, byte size, mtime, requested width, and cache version.
 */
export async function getMediaPreviewJpeg(source: string, options: PreviewOptions = {}): Promise<Uint8Array> {
  const isPhoto = isPhotoFile(source)
  const isVideo = isVideoFile(source)
  if (!isPhoto && !isVideo) throw new Error('Preview is only available for photos and videos.')

  const width = clampWidth(options.width)
  const info = await stat(source)
  if (!info.isFile()) throw new Error('Source is not a regular file.')

  const key = createHash('sha256')
    .update(`${CACHE_VERSION}\n${source}\n${info.size}\n${info.mtimeMs}\n${width}`)
    .digest('hex')
    .slice(0, 40)
  const dir = options.cacheDir ?? path.join(os.tmpdir(), 'sky-media-previews')
  const cached = path.join(dir, `${key}.jpg`)

  try {
    if ((await stat(cached)).size > 0) return await readFile(cached)
  } catch {
    // Cache miss — generate below.
  }

  let job = inFlight.get(cached)
  if (!job) {
    job = withConcurrencyLimit(async () => {
      await mkdir(dir, { recursive: true })
      const partial = path.join(dir, `${key}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.partial.jpg`)
      try {
        if (isPhoto) await generatePhotoPreview(source, partial, width)
        else await generateVideoPoster(source, partial, width)
        await rename(partial, cached)
      } finally {
        await rm(partial, { force: true })
      }
      return cached
    })
    inFlight.set(cached, job)
  }

  try {
    const finalPath = await job
    return await readFile(finalPath)
  } finally {
    inFlight.delete(cached)
  }
}

/** Compute evenly-spaced seek timestamps (in seconds) across a video for representative frame sampling. */
export function sampleVideoTimestamps(durationSeconds: number | undefined, maxFrames = 4): number[] {
  const limit = Math.max(1, Math.min(6, Math.round(maxFrames)))
  if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return [0.5]
  }
  if (durationSeconds < 1.5 || limit === 1) {
    return [Math.max(0, Number((durationSeconds * 0.5).toFixed(2)))]
  }
  const count = durationSeconds < 6 ? Math.min(3, limit) : limit
  const startFrac = 0.12
  const endFrac = 0.88
  const step = count > 1 ? (endFrac - startFrac) / (count - 1) : 0
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    const t = Number((durationSeconds * (startFrac + step * i)).toFixed(2))
    if (out.length === 0 || t > out[out.length - 1]!) out.push(t)
  }
  return out
}

export interface VideoKeyframesResult {
  frames: Uint8Array[]
  durationSeconds?: number
}

/**
 * Extract 1–4 representative JPEG keyframes (stripped of container metadata) across a video clip
 * so vision models can describe the action cleanly. Falls back to a single poster frame if probing
 * or multi-seek extraction fails.
 */
export async function extractVideoKeyframesJpeg(
  source: string,
  options: { maxFrames?: number; width?: number; cacheDir?: string } = {},
): Promise<VideoKeyframesResult> {
  if (!isVideoFile(source)) throw new Error('Keyframes can only be extracted from video files.')
  const width = clampWidth(options.width ?? 768)
  const probed = await probeMedia(source).catch(() => null)
  const durationSeconds = probed?.durationSeconds ?? undefined
  const timestamps = sampleVideoTimestamps(durationSeconds, options.maxFrames ?? 4)
  const scale = `scale='min(${width > 0 ? width : 768},iw)':-2`
  const workDir = path.join(options.cacheDir ?? path.join(os.tmpdir(), 'sky-media-previews'), `kf-${randomUUID()}`)
  const frames: Uint8Array[] = []

  try {
    await mkdir(workDir, { recursive: true })
    for (let i = 0; i < timestamps.length; i++) {
      const target = path.join(workDir, `frame-${i}.jpg`)
      try {
        await runFfmpeg(
          'ffmpeg',
          ['-y', '-ss', String(timestamps[i]), '-i', source, '-frames:v', '1', '-vf', scale, '-q:v', '4', target],
          { describe: `Could not extract frame ${i + 1} from ${path.basename(source)}` },
        )
        const bytes = await readFile(target)
        if (bytes.byteLength > 0) frames.push(new Uint8Array(bytes))
      } catch {
        // Ignore individual seek misses (e.g. truncated tail) and keep frames that succeeded.
      }
    }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }

  if (frames.length === 0) {
    const poster = await getMediaPreviewJpeg(source, { width, cacheDir: options.cacheDir })
    frames.push(poster)
  }

  return {
    frames,
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
  }
}

export interface VisualMediaMetadata {
  kind: 'photo' | 'video' | 'other'
  width?: number
  height?: number
  durationSeconds?: number
}

/** Read lightweight dimensions (photos) or duration (videos) without modifying the file. */
export async function readVisualMediaMetadata(source: string): Promise<VisualMediaMetadata> {
  if (isPhotoFile(source)) {
    try {
      const meta = await sharp(source, { limitInputPixels: 100_000_000 }).metadata()
      const rotated = meta.orientation && meta.orientation >= 5 && meta.orientation <= 8
      const width = rotated ? meta.height : meta.width
      const height = rotated ? meta.width : meta.height
      return { kind: 'photo', ...(width ? { width } : {}), ...(height ? { height } : {}) }
    } catch {
      return { kind: 'photo' }
    }
  }
  if (isVideoFile(source)) {
    try {
      const probed = await probeMedia(source)
      return {
        kind: 'video',
        ...(probed.durationSeconds != null ? { durationSeconds: probed.durationSeconds } : {}),
      }
    } catch {
      return { kind: 'video' }
    }
  }
  return { kind: 'other' }
}
