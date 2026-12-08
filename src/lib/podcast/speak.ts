import { generateSpeech } from 'ai'
import { gemini } from '#shared/ai/llm/geminiProvider.ts'
import { currentUsageSource, logAIUsage } from '#shared/ai/usageLog.ts'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { PodcastHost, PodcastTurn } from './script.ts'
import { type Pcm, readWav } from './wav.ts'

/** Google's speech model that voices a whole two-person exchange in one request. */
export const PODCAST_MODEL = 'gemini-3.8-flash-tts'

/**
 * The hosts' voices, by the names Google gives them. They were picked by ear, side by side with
 * other pairs. A different voice is a different host, so changing one is the owner's call and
 * never a tuning step.
 */
export const PODCAST_VOICES: Record<PodcastHost, string> = { A: 'Aoede', B: 'Zubenelgenubi' }

/** Voices one part of a script: both hosts in a single recording, as 16-bit sound. */
export type SpeakPart = (turns: readonly PodcastTurn[], signal?: AbortSignal) => Promise<Pcm>

const fields = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
const tokens = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

/**
 * One request to Google for one part. The two voices are recorded together, which is what lets a
 * host laugh at the other's line or come in quickly; a part recorded line by line would lose that.
 */
export const speakPart: SpeakPart = async (turns, signal) => {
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
            voiceConfig: { prebuiltVoiceConfig: { voiceName: PODCAST_VOICES[host] } },
          })),
        },
      },
    },
  })

  // The speech call reports its counts only in the raw answer, so the usage log is told from there.
  const answer = fields(result.responses.at(-1)?.body)
  const usage = fields(answer.usageMetadata)
  if (usage.promptTokenCount !== undefined || usage.candidatesTokenCount !== undefined) {
    void logAIUsage({
      ts: ZonedDateTime.now().toString(),
      source: currentUsageSource(),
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
  return readWav(result.audio.uint8Array)
}
