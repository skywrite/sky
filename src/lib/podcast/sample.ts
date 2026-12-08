import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import {
  PODCAST_MODEL,
  PODCAST_PAIR_SAMPLE_TURNS,
  PODCAST_VOICE_SAMPLE_LINE,
  type PodcastSampleRequest,
  speakSample,
} from './speak.ts'

export type SynthesizeSample = (request: PodcastSampleRequest, signal?: AbortSignal) => Promise<Uint8Array>

const inFlight = new Map<string, Promise<Uint8Array>>()
let draftCounter = 0

/** Stable cache key covering the model, voice(s), and exact sample text. */
export function sampleCacheKey(request: PodcastSampleRequest): string {
  const payload =
    request.kind === 'voice'
      ? `voice\n${PODCAST_MODEL}\n${request.voice}\n${PODCAST_VOICE_SAMPLE_LINE}`
      : `pair\n${PODCAST_MODEL}\n${request.voices.A}\n${request.voices.B}\n${PODCAST_PAIR_SAMPLE_TURNS.map((t) => `${t.host}:${t.text}`).join('\n')}`
  return createHash('sha256').update(payload).digest('hex').slice(0, 40)
}

/**
 * Returns a cached WAV sample from `cacheDir`, or synthesizes it once and stores it atomically.
 * Cache files live under Sky's disposable state directory, never inside the notebook.
 */
export async function podcastSampleWav(
  request: PodcastSampleRequest,
  cacheDir: string,
  synthesize: SynthesizeSample = speakSample,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  signal?.throwIfAborted()
  const key = sampleCacheKey(request)
  const file = path.join(cacheDir, `${key}.wav`)
  try {
    return new Uint8Array(await readFile(file))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  const waitFor = (promise: Promise<Uint8Array>): Promise<Uint8Array> => {
    if (!signal) return promise
    return new Promise<Uint8Array>((resolve, reject) => {
      const onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
      promise.then(
        (bytes) => {
          signal.removeEventListener('abort', onAbort)
          resolve(bytes)
        },
        (error) => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        },
      )
    })
  }

  const cacheKey = `${cacheDir}\0${key}`
  const existing = inFlight.get(cacheKey)
  if (existing) return waitFor(existing)

  const run = (async () => {
    const bytes = await synthesize(request)
    await mkdir(cacheDir, { recursive: true })
    const draft = path.join(cacheDir, `${key}.${process.pid}.${++draftCounter}.tmp.wav`)
    try {
      await writeFile(draft, bytes)
      await rename(draft, file)
    } catch {
      // Cache write failure should not block playing the already-synthesized sample.
    } finally {
      await rm(draft, { force: true }).catch(() => {})
    }
    return bytes
  })()

  inFlight.set(cacheKey, run)
  void run.finally(() => inFlight.delete(cacheKey))
  return waitFor(run)
}
