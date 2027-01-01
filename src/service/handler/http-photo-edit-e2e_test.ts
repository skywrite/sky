// Crop and rotate in the MediaViewer: the editor takes over the stage, a turn and a dragged corner
// are saved as one edit, the viewer and the thumbnail behind it show the new picture without a
// reload, every version is listed under History, and any of them can be put back.

import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import process from 'node:process'
import sharp from 'sharp'
import { runExecutable } from '#lib/sys/mod.ts'
import { assert, test } from '#test'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const WIDTH = 400
const HEIGHT = 300

/** Four colored quarters: red and green on top, blue and yellow below. */
async function quartersJpeg(): Promise<Buffer> {
  const raw = Buffer.alloc(WIDTH * HEIGHT * 3)
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const left = x < WIDTH / 2
      const top = y < HEIGHT / 2
      raw.set(top ? (left ? [255, 0, 0] : [0, 255, 0]) : left ? [0, 0, 255] : [255, 255, 0], (y * WIDTH + x) * 3)
    }
  }
  return await sharp(raw, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } })
    .jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
    .toBuffer()
}

/** The size of the photo on disk and the color at its center. */
async function onDisk(file: string): Promise<string> {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true })
  const i = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels
  const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!]
  const color = r < 90 && g > 180 && b < 90 ? 'green' : r > 180 && g < 90 && b < 90 ? 'red' : `other(${r},${g},${b})`
  return `${info.width}x${info.height} ${color}`
}

const DOC = `---
when: 2026-06-14
summary: Kite Afternoon
attachments:
  - file: kite.jpg
    caption: The red kite over the hill.
---

# Kite Afternoon

We carried the red kite up to the ridge.

![Kite](kite.jpg)
`

