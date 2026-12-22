import { Marked } from 'marked'
import { assert, test } from '#test'
import { replaceStandardEmojiInText, slackEmojiExtension } from './markdown.ts'
import { createSlackEmojiStore, emojiVersionOf } from './slackStore.ts'

const PARROT_URL = 'https://emoji.slack-edge.com/T0SAMPLE01/parrot-wave/abcdef01.gif'
const CHEER_URL = 'https://emoji.slack-edge.com/T0SAMPLE01/thank_all/abcdef02.png'
const UNDERSCORE_URL = 'https://emoji.slack-edge.com/T0SAMPLE01/custom/abcdef03.png'

function makeMarked(onUnknown?: (name: string) => void) {
  const store = createSlackEmojiStore({
    stateDir: '/tmp/unused-markdown-emoji',
    initialCatalog: {
      'parrot-wave': PARROT_URL,
      thank_all: CHEER_URL,
      _custom_: UNDERSCORE_URL,
      'ship-it': 'alias:rocket',
    },
  })
  return new Marked({ gfm: true, breaks: true }).use(
    slackEmojiExtension({
      resolve: (name, tones) => store.resolve(name, tones),
      onUnknown,
    }),
  )
}

test('slackEmojiExtension renders standard, skin-toned, and custom Slack emojis in prose', () => {
  const md = makeMarked()
  const parrotSrc = `/explorer/_api/emoji/slack/parrot-wave?v=${emojiVersionOf(PARROT_URL)}`
  const cheerSrc = `/explorer/_api/emoji/slack/thank_all?v=${emojiVersionOf(CHEER_URL)}`
  const customSrc = `/explorer/_api/emoji/slack/_custom_?v=${emojiVersionOf(UNDERSCORE_URL)}`

  const parse = (input: string) => md.parse(input, { async: false }).trim()

  assert({
    given: 'prose mixing custom emojis, standard shortcodes, skin tones, aliases, and markdown formatting',
    should: 'render Unicode emojis inline and custom emojis as safe lazy img elements',
    actual: {
      greeting: parse('Hi team, :parrot-wave: :thank_all:!'),
      standardAndTone: parse('**:wave::skin-tone-3: Nice work** :thumbsup: :ship-it:'),
      adjacent: parse(':parrot-wave::thank_all: and :parrot-wave::skin-tone-3:'),
      underscoredName: parse('Check :_custom_: inside prose.'),
      linkLabel: parse('[Launch :rocket:](https://example.com/:wave:)'),
    },
    expected: {
      greeting: `<p>Hi team, <img class="sky-emoji" src="${parrotSrc}" alt=":parrot-wave:" title=":parrot-wave:" loading="lazy" decoding="async"> <img class="sky-emoji" src="${cheerSrc}" alt=":thank_all:" title=":thank_all:" loading="lazy" decoding="async">!</p>`,
      standardAndTone: '<p><strong>👋🏼 Nice work</strong> 👍 🚀</p>',
      adjacent: `<p><img class="sky-emoji" src="${parrotSrc}" alt=":parrot-wave:" title=":parrot-wave:" loading="lazy" decoding="async"><img class="sky-emoji" src="${cheerSrc}" alt=":thank_all:" title=":thank_all:" loading="lazy" decoding="async"> and <img class="sky-emoji" src="${parrotSrc}" alt=":parrot-wave:" title=":parrot-wave:" loading="lazy" decoding="async">🏼</p>`,
      underscoredName: `<p>Check <img class="sky-emoji" src="${customSrc}" alt=":_custom_:" title=":_custom_:" loading="lazy" decoding="async"> inside prose.</p>`,
      linkLabel: '<p><a href="https://example.com/:wave:">Launch 🚀</a></p>',
    },
  })
})

test('slackEmojiExtension leaves code, URLs, CLI commands, timestamps, escapes, and image alt attributes safe', () => {
  const unknown: string[] = []
  const md = makeMarked((name) => unknown.push(name))

  const parse = (input: string) => md.parse(input, { async: false }).trim()

  assert({
    given: 'code spans, fences, escaped colons, autolinks, CLI commands, times, image alt text, and unknown shortcodes',
    should: 'never corrupt non-emoji syntax or inject img markup inside HTML attributes',
    actual: {
      codeSpan: parse('Use `:parrot-wave:` and `:wave:` literally.'),
      fence: parse('```\n:parrot-wave:\n:wave:\n```'),
      escaped: parse('Escaped \\:wave: and \\:parrot-wave:'),
      autolink: parse('See https://example.com/:wave:/path and <https://example.com/:tada:>'),
      cliAndTime: parse('Run sky ai:chat:run at 12:100:00 for foo:wave:bar'),
      imageAlt: parse('![photo :parrot-wave: :wave:](diagram.png)'),
      unknownShortcode: parse('Unknown :not-a-real-emoji: stays text.'),
      unknownNotified: unknown,
    },
    expected: {
      codeSpan: '<p>Use <code>:parrot-wave:</code> and <code>:wave:</code> literally.</p>',
      fence: '<pre><code>:parrot-wave:\n:wave:\n</code></pre>',
      escaped: '<p>Escaped :wave: and :parrot-wave:</p>',
      autolink:
        '<p>See <a href="https://example.com/:wave:/path">https://example.com/:wave:/path</a> and <a href="https://example.com/:tada:">https://example.com/:tada:</a></p>',
      cliAndTime: '<p>Run sky ai:chat:run at 12:100:00 for foo:wave:bar</p>',
      imageAlt: '<p><img src="diagram.png" alt="photo :parrot-wave: 👋"></p>',
      unknownShortcode: '<p>Unknown :not-a-real-emoji: stays text.</p>',
      unknownNotified: ['not-a-real-emoji'],
    },
  })
})

test('replaceStandardEmojiInText respects boundaries and skin tones in plain text', () => {
  assert({
    given: 'plain text with standard emojis, skin tones, CLI commands, and timestamps',
    should: 'expand standalone shortcodes while leaving colon-delimited identifiers untouched',
    actual: replaceStandardEmojiInText('Hi :wave::skin-tone-3: run sky ai:chat:run at 12:100:00 :tada:'),
    expected: 'Hi 👋🏼 run sky ai:chat:run at 12:100:00 🎉',
  })
})
