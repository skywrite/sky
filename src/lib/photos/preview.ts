import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'
import ensureFfmpeg from '#lib/media/ffmpeg/ensureFfmpeg.ts'
import probeMedia from '#lib/media/ffmpeg/probeMedia.ts'
import runFfmpeg from '#lib/media/ffmpeg/runFfmpeg.ts'
import { runExecutable } from '#lib/sys/mod.ts'
import { DIR_SKY_LOCAL } from '#shared/config/roots.ts'
import { isPhotoFile, isVideoFile, needsImageConversion } from './mediaTypes.ts'

const CACHE_VERSION = 'v2'
const DEFAULT_THUMB_WIDTH = 640
const MAX_THUMB_WIDTH = 1600
const MIN_THUMB_WIDTH = 120
const MAX_CONCURRENT_GENERATIONS = 4
const DEFAULT_MEDIA_TIMEOUT_MS = 20_000
const MIN_AUDIBLE_PEAK_DB = -45

/** Maximum video duration (in seconds) eligible for automatic drop description/captioning (5 minutes). */
export const SHORT_VIDEO_MAX_SECONDS = 300

/** Maximum seconds of audio extracted from a short video clip for transcript-assisted description. */
export const SHORT_VIDEO_TRANSCRIPT_MAX_SECONDS = 90

let activeJobs = 0
const waiters: Array<() => void> = []

export async function withConcurrencyLimit<T>(fn: () => Promise<T>): Promise<T> {
  while (activeJobs >= MAX_CONCURRENT_GENERATIONS) {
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
  /** Disposable derivative cache folder; defaults to `DIR_SKY_LOCAL/cache/media-previews` (0700). */
  cacheDir?: string
  /** Target max width in pixels (120..1600, default 640). Pass `0` for full-size JPEG conversion. */
  width?: number
  /** Optional abort signal propagated to ffmpeg/sips subprocesses. */
  signal?: AbortSignal
  /** Optional subprocess timeout in milliseconds (default 20s). */
  timeoutMs?: number
}

/** Private host-local cache directory for generated media thumbnails/conversions. */
export function defaultPreviewCacheDir(): string {
  return path.join(DIR_SKY_LOCAL, 'cache', 'media-previews')
}

async function ensurePrivateCacheDir(explicitDir?: string): Promise<string> {
  if (explicitDir) {
    await mkdir(explicitDir, { recursive: true, mode: 0o700 })
    return explicitDir
  }
  const primary = defaultPreviewCacheDir()
  try {
    await mkdir(primary, { recursive: true, mode: 0o700 })
    return primary
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code !== 'EACCES' && code !== 'EPERM' && code !== 'EROFS') throw err
    const uid = typeof process.getuid === 'function' ? process.getuid() : process.pid
    const fallback = path.join(os.tmpdir(), `sky-media-previews-${uid}`)
    await mkdir(fallback, { recursive: true, mode: 0o700 })
    return fallback
  }
}

function clampWidth(width?: number): number {
  if (width === 0) return 0
  if (typeof width !== 'number' || !Number.isFinite(width)) return DEFAULT_THUMB_WIDTH
  return Math.max(MIN_THUMB_WIDTH, Math.min(MAX_THUMB_WIDTH, Math.round(width)))
}