test(
  {
    name: 'photo editor — rotate, crop by dragging a corner, save in place, undo, and restore from History',
    timeout: 45000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: DOC,
        tempPrefix: 'sky-photo-edit-e2e-',
        media: (_notebookBaseDir, userDataDir) => ({
          skyLocalDir: path.join(userDataDir, 'sky-local'),
          cacheDir: path.join(userDataDir, 'preview-cache'),
          platform: 'darwin',
          readPhotosConfig: () => ({
            faceRecognition: false,
            faceModel: 'buffalo_l',
            autoDescribe: false,
            firstNamesInFilenames: false,
          }),
        }),
      },
      async ({ page, origin, file, trash, userDataDir, errors }) => {
        const photo = path.join(path.dirname(file), 'kite.jpg')
        const historyDir = path.join(userDataDir, 'state/photo-history/in-notebook/notes/kite.jpg')
        const original = await quartersJpeg()
        await writeFile(photo, original)

        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(`${origin}/explorer/notes/preview.md`)
        const thumb = page.locator('.sky-rail .sky-files-media-card[data-file="kite.jpg"] img')
        await thumb.waitFor()
        const thumbBefore = await thumb.getAttribute('src')
        await page.click('.sky-files-media-card[data-file="kite.jpg"] .sky-files-media-name')
        await page.waitForSelector('.sky-mv-head')

        /** The History list as a person reads it: each row's label and what its right side offers. */
        const history = () =>
          page
            .locator('.sky-ph-row')
            .evaluateAll((rows) =>
              rows.map(
                (row) =>
                  `${row.querySelector('.sky-ph-label')?.textContent} | ${row.querySelector('.sky-mv-face-badge, button')?.textContent}`,
              ),
            )
        const shownWidth = (width: number) =>
          page.waitForFunction((expected) => {
            const img = document.querySelector<HTMLImageElement>('.sky-mv-media-wrap img')
            return img?.complete === true && img.naturalWidth === expected
          }, width)

        // 1. Cancel and Escape leave the editor without touching the photo, and the viewer stays open.
        const edit = page.locator('.sky-mv-head').getByRole('button', { name: 'Edit photo' })
        await edit.click()
        await page.locator('.sky-pe-crop').waitFor()
        const whileEditing = {
          viewerActionsHidden: await page.locator('.sky-mv-head-actions').isHidden(),
          detailsHidden: (await page.locator('.sky-mv-details').count()) === 0,
          saveWaitsForAChange: await page.getByRole('button', { name: 'Save', exact: true }).isDisabled(),
          hint: (await page.locator('.sky-pe-readout').textContent())?.trim(),
        }
        await page.getByRole('button', { name: '↻ Rotate right' }).click()
        await page.getByRole('button', { name: 'Cancel', exact: true }).click()
        await page.locator('.sky-pe-crop').waitFor({ state: 'detached' })
        await edit.click()
        await page.locator('.sky-pe-crop').waitFor()
        await page.keyboard.press('Escape')
        await page.locator('.sky-pe-crop').waitFor({ state: 'detached' })
        const afterLeaving = {
          viewerStillOpen: (await page.locator('.sky-mv-head').count()) === 1,
          photoUntouched: (await readFile(photo)).equals(original),
          noHistoryYet: [await page.locator('.sky-ph-row').count(), existsSync(historyDir)],
        }

        // 2. One turn to the right, then the top-left corner dragged to the middle: the bottom-right
        //    quarter of the turned picture is what stays, and that quarter is the green one.
        await edit.click()
        await page.locator('.sky-pe-crop').waitFor()
        await page.getByRole('button', { name: '↻ Rotate right' }).click()
        const frame = (await page.locator('.sky-pe-frame').boundingBox())!
        const corner = (await page.locator('.sky-pe-handle[data-handle="nw"]').boundingBox())!
        // Half the frame's width and height from wherever the handle was grabbed.
        const grab = { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 }
        await page.mouse.move(grab.x, grab.y)
        await page.mouse.down()
        await page.mouse.move(grab.x + frame.width / 2, grab.y + frame.height / 2, { steps: 8 })
        await page.mouse.up()
        const turnedFrame = frame.height > frame.width
        const sizeWhileCropping = (await page.locator('.sky-pe-readout').textContent())?.trim()

        // 3. The arrow keys move a handle too: the right edge comes in by a hundredth of the picture.
        await page.locator('.sky-pe-handle[data-handle="e"]').focus()
        await page.keyboard.press('ArrowLeft')
        const sizeAfterArrowKey = (await page.locator('.sky-pe-readout').textContent())?.trim()
        await page.keyboard.press('ArrowRight')

        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await page.locator('.sky-mv-status', { hasText: 'Saved.' }).waitFor()
        const shown = page.locator('.sky-mv-media-wrap img')
        await shownWidth(150)
        await page.locator('.sky-ph-row').nth(1).waitFor()
        const afterSave = {
          onDisk: await onDisk(photo),
          viewerShowsNewPicture: [
            await shown.evaluate((img: HTMLImageElement) => `${img.naturalWidth}x${img.naturalHeight}`),
            (await shown.getAttribute('src'))?.includes('v=1'),
          ],
          sizeInDetails: (await page.locator('.sky-mv-meta-line').textContent())?.trim(),
          thumbnailBehindRefreshed: (await thumb.getAttribute('src')) !== thumbBefore,
          pictureInTheNoteRefreshed: await page
            .locator('.sky-doc-body img')
            .evaluate((img: HTMLImageElement) => [img.src.includes('v=1'), img.naturalWidth]),
          history: await history(),
          versionsKept: (await readdir(historyDir)).length,
          noteUntouched: (await readFile(file, 'utf8')) === DOC,
        }

        // 4. Undo sits beside the edit's own notice and puts the original back. The edit stays in History.
        await page.locator('.sky-mv-status').getByRole('button', { name: 'Undo' }).click()
        await page.locator('.sky-mv-status', { hasText: 'Undone.' }).waitFor()
        await shownWidth(400)
        await page.locator('.sky-ph-row[data-current="true"] .sky-ph-label', { hasText: 'Original' }).waitFor()
        const afterUndo = {
          backToOriginal: (await readFile(photo)).equals(original),
          undoGone: await page.locator('.sky-mv-status').getByRole('button', { name: 'Undo' }).count(),
          history: await history(),
        }

        // 5. Any version goes back from the History list, and that can be undone as well.
        await page.locator('.sky-ph-row', { hasText: 'Cropped and rotated' }).getByRole('button').click()
        await page.locator('.sky-mv-status', { hasText: 'Restored.' }).waitFor()
        await shownWidth(150)
        await page.locator('.sky-ph-row[data-current="true"] .sky-ph-label', { hasText: 'Cropped' }).waitFor()
        const afterRestore = { onDisk: await onDisk(photo), history: await history() }
        await page.locator('.sky-mv-status').getByRole('button', { name: 'Undo' }).click()
        await page.locator('.sky-mv-status', { hasText: 'Undone.' }).waitFor()
        await shownWidth(400)

        assert({
          given:
            'the photo viewer, Edit, a turn to the right, a corner dragged to the middle, Save, Undo, then Restore from History',
          should:
            'edit in place of the stage, save one edit under the same name, refresh every copy on the page, list both versions, and put either back without adding or losing one',
          actual: {
            whileEditing,
            afterLeaving,
            turnedFrame,
            sizeWhileCropping,
            sizeAfterArrowKey,
            afterSave,
            afterUndo,
            afterRestore,
            atTheEnd: {
              backToOriginal: (await readFile(photo)).equals(original),
              versionsKept: (await readdir(historyDir)).length,
              nothingInTheTrash: existsSync(trash),
            },
            errors,
          },
          expected: {
            whileEditing: {
              viewerActionsHidden: true,
              detailsHidden: true,
              saveWaitsForAChange: true,
              hint: 'Drag a corner to crop.',
            },
            afterLeaving: { viewerStillOpen: true, photoUntouched: true, noHistoryYet: [0, false] },
            turnedFrame: true,
            sizeWhileCropping: '150 × 200',
            sizeAfterArrowKey: '147 × 200',
            afterSave: {
              onDisk: '150x200 green',
              viewerShowsNewPicture: ['150x200', true],
              sizeInDetails: '150 × 200',
              thumbnailBehindRefreshed: true,
              pictureInTheNoteRefreshed: [true, 150],
              history: ['Cropped and rotated | Current', 'Original | Restore'],
              versionsKept: 2,
              noteUntouched: true,
            },
            afterUndo: {
              backToOriginal: true,
              undoGone: 0,
              history: ['Cropped and rotated | Restore', 'Original | Current'],
            },
            afterRestore: {
              onDisk: '150x200 green',
              history: ['Cropped and rotated | Current', 'Original | Restore'],
            },
            atTheEnd: { backToOriginal: true, versionsKept: 2, nothingInTheTrash: false },
            errors: [],
          },
        })
      },
    )
  },
)

