import { createHash } from 'node:crypto'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { runExecutable } from '#lib/sys/mod.ts'

/** Draws a PDF's first page into a PNG at `out`; false when it could not. */
export type FirstPageRenderer = (pdf: string, out: string) => Promise<boolean>

const WIDTH = 900

/** macOS draws a PDF's first page itself. Elsewhere there is no picture, and the page shows the kind's mark. */
export const sipsFirstPage: FirstPageRenderer = async (pdf, out) =>
  process.platform === 'darwin' &&
  (await runExecutable('sips', ['-s', 'format', 'png', '--resampleWidth', String(WIDTH), pdf, '--out', out])).success

/**
 * A picture of a PDF's first page, for the look at a made PDF. Pictures are Sky's own cache under
 * `dir`, named by the PDF's path, size and modified time, so a PDF made again is drawn again and an
 * unchanged one is drawn once. Null when the PDF is gone or cannot be drawn.
 */
export async function firstPagePng(
  pdf: string,
  dir: string,
  render: FirstPageRenderer = sipsFirstPage,
): Promise<string | null> {
  let key: string
  try {
    const { mtimeMs, size } = await stat(pdf)
    key = createHash('sha256').update(`${pdf}\n${mtimeMs}\n${size}`).digest('hex').slice(0, 40)
  } catch {
    return null
  }
  const out = path.join(dir, `${key}.png`)
  const drawn = async () => {
    try {
      return (await stat(out)).isFile()
    } catch {
      return false
    }
  }
  if (await drawn()) return out
  await mkdir(dir, { recursive: true })
  // Drawn beside its final name and moved into place, so a reader never sees half a picture.
  const draft = path.join(dir, `${key}.${process.pid}.drawing.png`)
  try {
    if (!(await render(pdf, draft))) return null
    await rename(draft, out)
    return out
  } catch {
    return null
  } finally {
    await rm(draft, { force: true })
  }
}
