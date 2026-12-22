import { stat } from 'node:fs/promises'
import * as path from 'node:path'
import { makeTempDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { createSlackEmojiStore, emojiVersionOf, isAllowedSlackEmojiUrl } from './slackStore.ts'

const PARROT_URL = 'https://emoji.slack-edge.com/T0SAMPLE01/parrot-wave/11111111.gif'
const ROCKET_URL = 'https://a.slack-edge.com/production-standard-emoji-assets/atlas-rocket.png'
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0])

test('isAllowedSlackEmojiUrl accepts only HTTPS Slack CDN origins without credentials or ports', () => {
  assert({
    given: 'Slack CDN URLs alongside http, non-Slack, credentialed, and ported URLs',
    should: 'allow only plain HTTPS slack-edge.com URLs',
    actual: [
      isAllowedSlackEmojiUrl(PARROT_URL),
      isAllowedSlackEmojiUrl(ROCKET_URL),
      isAllowedSlackEmojiUrl('http://emoji.slack-edge.com/T0/x.png'),
      isAllowedSlackEmojiUrl('https://evil.example.com/emoji.slack-edge.com/x.png'),
      isAllowedSlackEmojiUrl('https://user:pass@emoji.slack-edge.com/x.png'),
      isAllowedSlackEmojiUrl('https://emoji.slack-edge.com:8443/x.png'),
      isAllowedSlackEmojiUrl('javascript:alert(1)'),
    ],
    expected: [true, true, false, false, false, false, false],
  })
})

test('SlackEmojiStore resolves custom images, alias chains, standard targets, and cycles safely', () => {
  const store = createSlackEmojiStore({
    stateDir: '/tmp/unused-emoji-store',
    initialCatalog: {
      'parrot-wave': PARROT_URL,
      'wave-alias': 'alias:parrot-wave',
      'ship-it': 'alias:thumbsup',
      'cycle-a': 'alias:cycle-b',
      'cycle-b': 'alias:cycle-a',
      'bad-host': 'https://example.com/not-slack.png',
    },
  })

  assert({
    given: 'custom URLs, aliases to custom/standard emojis, a cycle, and a disallowed host',
    should: 'resolve valid entries, preserve skin tones on standard aliases, and drop cycles or disallowed URLs',
    actual: {
      direct: store.resolve('parrot-wave'),
      customAlias: store.resolve('wave-alias'),
      standardAliasWithTone: store.resolve('ship-it', ['3']),
      cycle: store.resolve('cycle-a'),
      badHost: store.resolve('bad-host'),
    },
    expected: {
      direct: {
        kind: 'image',
        name: 'parrot-wave',
        src: `/explorer/_api/emoji/slack/parrot-wave?v=${emojiVersionOf(PARROT_URL)}`,
        sourceUrl: PARROT_URL,
        version: emojiVersionOf(PARROT_URL),
        usedSkinTones: 0,
      },
      customAlias: {
        kind: 'image',
        name: 'wave-alias',
        src: `/explorer/_api/emoji/slack/wave-alias?v=${emojiVersionOf(PARROT_URL)}`,
        sourceUrl: PARROT_URL,
        version: emojiVersionOf(PARROT_URL),
        usedSkinTones: 0,
      },
      standardAliasWithTone: {
        kind: 'unicode',
        name: 'ship-it',
        unicode: '👍🏼',
        usedSkinTones: 1,
      },
      cycle: null,
      badHost: null,
    },
  })
})