// HEIC is read and written by macOS's own tool, so this runs only on a Mac.
test(
  {
    name: 'photo editor — a HEIC photo is turned, shown again without a reload, listed under History, and undone',
    timeout: 45000,
    skip: process.platform !== 'darwin',
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown:
          '---\nwhen: 2026-06-14\nsummary: Kite Afternoon\nattachments:\n  - file: kite.heic\n---\n\n# Kite Afternoon\n',
        tempPrefix: 'sky-photo-edit-heic-e2e-',
        media: (_notebookBaseDir, userDataDir) => ({
          skyLocalDir: path.join(userDataDir, 'sky-local'),
          cacheDir: path.join(userDataDir, 'preview-cache'),
          readPhotosConfig: () => ({
            faceRecognition: false,
            faceModel: 'buffalo_l',
            autoDescribe: false,
            firstNamesInFilenames: false,
          }),
        }),
      },
      async ({ page, origin, file, errors }) => {
        const notesDir = path.dirname(file)
        const photo = path.join(notesDir, 'kite.heic')
        const jpeg = path.join(notesDir, 'kite-source.jpg')
        await writeFile(jpeg, await quartersJpeg())
        const made = await runExecutable('sips', ['-s', 'format', 'heic', jpeg, '--out', photo], { timeout: 30_000 })
        if (!made.success) throw new Error(made.stderr)
        const original = await readFile(photo)

        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(`${origin}/explorer/notes/preview.md`)
        await page.locator('.sky-rail .sky-files-media-card[data-file="kite.heic"] img').waitFor()
        await page.click('.sky-files-media-card[data-file="kite.heic"] .sky-files-media-name')
        await page.waitForSelector('.sky-mv-head')
        const shown = page.locator('.sky-mv-media-wrap img')
        const shownSize = (width: number) =>
          page.waitForFunction((expected) => {
            const img = document.querySelector<HTMLImageElement>('.sky-mv-media-wrap img')
            return img?.complete === true && img.naturalWidth === expected
          }, width)
        await shownSize(400)

        await page.locator('.sky-mv-head').getByRole('button', { name: 'Edit photo' }).click()
        await page.locator('.sky-pe-crop').waitFor()
        await page.getByRole('button', { name: '↻ Rotate right' }).click()
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await page.locator('.sky-mv-status', { hasText: 'Saved.' }).waitFor()
        await shownSize(300)
        await page.locator('.sky-ph-row').nth(1).waitFor()
        await page.waitForFunction(() =>
          [...document.querySelectorAll<HTMLImageElement>('.sky-ph-thumb img')].every(
            (img) => img.complete && img.naturalWidth > 0,
          ),
        )
        const afterSave = {
          shown: await shown.evaluate((img: HTMLImageElement) => `${img.naturalWidth}x${img.naturalHeight}`),
          askedForTheNewPicture: (await shown.getAttribute('src'))?.includes('v=1'),
          history: await page
            .locator('.sky-ph-row')
            .evaluateAll((rows) =>
              rows.map(
                (row) =>
                  `${row.querySelector('.sky-ph-label')?.textContent} | ${row.querySelector('.sky-mv-face-badge, button')?.textContent}`,
              ),
            ),
          stillHeic: /format: heic/.test(
            (await runExecutable('sips', ['-g', 'format', photo], { timeout: 30_000 })).stdout,
          ),
        }

        await page.locator('.sky-mv-status').getByRole('button', { name: 'Undo' }).click()
        await page.locator('.sky-mv-status', { hasText: 'Undone.' }).waitFor()
        await shownSize(400)

        assert({
          given: 'a HEIC photo in the viewer, one turn to the right, Save, then Undo',
          should:
            'show the turned picture without a reload, keep the file HEIC, list both versions with pictures, and restore the original',
          actual: { afterSave, backToOriginal: (await readFile(photo)).equals(original), errors },
          expected: {
            afterSave: {
              shown: '300x400',
              askedForTheNewPicture: true,
              history: ['Rotated | Current', 'Original | Restore'],
              stillHeic: true,
            },
            backToOriginal: true,
            errors: [],
          },
        })
      },
    )
  },
)
