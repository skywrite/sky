import { assert, test } from '#test'
import { resolveStandardEmoji } from './standard.ts'

test('standard Slack emoji shortcodes and common aliases resolve to Unicode', () => {
  assert({
    given: 'canonical Slack shortcodes, case variations, and common aliases',
    should: 'resolve each to its expected Unicode emoji',
    actual: {
      wave: resolveStandardEmoji('wave')?.unicode,
      thumbsup: resolveStandardEmoji('thumbsup')?.unicode,
      plusOne: resolveStandardEmoji('+1')?.unicode,
      minusOne: resolveStandardEmoji('-1')?.unicode,
      check: resolveStandardEmoji('white_check_mark')?.unicode,
      tadaUpper: resolveStandardEmoji('TADA')?.unicode,
      melting: resolveStandardEmoji('melting_face')?.unicode,
      heartHands: resolveStandardEmoji('heart_hands')?.unicode,
      rofl: resolveStandardEmoji('rofl')?.unicode,
      flagUs: resolveStandardEmoji('flag-us')?.unicode,
      unknown: resolveStandardEmoji('not_a_real_shortcode'),
    },
    expected: {
      wave: '👋',
      thumbsup: '👍',
      plusOne: '👍',
      minusOne: '👎',
      check: '✅',
      tadaUpper: '🎉',
      melting: '🫠',
      heartHands: '🫶',
      rofl: '🤣',
      flagUs: '🇺🇸',
      unknown: null,
    },
  })
})

test('skin-tone modifiers fold into modifiable emojis and stay separate for others', () => {
  assert({
    given: 'single-tone, ZWJ-gendered, dual-tone, and non-modifiable emojis with trailing skin tones',
    should: 'report exact usedSkinTones count and emit the combined Unicode sequence',
    actual: {
      waveTone3: resolveStandardEmoji('wave', ['3']),
      shrugTone4: resolveStandardEmoji('woman-shrugging', ['4']),
      handshakeDual: resolveStandardEmoji('handshake', ['2', '5']),
      rocketTone3: resolveStandardEmoji('rocket', ['3']),
    },
    expected: {
      waveTone3: { unicode: '👋🏼', usedSkinTones: 1 },
      shrugTone4: { unicode: '🤷🏽‍♀️', usedSkinTones: 1 },
      handshakeDual: { unicode: '🫱🏻‍🫲🏾', usedSkinTones: 2 },
      rocketTone3: { unicode: '🚀', usedSkinTones: 0 },
    },
  })
})
