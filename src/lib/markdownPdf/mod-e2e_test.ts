import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { exportMarkdownPdf } from './mod.ts'

const CHART = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60"/></svg>'

test(
  {
    name: 'exportMarkdownPdf prints local pictures, names missing ones, and never replaces a PDF',
    timeout: 60000,
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-markdown-pdf-test-'))
    try {
      const file = path.join(root, 'Atlas-Report.md')
      await writeFile(path.join(root, 'chart.svg'), CHART)
      await writeFile(file, '# Atlas\n\n![chart](chart.svg)\n\n![gone](missing.png)\n')
      const output = path.join(root, 'out', 'Atlas-Report.pdf')

      const first = await exportMarkdownPdf(file, { output })
      const second = await exportMarkdownPdf(file, { output })

      assert({
        given: 'a picture beside the markdown and one that does not exist',
        should: 'name only the missing picture',
        actual: first.missingImages,
        expected: ['missing.png'],
      })
      assert({
        given: 'an output path',
        should: 'save a PDF there',
        actual: { pdfPath: first.pdfPath, header: (await readFile(first.pdfPath)).subarray(0, 5).toString() },
        expected: { pdfPath: output, header: '%PDF-' },
      })
      assert({
        given: 'an output path that is already taken',
        should: 'save beside it with a numeric suffix',
        actual: second.pdfPath,
        expected: path.join(root, 'out', 'Atlas-Report-2.pdf'),
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)
