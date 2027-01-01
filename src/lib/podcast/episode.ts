import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { runExecutable } from '#lib/sys/mod.ts'
import type { PodcastHost, PodcastVoice } from '#universal/ai/podcastVoices.ts'
import type { PodcastScript } from './script.ts'
import { preferredPodcastVoices, type SpeakPart, speakPart } from './speak.ts'
import { joinPcm, type Pcm, secondsOf, writeWav } from './wav.ts'

/** A named stretch of an episode, and the second it starts at. */
export interface EpisodePart {
  title: string
  start: number
}

export interface PodcastEpisode {
  /** The audio file */
  path: string
  /** How long it runs, in seconds */
  seconds: number
  /** The parts in order; empty for an episode recorded as one piece */
  parts: EpisodePart[]
}

/** Makes a smaller copy of a WAV at `target`; false when it could not, and the WAV is kept as the episode. */
export type Compress = (wav: string, target: string, signal?: AbortSignal) => Promise<boolean>

export interface MakePodcastOptions {
  /** The folder the episode is saved in */
  dir: string
  /** The file's name without its extension */
  stem: string
  /** Host voices for this episode; unset reads the saved preference once before recording */
  voices?: Readonly<Record<PodcastHost, PodcastVoice>>
  speak?: SpeakPart
  compress?: Compress
  signal?: AbortSignal
  /** Told as each part's recording comes back */
  onPart?: (done: number, total: number) => void
}

/** Parts recorded at once: enough to finish a long episode soon, few enough to stay inside Google's rate limits. */
const AT_ONCE = 3

/** The breath between two parts. Each recording already ends on a short quiet, so this reads as a change of subject. */
const GAP_SECONDS = 0.5

/** Speech at 64 kbit/s is a twelfth the size of the recording and sounds the same. */
const BIT_RATE = '64000'

/**
 * The Mac's own converter, so an episode needs nothing installed. Anywhere else, or when it fails,
 * the recording is kept as it came.
 */
export const compressToM4a: Compress = async (wav, target, signal) => {
  if (process.platform !== 'darwin') return false
  const run = await runExecutable('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', BIT_RATE, wav, target], {
    signal,
    timeout: 5 * 60_000,
  })
  return run.success
}

/** Claim a name no file has, by creating it: `stem.ext`, then `stem-2.ext`. Nothing already there is replaced. */
async function claim(dir: string, stem: string, extension: string, content: Uint8Array): Promise<string> {
  for (let suffix = 1; ; suffix++) {
    const file = path.join(dir, `${stem}${suffix === 1 ? '' : `-${suffix}`}${extension}`)
    try {
      await writeFile(file, content, { flag: 'wx' })
      return file
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

/** Record every part, a few at a time, in the script's order. The first failure stops the rest. */
async function recordParts(script: PodcastScript, options: MakePodcastOptions): Promise<Pcm[]> {
  // Resolve the host pair once for the whole episode so every part uses the same two voices.
  const voices = options.voices ?? (options.speak ? undefined : preferredPodcastVoices())
  const speak: SpeakPart = options.speak ?? ((turns, signal) => speakPart(turns, signal, voices))
  const stop = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal
  const total = script.parts.length
  const recorded: Pcm[] = []
  let failure: Error | undefined
  let next = 0
  let done = 0
  const work = async () => {
    while (next < total && !failure && !signal.aborted) {
      const index = next++
      const part = script.parts[index]!
      try {
        recorded[index] = await speak(part.turns, signal, voices)
      } catch (error) {
        // The first part to fail is the one to report: the others in flight only stopped because
        // of it. A Stop from the person is no part's failure.
        if (!failure && !options.signal?.aborted) {
          const which =
            total === 1 ? 'The episode' : `Part ${index + 1} of ${total}${part.title ? ` ("${part.title}")` : ''}`
          failure = new Error(`${which} could not be recorded: ${(error as Error).message}`, { cause: error })
        }
        stop.abort()
        return
      }
      options.onPart?.(++done, total)
    }
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, total) }, work))
  options.signal?.throwIfAborted()
  if (failure) throw failure
  return recorded
}

/**
 * Record a script and save it as one audio file. Each part is its own recording, so the parts'
 * start times are exact and a long script is not held to one recording's length; the parts are
 * joined with a short quiet between them. An existing file is never replaced.
 */
export async function makePodcast(script: PodcastScript, options: MakePodcastOptions): Promise<PodcastEpisode> {
  const recorded = await recordParts(script, options)
  const { pcm, starts } = joinPcm(recorded, GAP_SECONDS)
  const wav = writeWav(pcm)
  const episode = {
    seconds: Math.round(secondsOf(pcm) * 10) / 10,
    parts:
      script.parts.length > 1
        ? script.parts.map((part, index) => ({ title: part.title, start: Math.round(starts[index]! * 10) / 10 }))
        : [],
  }

  await mkdir(options.dir, { recursive: true })
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'sky-podcast-'))
  try {
    const source = path.join(scratch, 'episode.wav')
    await writeFile(source, wav)
    const target = await claim(options.dir, options.stem, '.m4a', new Uint8Array())
    let compressed = false
    try {
      compressed = await (options.compress ?? compressToM4a)(source, target, options.signal)
    } finally {
      // The claimed name held nothing of the person's: it goes when no episode was written to it.
      if (!compressed) await rm(target, { force: true })
    }
    options.signal?.throwIfAborted()
    if (compressed) return { path: target, ...episode }
    return { path: await claim(options.dir, options.stem, '.wav', wav), ...episode }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