async function convertViaSips(
  input: string,
  output: string,
  maxDimension?: number,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<void> {
  if (process.platform !== 'darwin') throw new Error('macOS sips is unavailable on this platform.')
  const args = ['-s', 'format', 'jpeg', '-s', 'formatOptions', '88']
  if (maxDimension && maxDimension > 0) args.push('-Z', String(maxDimension))
  args.push(path.resolve(input), '--out', output)
  const result = await runExecutable('sips', args, {
    timeout: options.timeoutMs ?? DEFAULT_MEDIA_TIMEOUT_MS,
    ...(options.signal ? { signal: options.signal } : {}),
  })
  if (!result.success) throw new Error(result.stderr.trim() || 'Could not convert image preview.')
}

/**
 * Decode and re-encode a photo to a fresh, oriented JPEG with ALL metadata (EXIF, GPS, XMP,
 * MakerNotes) stripped — including on macOS HEIC/HEIF files that fall back to `sips`.
 */
export async function convertPhotoToStrippedJpeg(
  source: string,
  options: { width?: number; quality?: number; mozjpeg?: boolean; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<Uint8Array> {
  const width = options.width === undefined ? 1024 : clampWidth(options.width)
  const quality = options.quality ?? 82
  const encodeSharp = async (input: string | Uint8Array): Promise<Uint8Array> => {
    let pipeline = sharp(input, { limitInputPixels: 100_000_000 }).rotate()
    if (width > 0) pipeline = pipeline.resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
    const out = await pipeline.jpeg({ quality, ...(options.mozjpeg ? { mozjpeg: true } : {}) }).toBuffer()
    return new Uint8Array(out)
  }

  try {
    return await encodeSharp(source)
  } catch (sharpErr) {
    if (process.platform === 'darwin' && needsImageConversion(source)) {
      const workDir = await mkdtemp(path.join(os.tmpdir(), 'sky-sips-'))
      try {
        const sipsOut = path.join(workDir, 'converted.jpg')
        await convertViaSips(source, sipsOut, width > 0 ? width : undefined, {
          signal: options.signal,
          timeoutMs: options.timeoutMs,
        })
        // Re-encode through sharp so sips-copied EXIF, GPS, MakerNotes, and orientation are completely stripped.
        return await encodeSharp(sipsOut)
      } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => {})
      }
    }
    throw sharpErr
  }
}

async function generatePhotoPreview(
  source: string,
  partial: string,
  width: number,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<void> {
  const bytes = await convertPhotoToStrippedJpeg(source, {
    width,
    quality: 84,
    mozjpeg: true,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
  })
  await writeFile(partial, bytes, { mode: 0o600 })
}

async function generateVideoPoster(
  source: string,
  partial: string,
  width: number,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<void> {
  const resolvedSource = path.resolve(source)
  const targetWidth = width > 0 ? width : DEFAULT_THUMB_WIDTH
  const scale = `scale='min(${targetWidth},iw)':-2`
  const timeout = options.timeoutMs ?? DEFAULT_MEDIA_TIMEOUT_MS
  const ffmpegOpts = {
    describe: `Could not extract poster frame from ${path.basename(source)}`,
    timeout,
    ...(options.signal ? { signal: options.signal } : {}),
  }
  try {
    await runFfmpeg(
      'ffmpeg',
      [
        '-y',
        '-ss',
        '00:00:00.5',
        '-i',
        resolvedSource,
        '-frames:v',
        '1',
        '-vf',
        scale,
        '-map_metadata',
        '-1',
        '-q:v',
        '4',
        partial,
      ],
      ffmpegOpts,
    )
    if ((await stat(partial)).size > 0) {
      await chmod(partial, 0o600).catch(() => {})
      return
    }
  } catch {
    // Very short clips (<0.5s) fail at 0.5s seek — retry at 0s.
  }
  await runFfmpeg(
    'ffmpeg',
    [
      '-y',
      '-ss',
      '0',
      '-i',
      resolvedSource,
      '-frames:v',
      '1',
      '-vf',
      scale,
      '-map_metadata',
      '-1',
      '-q:v',
      '4',
      partial,
    ],
    ffmpegOpts,
  )
  const info = await stat(partial).catch(() => null)
  if (!info || info.size <= 0) {
    throw new Error(`Could not extract poster frame from ${path.basename(source)}: no image frames produced.`)
  }
  await chmod(partial, 0o600).catch(() => {})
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
  const dir = await ensurePrivateCacheDir(options.cacheDir)
  const cached = path.join(dir, `${key}.jpg`)

  try {
    if ((await stat(cached)).size > 0) return await readFile(cached)
  } catch {
    // Cache miss — generate below.
  }

  let job = inFlight.get(cached)
  if (!job) {
    const createdJob = withConcurrencyLimit(async () => {
      const partial = path.join(dir, `${key}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.partial.jpg`)
      try {
        if (isPhoto) await generatePhotoPreview(source, partial, width, options)
        else await generateVideoPoster(source, partial, width, options)
        await rename(partial, cached)
      } finally {
        await rm(partial, { force: true }).catch(() => {})
      }
      return cached
    }).finally(() => {
      if (inFlight.get(cached) === createdJob) inFlight.delete(cached)
    })
    job = createdJob
    inFlight.set(cached, createdJob)
  }

  const finalPath = await job
  return await readFile(finalPath)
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
  hasAudio?: boolean
}

/**
 * Extract 1–4 representative JPEG keyframes (stripped of container metadata) across a video clip
 * so vision models can describe the action cleanly. Falls back to a single poster frame if probing
 * or multi-seek extraction fails.
 */
export async function extractVideoKeyframesJpeg(
  source: string,
  options: { maxFrames?: number; width?: number; cacheDir?: string; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<VideoKeyframesResult> {
  if (!isVideoFile(source)) throw new Error('Keyframes can only be extracted from video files.')
  const width = clampWidth(options.width ?? 768)
  const timeout = options.timeoutMs ?? DEFAULT_MEDIA_TIMEOUT_MS
  const resolvedSource = path.resolve(source)

  return await withConcurrencyLimit(async () => {
    const probed = await probeMedia(resolvedSource, { timeout, signal: options.signal }).catch(() => null)
    if (probed && !probed.hasVideo) {
      throw new Error(`No video track found in ${path.basename(source)}.`)
    }
    const durationSeconds = probed?.durationSeconds ?? undefined
    const hasAudio = probed?.hasAudio
    const timestamps = sampleVideoTimestamps(durationSeconds, options.maxFrames ?? 4)
    const scale = `scale='min(${width > 0 ? width : 768},iw)':-2`
    const workDir = await mkdtemp(path.join(os.tmpdir(), 'sky-media-kf-'))
    const frames: Uint8Array[] = []

    try {
      for (let i = 0; i < timestamps.length; i++) {
        options.signal?.throwIfAborted()
        const target = path.join(workDir, `frame-${i}.jpg`)
        try {
          await runFfmpeg(
            'ffmpeg',
            [
              '-y',
              '-ss',
              String(timestamps[i]),
              '-i',
              resolvedSource,
              '-frames:v',
              '1',
              '-vf',
              scale,
              '-map_metadata',
              '-1',
              '-q:v',
              '4',
              target,
            ],
            {
              describe: `Could not extract frame ${i + 1} from ${path.basename(source)}`,
              timeout,
              ...(options.signal ? { signal: options.signal } : {}),
            },
          )
          const bytes = await readFile(target)
          if (bytes.byteLength > 0) frames.push(new Uint8Array(bytes))
        } catch (err) {
          if (options.signal?.aborted) throw err
          // Ignore individual seek misses (e.g. truncated tail) and keep frames that succeeded.
        }
      }
      if (frames.length === 0) {
        const posterTarget = path.join(workDir, 'poster.jpg')
        await generateVideoPoster(resolvedSource, posterTarget, width, {
          signal: options.signal,
          timeoutMs: timeout,
        })
        frames.push(new Uint8Array(await readFile(posterTarget)))
      }
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {})
    }

    return {
      frames,
      ...(durationSeconds !== undefined ? { durationSeconds } : {}),
      ...(hasAudio !== undefined ? { hasAudio } : {}),
    }
  })
}

export interface VideoAudioExcerpt {
  audio: Uint8Array
  fileName: string
  peakDb?: number
}

/** Parse `max_volume: -14.2 dB` emitted by ffmpeg's `volumedetect` filter. */
export function parsePeakVolumeDb(stderr: string): number | null {
  const match = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i.exec(stderr)
  if (!match?.[1]) return null
  const value = Number(match[1])
  return Number.isFinite(value) ? value : null
}

/**
 * Extract a compact mono 16 kHz MP3 audio excerpt (up to `maxSeconds`, default 90s) from a video clip
 * for transcript-assisted description. Returns `null` when the clip is silent/muted or audio cannot be read.
 */
export async function extractVideoAudioExcerpt(
  source: string,
  options: { maxSeconds?: number; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<VideoAudioExcerpt | null> {
  if (!isVideoFile(source)) return null
  const maxSeconds = Math.max(
    1,
    Math.min(SHORT_VIDEO_MAX_SECONDS, Math.round(options.maxSeconds ?? SHORT_VIDEO_TRANSCRIPT_MAX_SECONDS)),
  )
  const timeout = options.timeoutMs ?? 15_000
  const resolvedSource = path.resolve(source)

  return await withConcurrencyLimit(async () => {
    try {
      await ensureFfmpeg('ffmpeg')
    } catch {
      return null
    }
    const workDir = await mkdtemp(path.join(os.tmpdir(), 'sky-media-audio-'))
    const outPath = path.join(workDir, 'clip.mp3')
    try {
      const result = await runExecutable(
        'ffmpeg',
        [
          '-hide_banner',
          '-nostats',
          '-v',
          'info',
          '-y',
          '-i',
          resolvedSource,
          '-vn',
          '-t',
          String(maxSeconds),
          '-ac',
          '1',
          '-ar',
          '16000',
          '-b:a',
          '32k',
          '-af',
          'volumedetect',
          '-map_metadata',
          '-1',
          outPath,
        ],
        {
          timeout,
          ...(options.signal ? { signal: options.signal } : {}),
        },
      )
      if (!result.success) return null
      const peakDb = parsePeakVolumeDb(result.stderr)
      if (peakDb !== null && peakDb < MIN_AUDIBLE_PEAK_DB) return null
      const bytes = await readFile(outPath).catch(() => null)
      if (!bytes || bytes.byteLength === 0) return null
      return {
        audio: new Uint8Array(bytes),
        fileName: 'clip.mp3',
        ...(peakDb !== null ? { peakDb } : {}),
      }
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {})
    }
  })
}

export interface VisualMediaMetadata {
  kind: 'photo' | 'video' | 'other'
  width?: number
  height?: number
  durationSeconds?: number
  hasVideo?: boolean
  hasAudio?: boolean
}

/** Read lightweight dimensions (photos) or duration/tracks (videos) without modifying the file. */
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
      const probed = await probeMedia(source, { timeout: 15_000 })
      return {
        kind: 'video',
        hasVideo: probed.hasVideo,
        hasAudio: probed.hasAudio,
        ...(probed.durationSeconds != null ? { durationSeconds: probed.durationSeconds } : {}),
      }
    } catch {
      return { kind: 'video' }
    }
  }
  return { kind: 'other' }
}
