import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createSlackEmojiStore } from '#lib/emoji/mod.ts'
import { makeTempDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { markdownPdfHtml } from './mod.ts'

test('markdownPdfHtml', async () => {
  const markdown = [
    '---',
    'project: Atlas',
    '---',
    '# Atlas report',
    '<!-- CONTEXT: notes for Sky -->',
    '',
    '| Metric | Q1 |',
    '|---|---|',
    '| Revenue | 10 |',
    '',
    '![chart](~/Desktop/chart.png)',
  ].join('\n')
  const html = await markdownPdfHtml(markdown, {
    title: 'Atlas <draft> & notes',
    css: 'body { color: #111; }',
    baseUrl: 'file:///reports/atlas/',
  })

  assert({
    given: 'a document with frontmatter',
    should: 'leave the frontmatter out of the page',
    actual: html.includes('project: Atlas'),
    expected: false,
  })
  assert({
    given: 'an HTML comment in the document',
    should: 'leave the comment out of the page',
    actual: html.includes('CONTEXT'),
    expected: false,
  })
  assert({
    given: 'a pipe table',
    should: 'render it as an HTML table',
    actual: /<table>[\s\S]*<td>Revenue<\/td>/.test(html),
    expected: true,
  })
  assert({
    given: 'a title with HTML characters',
    should: 'escape it in the page title',
    actual: html.includes('<title>Atlas &lt;draft&gt; &amp; notes</title>'),
    expected: true,
  })
  assert({
    given: 'theme CSS',
    should: 'embed it in the page',
    actual: html.includes('body { color: #111; }'),
    expected: true,
  })
  assert({
    given: 'any document',
    should: 'keep headings on the same page as what follows them',
    actual: html.includes('h1, h2, h3, h4, h5, h6 { break-after: avoid; }'),
    expected: true,
  })
  assert({
    given: "the markdown file's folder",
    should: 'resolve relative image sources against it',
    actual: html.includes('<base href="file:///reports/atlas/">'),
    expected: true,
  })
  assert({
    given: 'an image path starting with ~/',
    should: 'point it at the home folder',
    actual: html.includes(`src="${pathToFileURL(homedir()).href}/Desktop/chart.png"`),
    expected: true,
  })
})

test('markdownPdfHtml renders standard and cached custom Slack emojis', async () => {
  const stateDir = await makeTempDir({ prefix: 'sky-pdf-emoji-' })
  const parrotUrl = 'https://emoji.slack-edge.com/T0SAMPLE01/parrot-wave/12345678.png'
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const slackEmoji = createSlackEmojiStore({
    stateDir,
    initialCatalog: { 'parrot-wave': parrotUrl },
    fetchImage: async () => new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } }),
  })
  const html = await markdownPdfHtml('Hello :parrot-wave: :thumbsup::skin-tone-3: `:wave:`', {
    title: 'Emoji report',
    css: '',
    baseUrl: 'file:///reports/atlas/',
    slackEmoji,
  })

  assert({
    given: 'a document with standard, skin-toned, and custom Slack emojis',
    should: 'render Unicode emojis and point custom emojis at locally cached file:// URLs',
    actual: {
      hasSkinTone: html.includes('👍🏼'),
      hasLocalFileImg: /<img class="sky-emoji" src="file:\/\/[^"]+\.png" alt=":parrot-wave:">/.test(html),
      keepsCodeLiteral: html.includes('<code>:wave:</code>'),
    },
    expected: {
      hasSkinTone: true,
      hasLocalFileImg: true,
      keepsCodeLiteral: true,
    },
  })
})
