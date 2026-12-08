/**
 * Google Gemini TTS built-in studio voices available for podcast hosts.
 * Shared across podcast synthesis, config loading, and Speech & audio settings.
 */

/** The two hosts. `A` asks; `B` knows the material and answers. */
export type PodcastHost = 'A' | 'B'

export type PodcastVoiceGender = 'female' | 'male'

export interface PodcastVoiceInfo {
  readonly name: PodcastVoice
  readonly gender: PodcastVoiceGender
  /** Google's baseline delivery character for this voice */
  readonly style: string
}

/**
 * The 14 female prebuilt voices in Google's Gemini TTS library.
 * Featured defaults come first; the rest follow in alphabetical order.
 */
export const PODCAST_VOICES_FEMALE = [
  { name: 'Aoede', gender: 'female', style: 'Breezy' },
  { name: 'Kore', gender: 'female', style: 'Firm' },
  { name: 'Zephyr', gender: 'female', style: 'Bright' },
  { name: 'Sulafat', gender: 'female', style: 'Warm' },
  { name: 'Leda', gender: 'female', style: 'Youthful' },
  { name: 'Achernar', gender: 'female', style: 'Soft' },
  { name: 'Autonoe', gender: 'female', style: 'Bright' },
  { name: 'Callirrhoe', gender: 'female', style: 'Easy-going' },
  { name: 'Despina', gender: 'female', style: 'Smooth' },
  { name: 'Erinome', gender: 'female', style: 'Clear' },
  { name: 'Gacrux', gender: 'female', style: 'Mature' },
  { name: 'Laomedeia', gender: 'female', style: 'Upbeat' },
  { name: 'Pulcherrima', gender: 'female', style: 'Forward' },
  { name: 'Vindemiatrix', gender: 'female', style: 'Gentle' },
] as const

/**
 * The 16 male prebuilt voices in Google's Gemini TTS library.
 * Featured defaults come first; the rest follow in alphabetical order.
 */
export const PODCAST_VOICES_MALE = [
  { name: 'Zubenelgenubi', gender: 'male', style: 'Casual' },
  { name: 'Puck', gender: 'male', style: 'Upbeat' },
  { name: 'Charon', gender: 'male', style: 'Informative' },
  { name: 'Fenrir', gender: 'male', style: 'Excitable' },
  { name: 'Orus', gender: 'male', style: 'Firm' },
  { name: 'Achird', gender: 'male', style: 'Friendly' },
  { name: 'Algenib', gender: 'male', style: 'Gravelly' },
  { name: 'Algieba', gender: 'male', style: 'Smooth' },
  { name: 'Alnilam', gender: 'male', style: 'Firm' },
  { name: 'Enceladus', gender: 'male', style: 'Breathy' },
  { name: 'Iapetus', gender: 'male', style: 'Clear' },
  { name: 'Rasalgethi', gender: 'male', style: 'Informative' },
  { name: 'Sadachbia', gender: 'male', style: 'Lively' },
  { name: 'Sadaltager', gender: 'male', style: 'Knowledgeable' },
  { name: 'Schedar', gender: 'male', style: 'Even' },
  { name: 'Umbriel', gender: 'male', style: 'Easy-going' },
] as const

export const PODCAST_VOICE_CATALOG = [...PODCAST_VOICES_FEMALE, ...PODCAST_VOICES_MALE] as const

export type PodcastVoice = (typeof PODCAST_VOICE_CATALOG)[number]['name']

export const PODCAST_VOICE_GROUPS: Readonly<Record<PodcastVoiceGender, readonly PodcastVoiceInfo[]>> = {
  female: PODCAST_VOICES_FEMALE,
  male: PODCAST_VOICES_MALE,
}

/**
 * Default host voices, originally chosen by ear side by side with other pairs.
 * Users can override either host in Settings › AI › Speech & audio › Podcasts.
 */
export const DEFAULT_PODCAST_VOICES: Readonly<Record<PodcastHost, PodcastVoice>> = {
  A: 'Aoede',
  B: 'Zubenelgenubi',
}

export interface PodcastSettings {
  model: string
  configured: boolean
  voices: Record<PodcastHost, PodcastVoice>
  groups: Readonly<Record<PodcastVoiceGender, readonly PodcastVoiceInfo[]>>
}

const VOICE_BY_NAME: ReadonlyMap<string, PodcastVoiceInfo> = new Map(
  PODCAST_VOICE_CATALOG.map((voice) => [voice.name, voice]),
)

export function isPodcastVoice(value: unknown): value is PodcastVoice {
  return typeof value === 'string' && VOICE_BY_NAME.has(value)
}

export function podcastVoiceInfo(name: string): PodcastVoiceInfo | undefined {
  return VOICE_BY_NAME.get(name)
}

export function resolvePodcastVoices(
  configured?: Partial<Record<PodcastHost, unknown>>,
): Record<PodcastHost, PodcastVoice> {
  return {
    A: isPodcastVoice(configured?.A) ? configured.A : DEFAULT_PODCAST_VOICES.A,
    B: isPodcastVoice(configured?.B) ? configured.B : DEFAULT_PODCAST_VOICES.B,
  }
}
