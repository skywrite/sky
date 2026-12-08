import { assert, test } from '#test'
import {
  DEFAULT_PODCAST_VOICES,
  isPodcastVoice,
  PODCAST_VOICE_CATALOG,
  PODCAST_VOICE_GROUPS,
  podcastVoiceInfo,
  resolvePodcastVoices,
} from './podcastVoices.ts'

test('podcast voice catalog has all 30 distinct female and male Gemini voices', () => {
  const names = PODCAST_VOICE_CATALOG.map((voice) => voice.name)
  assert({
    given: 'the built-in Google TTS voice catalog',
    should: 'list 14 female and 16 male voices with unique names and valid defaults',
    actual: [
      PODCAST_VOICE_GROUPS.female.length,
      PODCAST_VOICE_GROUPS.male.length,
      new Set(names).size,
      podcastVoiceInfo(DEFAULT_PODCAST_VOICES.A)?.gender,
      podcastVoiceInfo(DEFAULT_PODCAST_VOICES.B)?.gender,
    ],
    expected: [14, 16, 30, 'female', 'male'],
  })
})

test('resolvePodcastVoices accepts valid voices and falls back to defaults for invalid input', () => {
  assert({
    given: 'missing, partial, valid, and unknown voice overrides',
    should: 'keep valid names and fall back to Aoede and Zubenelgenubi otherwise',
    actual: [
      resolvePodcastVoices(),
      resolvePodcastVoices({ A: 'Kore' }),
      resolvePodcastVoices({ A: 'Puck', B: 'Sulafat' }),
      resolvePodcastVoices({ A: 'Unknown', B: 42 }),
      isPodcastVoice('Aoede'),
      isPodcastVoice('aoede'),
      isPodcastVoice('Unknown'),
    ],
    expected: [
      { A: 'Aoede', B: 'Zubenelgenubi' },
      { A: 'Kore', B: 'Zubenelgenubi' },
      { A: 'Puck', B: 'Sulafat' },
      { A: 'Aoede', B: 'Zubenelgenubi' },
      true,
      false,
      false,
    ],
  })
})
