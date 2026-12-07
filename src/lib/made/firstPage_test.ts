import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { firstPagePng } from './firstPage.ts'

test("a PDF's first page is drawn once, and again only when the PDF changes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-made-first-page-'))
  try {
    const pdf = path.join(root, 'atlas-board-one-pager.pdf')
    await writeFile(pdf, 'first version')
    let draws = 0
    const render = async (source: string, out: string) => {
      draws++
      await writeFile(out, `picture of ${await readFile(source, 'utf8')}`)
      return true
    }
    const cache = path.join(root, 'previews')
    const first = await firstPagePng(pdf, cache, render)
    const again = await firstPagePng(pdf, cache, render)
    assert({
      given: 'the same PDF asked for twice',
      should: 'draw it once and hand back the same picture',
      actual: [draws, first === again, first && (await readFile(first, 'utf8'))],
      expected: [1, true, 'picture of first version'],
    })

    await writeFile(pdf, 'second version, longer')
    await utimes(pdf, 2_000_000_000, 2_000_000_000)
    const changed = await firstPagePng(pdf, cache, render)
    assert({
      given: 'the PDF written again',
      should: 'draw a new picture under a new name',
      actual: [draws, changed !== first, changed && (await readFile(changed, 'utf8'))],
      expected: [2, true, 'picture of second version, longer'],
    })

    assert({
      given: 'a PDF that is gone, and one the Mac cannot draw',
      should: 'give no picture for either',
      actual: [
        await firstPagePng(path.join(root, 'gone.pdf'), cache, render),
        await firstPagePng(pdf, path.join(root, 'other'), async () => false),
      ],
      expected: [null, null],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
