import { generateSpeech } from 'ai'
import { gemini } from '#shared/ai/llm/geminiProvider.ts'
import { currentUsageSource, logAIUsage } from '#shared/ai/usageLog.ts'
import { loadSkyConfig } from '#shared/config/loader.ts'
import {
  DEFAULT_PODCAST_VOICES,
  type PodcastHost,
  type PodcastVoice,
  resolvePodcastVoices,
} from '#universal/ai/podcastVoices.ts'
import { PODCAST_MODEL } from '#universal/ai/speech.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { PodcastTurn } from './script.ts'
import { type Pcm, readWav, writeWav } from './wav.ts'

export { PODCAST_MODEL }

/**
 * The default hosts' voices, by the names Google gives them. They were picked by ear, side by side
 * with other pairs, and can be overridden under Settings › AI › Speech & audio › Podcasts.
 */
export const PODCAST_VOICES: Readonly<Record<PodcastHost, PodcastVoice>> = DEFAULT_PODCAST_VOICES

/** One short line every single-voice sample reads, so voices can be compared side by side. */
export const PODCAST_VOICE_SAMPLE_LINE =
  "Good morning — let's walk through what moved forward this week, and what still needs a decision."

/** A short two-host exchange so the selected pair can be auditioned together. */
export const PODCAST_PAIR_SAMPLE_TURNS: readonly PodcastTurn[] = [
  { host: 'A', text: 'So, what actually stood out when you looked over the week?' },
  { host: 'B', text: 'Honestly, less than I expected — the big move was clearing out the noise early.' },
]

export type PodcastSampleRequest =
  | { kind: 'voice'; voice: PodcastVoice }
  | { kind: 'pair'; voices: Record<PodcastHost, PodcastVoice> }

/** Voices one part of a script: both hosts in a single recording, as 16-bit sound. */
export type SpeakPart = (
  turns: readonly PodcastTurn[],
  signal?: AbortSignal,
  voices?: Readonly<Record<PodcastHost, PodcastVoice>>,
) => Promise<Pcm>

const fields = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
const tokens = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

function recordUsageAndCheckEnd(
  result: Awaited<ReturnType<typeof generateSpeech>>,
  source: string = currentUsageSource(),
): void {
  // The speech call reports its counts only in the raw answer, so the usage log is told from there.
  const answer = fields(result.responses.at(-1)?.body)
  const usage = fields(answer.usageMetadata)
  if (usage.promptTokenCount !== undefined || usage.candidatesTokenCount !== undefined) {
    void logAIUsage({
      ts: ZonedDateTime.now().toString(),
      source,
      provider: 'gemini',
      model: PODCAST_MODEL,
      input: tokens(usage.promptTokenCount),
      cacheRead: 0,
      cacheWrite: 0,
      output: tokens(usage.candidatesTokenCount),
    })
  }

  // A recording the model ended for any reason but reaching the end is not an episode: without this,
  // one cut off by a length limit or a filter would pass as a short recording that finished.
  const [candidate] = Array.isArray(answer.candidates) ? answer.candidates : []
  const ended = fields(candidate).finishReason
  if (typeof ended === 'string' && ended !== 'STOP') {
    throw new Error(
      ended === 'MAX_TOKENS'
        ? 'the recording ran past what one part can hold and was cut short'
        : `Google stopped the recording early (${ended})`,
    )
  }
}

/** The configured host voices, read fresh from ~/.sky/config.jsonc. */
export function preferredPodcastVoices(): Record<PodcastHost, PodcastVoice> {
  return resolvePodcastVoices(loadSkyConfig().podcast?.voices)
}

/**
 * One request to Google for one part. The two voices are recorded together, which is what lets a
 * host laugh at the other's line or come in quickly; a part recorded line by line would lose that.
 */
export const speakPart: SpeakPart = async (turns, signal, voices = preferredPodcastVoices()) => {
  const result = await generateSpeech({
    model: gemini().speech(PODCAST_MODEL),
    // The turns are the whole input: the model reads no top-level text when they are given.
    text: '',
    outputFormat: 'wav',
    abortSignal: signal,
    providerOptions: {
      google: {
        turns: turns.map((turn) => ({
          text: turn.text,
          speechMetadata: { speaker: turn.host, ...(turn.style ? { style: turn.style } : {}) },
        })),
        multiSpeakerVoiceConfig: {
          speakerVoiceConfigs: (['A', 'B'] as const).map((host) => ({
            speaker: host,
            voiceConfig: { prebuiltVoiceConfig: { voiceName: voices[host] } },
          })),
        },
      },
    },
  })

  recordUsageAndCheckEnd(result)
  return readWav(result.audio.uint8Array)
}

/** Synthesize a single Google voice reading the standard sample line, returned as a clean WAV. */
export async function speakVoiceSample(voice: PodcastVoice, signal?: AbortSignal): Promise<Uint8Array> {
  const result = await generateSpeech({
    model: gemini().speech(PODCAST_MODEL),
    voice,
    text: PODCAST_VOICE_SAMPLE_LINE,
    outputFormat: 'wav',
    abortSignal: signal,
  })
  recordUsageAndCheckEnd(result, 'settings:podcast-sample')
  return writeWav(readWav(result.audio.uint8Array))
}

/** Synthesize a short two-host sample exchange with the chosen Host A and Host B voices. */
export async function speakPairSample(
  voices: Readonly<Record<PodcastHost, PodcastVoice>>,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const result = await generateSpeech({
    model: gemini().speech(PODCAST_MODEL),
    text: '',
    outputFormat: 'wav',
    abortSignal: signal,
    providerOptions: {
      google: {
        turns: PODCAST_PAIR_SAMPLE_TURNS.map((turn) => ({
          text: turn.text,
          speechMetadata: { speaker: turn.host },
        })),
        multiSpeakerVoiceConfig: {
          speakerVoiceConfigs: (['A', 'B'] as const).map((host) => ({
            speaker: host,
            voiceConfig: { prebuiltVoiceConfig: { voiceName: voices[host] } },
          })),
        },
      },
    },
  })
  recordUsageAndCheckEnd(result, 'settings:podcast-sample')
  return writeWav(readWav(result.audio.uint8Array))
}

/** Synthesize either a single voice sample or a two-host conversation sample as WAV bytes. */
export function speakSample(request: PodcastSampleRequest, signal?: AbortSignal): Promise<Uint8Array> {
  return request.kind === 'voice' ? speakVoiceSample(request.voice, signal) : speakPairSample(request.voices, signal)
}
