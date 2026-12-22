/**
 * Standard Slack Unicode emoji shortcodes, backed by `emoji-datasource`
 * (Slack's canonical shortcode table, Unicode 16.0) plus common Slack/Markdown
 * aliases. Supports single and dual `:skin-tone-2:`..`:skin-tone-6:` modifiers
 * using exact Fitzpatrick/ZWJ variations from the dataset.
 */

import rawEmojiData from 'emoji-datasource/emoji.json' with { type: 'json' }

interface RawSkinVariation {
  unified: string
}

interface RawEmojiEntry {
  unified: string
  short_name: string
  short_names: string[]
  skin_variations?: Record<string, RawSkinVariation>
}

interface StandardEmojiEntry {
  unicode: string
  skins?: Record<string, string>
}

/** Slack `:skin-tone-N:` digit → Unicode Fitzpatrick modifier hex code. */
export const SKIN_TONE_HEX: Record<string, string> = {
  '2': '1F3FB',
  '3': '1F3FC',
  '4': '1F3FD',
  '5': '1F3FE',
  '6': '1F3FF',
}

/** Common Slack and Markdown aliases mapped to canonical `emoji-datasource` shortcodes. */
const STANDARD_ALIASES: Record<string, string> = {
  rofl: 'rolling_on_the_floor_laughing',
  simple_smile: 'slightly_smiling_face',
  facepalm: 'face_palm',
  hugs: 'hugging_face',
  mind_blown: 'exploding_head',
  unicorn: 'unicorn_face',
  megaphone: 'mega',
  bandaid: 'adhesive_bandage',
  thumbs_up: 'thumbsup',
  thumbs_down: 'thumbsdown',
  check: 'white_check_mark',
  check_mark: 'heavy_check_mark',
  check_mark_button: 'white_check_mark',
  party: 'partying_face',
  party_popper: 'tada',
  laugh: 'laughing',
  grinning_face: 'grinning',
  red_heart: 'heart',
  smiling_face: 'relaxed',
  smiling_face_with_hearts: 'smiling_face_with_3_hearts',
  clapping_hands: 'clap',
  waving_hand: 'wave',
  raising_hands: 'raised_hands',
  pause: 'double_vertical_bar',
  play: 'arrow_forward',
  light_bulb: 'bulb',
  school_bus: 'bus',
  chart_increasing: 'chart_with_upwards_trend',
}

function unifiedToUnicode(unified: string): string {
  return unified
    .split('-')
    .map((hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .join('')
}

let standardIndex: Map<string, StandardEmojiEntry> | null = null

function getStandardIndex(): Map<string, StandardEmojiEntry> {
  if (standardIndex) return standardIndex
  const map = new Map<string, StandardEmojiEntry>()
  for (const raw of rawEmojiData as RawEmojiEntry[]) {
    const unicode = unifiedToUnicode(raw.unified)
    let skins: Record<string, string> | undefined
    if (raw.skin_variations) {
      skins = {}
      for (const [key, variation] of Object.entries(raw.skin_variations)) {
        skins[key.toUpperCase()] = unifiedToUnicode(variation.unified)
      }
    }
    const entry: StandardEmojiEntry = skins ? { unicode, skins } : { unicode }
    for (const shortName of raw.short_names) {
      map.set(shortName.toLowerCase(), entry)
    }
  }
  for (const [alias, target] of Object.entries(STANDARD_ALIASES)) {
    if (!map.has(alias)) {
      const entry = map.get(target)
      if (entry) map.set(alias, entry)
    }
  }
  standardIndex = map
  return map
}

export interface StandardEmojiMatch {
  unicode: string
  /** How many trailing `:skin-tone-N:` tokens were folded into `unicode` (0, 1, or 2). */
  usedSkinTones: 0 | 1 | 2
}

/**
 * Resolve a standard Slack shortcode (case-insensitive) with optional trailing
 * skin-tone digits (`'2'`..`'6'`). Returns null when the shortcode is not a
 * standard Unicode emoji.
 */
export function resolveStandardEmoji(name: string, skinTones?: readonly string[]): StandardEmojiMatch | null {
  const entry = getStandardIndex().get(name.toLowerCase())
  if (!entry) return null

  if (entry.skins && skinTones && skinTones.length > 0) {
    if (skinTones.length >= 2) {
      const first = SKIN_TONE_HEX[skinTones[0]!]
      const second = SKIN_TONE_HEX[skinTones[1]!]
      if (first && second) {
        const dual = entry.skins[`${first}-${second}`]
        if (dual) return { unicode: dual, usedSkinTones: 2 }
      }
    }
    const first = SKIN_TONE_HEX[skinTones[0]!]
    if (first) {
      const single = entry.skins[first]
      if (single) return { unicode: single, usedSkinTones: 1 }
    }
  }

  return { unicode: entry.unicode, usedSkinTones: 0 }
}
