import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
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