test('SlackEmojiStore persists catalog and caches downloaded raster images lazily on disk', async () => {
  const stateDir = await makeTempDir({ prefix: 'sky-slack-emoji-' })
  let catalogFetches = 0
  let parrotFetches = 0
  let svgFetches = 0

  const store = createSlackEmojiStore({
    stateDir,
    fetchCatalog: async () => {
      catalogFetches++
      return {
        workspace: 'https://atlas.slack.com',
        emoji: {
          'parrot-wave': PARROT_URL,
          'svg-trap': 'https://emoji.slack-edge.com/T0SAMPLE01/svg-trap/22222222.svg',
        },
      }
    },
    fetchImage: async (url) => {
      if (url.endsWith('.svg')) {
        svgFetches++
        return new Response('<svg></svg>', { status: 200, headers: { 'content-type': 'image/svg+xml' } })
      }
      parrotFetches++
      return new Response(GIF_BYTES, { status: 200, headers: { 'content-type': 'image/gif' } })
    },
  })

  const resolver = await store.prepare()
  const first = await store.serveImage('parrot-wave')
  const second = await store.serveImage('parrot-wave')
  const rejectedSvg = await store.serveImage('svg-trap')
  const rejectedTraversal = await store.serveImage('../etc/passwd')

  // A new store reading the same stateDir uses the persisted disk catalog without refetching.
  let coldCatalogFetches = 0
  const restarted = createSlackEmojiStore({
    stateDir,
    fetchCatalog: async () => {
      coldCatalogFetches++
      return { emoji: {} }
    },
  })
  const restartedResolver = await restarted.prepare()

  assert({
    given: 'a cold store fetching catalog and serving a valid GIF alongside an SVG and invalid name',
    should:
      'persist the catalog, download the GIF once, reject SVG and traversal names, and reuse disk cache on restart',
    actual: {
      resolvedKind: resolver.resolve('parrot-wave')?.kind,
      catalogFetches,
      parrotFetches,
      svgFetches,
      firstContentType: first?.contentType,
      firstByteLength: first?.bytes.byteLength,
      secondCached: second?.bytes.byteLength === GIF_BYTES.byteLength,
      fileExists: first ? (await stat(first.filePath)).size === GIF_BYTES.byteLength : false,
      inCacheDir: first ? first.filePath.startsWith(path.join(stateDir, 'emoji-cache')) : false,
      rejectedSvg,
      rejectedTraversal,
      coldCatalogFetches,
      restartedResolvedKind: restartedResolver.resolve('parrot-wave')?.kind,
    },
    expected: {
      resolvedKind: 'image',
      catalogFetches: 1,
      parrotFetches: 1,
      svgFetches: 1,
      firstContentType: 'image/gif',
      firstByteLength: GIF_BYTES.byteLength,
      secondCached: true,
      fileExists: true,
      inCacheDir: true,
      rejectedSvg: null,
      rejectedTraversal: null,
      coldCatalogFetches: 0,
      restartedResolvedKind: 'image',
    },
  })
})

test('SlackEmojiStore refreshes in background after miss cooldown when an unknown shortcode appears', async () => {
  const stateDir = await makeTempDir({ prefix: 'sky-slack-emoji-refresh-' })
  let clock = 1_000_000
  let calls = 0

  const store = createSlackEmojiStore({
    stateDir,
    now: () => clock,
    ttlMs: 24 * 60 * 60 * 1000,
    missRefreshCooldownMs: 15 * 60 * 1000,
    retryCooldownMs: 5 * 60 * 1000,
    fetchCatalog: async () => {
      calls++
      const emoji: Record<string, string> = calls === 1 ? {} : { 'parrot-wave': PARROT_URL }
      return { emoji }
    },
  })

  const firstResolver = await store.prepare()
  firstResolver.onUnknown?.('parrot-wave')
  // Still inside miss cooldown — no second fetch yet.
  await new Promise((resolve) => setTimeout(resolve, 20))
  const callsDuringCooldown = calls

  // Advance past miss cooldown: unknown shortcode triggers background refresh.
  clock += 16 * 60 * 1000
  firstResolver.onUnknown?.('parrot-wave')
  await new Promise((resolve) => setTimeout(resolve, 20))
  const refreshedResolver = await store.prepare()

  assert({
    given: 'an unknown shortcode seen before and after the miss-refresh cooldown',
    should: 'skip refetching during cooldown and pick up newly added workspace emojis afterward',
    actual: {
      callsDuringCooldown,
      callsAfterCooldown: calls,
      resolvedAfterRefresh: refreshedResolver.resolve('parrot-wave')?.kind ?? null,
    },
    expected: {
      callsDuringCooldown: 1,
      callsAfterCooldown: 2,
      resolvedAfterRefresh: 'image',
    },
  })
})
