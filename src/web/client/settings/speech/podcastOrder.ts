import type { PodcastVoiceInfo } from '#universal/ai/podcastVoices.ts'

export const PREVIEW_VOICE_COUNT = 5

/**
 * Returns the voices to display for one gender group.
 * When collapsed, currently assigned host voices from this group always stay visible at the front
 * without duplicating entries.
 */
export function visibleVoices(
  voices: readonly PodcastVoiceInfo[],
  selected: readonly string[],
  expanded: boolean,
  previewCount = PREVIEW_VOICE_COUNT,
): readonly PodcastVoiceInfo[] {
  if (expanded || voices.length <= previewCount) return voices
  const picked = new Set(selected)
  const active = voices.filter((voice) => picked.has(voice.name))
  const rest = voices.filter((voice) => !picked.has(voice.name))
  return [...active, ...rest].slice(0, Math.max(previewCount, active.length))
}
