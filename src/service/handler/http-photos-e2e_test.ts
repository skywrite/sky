// Photos & videos in documents: unified Files thumbnails in the Details rail, full MediaViewer with
// OS-specific Show in Finder (only inside the viewer), minimal file/rel/caption YAML persistence,
// browser tab title sync, inline image click-to-open, text selection preservation, and local face
// recognition confirmation flow.

import { existsSync } from 'node:fs'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import sharp from 'sharp'
import runFfmpeg from '#lib/media/ffmpeg/runFfmpeg.ts'
import type { FaceDetectionEngine } from '#lib/photos/faces/onnxEngine.ts'
import type { PhotosConfig } from '#shared/config/types.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { readAttachmentEntries, splitFrontmatter } from '../../web/client/frontmatter/model.ts'
import { readMarkdownFromDisk, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

async function makeTestJpeg(
  r: number,
  g: number,
  b: number,
  dateTimeOriginal?: string,
  gps?: { latRef: 'N' | 'S'; lat: string; lngRef: 'E' | 'W'; lng: string },
): Promise<Buffer> {
  const base = sharp({
    create: { width: 160, height: 120, channels: 3, background: { r, g, b } },
  }).jpeg({ quality: 85 })
  if (dateTimeOriginal || gps) {
    return await base
      .withExif({
        ...(dateTimeOriginal ? { IFD2: { DateTimeOriginal: dateTimeOriginal } } : {}),
        ...(gps
          ? {
              IFD3: {
                GPSLatitudeRef: gps.latRef,
                GPSLatitude: gps.lat,
                GPSLongitudeRef: gps.lngRef,
                GPSLongitude: gps.lng,
              },
            }
          : {}),
      })
      .toBuffer()
  }
  return await base.toBuffer()
}

const DOC = `---
when: 2026-06-14
summary: Kite Afternoon
attachments:
  - file: 2026-06-14_Kite-Sunset.jpg
    rel: Jane Doe
    caption: Golden hour over the hill.
  - file: 2026-06-14_Kite-Repair.jpg
  - file: 2026-06-14_Kite-Flight.jpg
  - file: notes.pdf
---

# Kite Afternoon

We carried the red kite up to the ridge and repaired the spar before sunset.

![Kite sunset](2026-06-14_Kite-Sunset.jpg)
`

const PEOPLE = {
  'people/Jane-Doe.md': '---\nname: Jane Doe\norg: Acme\n---\n',
  'people/Maya-Lin.md': '---\nname: Maya Lin\norg: Atlas\n---\n',
}

test(
  {
    name: 'photos — unified Files thumbnails, MediaViewer title/reveal/caption/rel persistence, inline click, and face confirmation',
    timeout: 45000,
  },
  async (t) => {
    const revealed: string[] = []
    const photosCfg: PhotosConfig = {
      faceRecognition: true,
      faceModel: 'buffalo_l',
      autoDescribe: false,
      firstNamesInFilenames: false,
    }
    const faceVec = [1, 0, 0, 0]
    const fakeEngine: FaceDetectionEngine = {
      modelId: 'buffalo_l',
      detectAndEmbed: async (filePath) => {
        const primary = {
          box: { x: 0.2, y: 0.2, w: 0.3, h: 0.35 },
          score: 0.99,
          landmarks: [
            { x: 40, y: 35 },
            { x: 70, y: 35 },
            { x: 55, y: 50 },
            { x: 43, y: 62 },
            { x: 67, y: 62 },
          ],
          embedding: faceVec,
        }
        if (filePath.endsWith('2026-06-14_Kite-Sunset.jpg')) {
          return [
            primary,
            {
              box: { x: 0.65, y: 0.25, w: 0.2, h: 0.25 },
              score: 0.91,
              landmarks: [
                { x: 110, y: 38 },
                { x: 126, y: 38 },
                { x: 118, y: 46 },
                { x: 112, y: 53 },
                { x: 124, y: 53 },
              ],
              embedding: [0, 0, 1, 0],
            },
          ]
        }
        return [primary]
      },
    }

    await runWysiwygE2e(
      t,
      {
        initialMarkdown: DOC,
        tempPrefix: 'sky-photos-e2e-',
        files: PEOPLE,
        store: true,
        media: (notebookBaseDir, userDataDir) => ({
          skyLocalDir: path.join(userDataDir, 'sky-local'),
          cacheDir: path.join(userDataDir, 'preview-cache'),
          platform: 'darwin',
          readPhotosConfig: () => photosCfg,
          reveal: async (filePath) => {
            revealed.push(path.relative(await realpath(notebookBaseDir), filePath))
            return { ok: true, label: 'Show in Finder' }
          },
          describeCaller: async () =>
            JSON.stringify({
              sceneSummary: 'Red kite frame repair on grass',
              caption: 'Fixing the spar in the grass before launch.',
            }),
          faceEngine: () => fakeEngine,
        }),
      },
      async ({ page, origin, file, userDataDir, errors }) => {
        const notesDir = path.dirname(file)
        await mkdir(notesDir, { recursive: true })
        await writeFile(path.join(notesDir, '2026-06-14_Kite-Sunset.jpg'), await makeTestJpeg(210, 80, 60))
        await writeFile(path.join(notesDir, '2026-06-14_Kite-Repair.jpg'), await makeTestJpeg(90, 140, 85))
        await writeFile(path.join(notesDir, '2026-06-14_Kite-Flight.jpg'), await makeTestJpeg(70, 120, 200))
        await writeFile(path.join(notesDir, 'notes.pdf'), '%PDF-1.4 sample')
        // Seed fake model files so /docs/_api/media/faces/status reports status: 'ready'.
        const modelDir = path.join(userDataDir, 'sky-local', 'models', 'face', 'buffalo_l')
        await mkdir(modelDir, { recursive: true })
        const stubBytes = Buffer.alloc(2048, 1)
        await writeFile(path.join(modelDir, 'det_10g.onnx'), stubBytes)
        await writeFile(path.join(modelDir, 'w600k_r50.onnx'), stubBytes)

        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(`${origin}/explorer/notes/preview.md`)
        await page.waitForSelector('.sky-rail .sky-files-media-card[data-file="2026-06-14_Kite-Sunset.jpg"]')

        // 0. Dragging a file over Files in Reading mode lights up the entire Files section blue (`data-dragging`).
        const filesSection = page.locator('.sky-rail .sky-rail-sec[data-section="files"][data-files-drop]')
        await filesSection.waitFor()
        await page.evaluate(() => {
          const sec = document.querySelector<HTMLElement>('.sky-rail .sky-rail-sec[data-section="files"]')!
          const dt = new DataTransfer()
          dt.items.add(new File([new Uint8Array([1, 2, 3])], 'dropped.jpg', { type: 'image/jpeg' }))
          sec.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }))
          sec.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
        })
        await page.locator('.sky-rail-drop-hint', { hasText: 'Drop to attach' }).waitFor()
        const dragHighlightInReadMode = await page.evaluate(
          () =>
            document
              .querySelector('.sky-rail .sky-rail-sec[data-section="files"][data-files-drop]')
              ?.hasAttribute('data-dragging') ?? false,
        )
        await page.evaluate(() => {
          const sec = document.querySelector<HTMLElement>('.sky-rail .sky-rail-sec[data-section="files"]')!
          const dt = new DataTransfer()
          dt.items.add(new File([new Uint8Array([1, 2, 3])], 'dropped.jpg', { type: 'image/jpeg' }))
          sec.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, dataTransfer: dt }))
        })
        await page.locator('.sky-rail-drop-hint').waitFor({ state: 'detached' })
        const dragCleared = await page.evaluate(
          () => !document.querySelector('.sky-rail .sky-rail-sec[data-section="files"]')?.hasAttribute('data-dragging'),
        )

        // 0b. Dropping an EXIF-tagged camera-default photo onto Files in Reading mode auto-renames it
        // with the definitive EXIF YYYY-MM-DD_HH-MM_ prefix + scene summary AND pops open MediaViewer.
        photosCfg.autoDescribe = true
        const droppedBytes = [...(await makeTestJpeg(160, 110, 90, '2026:06:13 15:42:10'))]
        await page.evaluate((bytes) => {
          const sec = document.querySelector<HTMLElement>('.sky-rail .sky-rail-sec[data-section="files"]')!
          const dt = new DataTransfer()
          dt.items.add(new File([new Uint8Array(bytes)], '2026-06-14_IMG_4829.jpg', { type: 'image/jpeg' }))
          sec.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }))
          sec.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
          sec.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
        }, droppedBytes)
        const expectedDroppedName = '2026-06-13_15-42_Red-kite-frame-repair-on-grass.jpg'
        await page.locator('.sky-mv-title', { hasText: expectedDroppedName }).waitFor()
        const autoOpenedAfterDrop = (await page.locator('.sky-mv-title').textContent())?.trim()
        await page.keyboard.press('Escape')
        await page.locator('.sky-mv-head').waitFor({ state: 'detached' })
        photosCfg.autoDescribe = false

        // 0c. Clicking the × button over the photo in Reading mode removes it from Files and frontmatter on disk.
        const removeBtn = page.locator(
          `.sky-rail .sky-files-media-card[data-file="${expectedDroppedName}"] button.sky-files-tile-remove`,
        )
        await removeBtn.waitFor()
        await removeBtn.click()
        await page
          .locator(`.sky-rail .sky-files-media-card[data-file="${expectedDroppedName}"]`)
          .waitFor({ state: 'detached' })
        const removedFromDiskFrontmatter = !(await readMarkdownFromDisk(file)).includes(expectedDroppedName)

        // 1. Rail shows thumbnails + filenames, non-visual PDF chip, and NO Show in Finder button or caption text in the rail.
        const railCards = await page.evaluate(() =>
          [...document.querySelectorAll('.sky-rail .sky-files-media-card')].map((el) => ({
            file: el.getAttribute('data-file'),
            name: el.querySelector('.sky-files-media-name')?.textContent?.trim(),
          })),
        )
        const railHasReveal = await page.locator('.sky-rail').getByText('Show in Finder').count()
        const railHasCaption = await page.locator('.sky-rail').getByText('Golden hour over the hill.').count()
        const pdfChipCount = await page
          .locator('.sky-rail .sky-prop[data-key="attachments"] a.sky-prop-chip.file', { hasText: 'notes.pdf' })
          .count()
        const docTitleBefore = await page.title()

        // 2. Clicking the filename opens MediaViewer, updates tab title, and shows Show in Finder.
        await page.click('.sky-files-media-card[data-file="2026-06-14_Kite-Sunset.jpg"] .sky-files-media-name')
        await page.waitForSelector('.sky-mv-head')
        const viewerTitle = await page.title()
        await page.locator('.sky-mv-head').getByRole('button', { name: 'Show in Finder' }).click()
        await page.locator('.sky-mv-status').waitFor()

        // 3. Face 1 on photo 1 starts as Unnamed face -> name as Jane Doe (confirmed example #1).
        //    Face 2 is a background stranger -> Ignore hides its box and moves it into the collapsed ignored bar.
        await page.locator('.sky-mv-face-card').first().getByRole('button', { name: 'Name person' }).click()
        await page.locator('.sky-mv-face-card').first().locator('input[placeholder="Search People…"]').fill('Jane')
        await page.locator('.sky-mv-face-card').first().locator('.sky-mv-picker-opt', { hasText: 'Jane Doe' }).click()
        await page.locator('.sky-mv-status', { hasText: 'Confirmed Jane Doe' }).waitFor()

        await page.locator('.sky-mv-face-card').nth(1).getByRole('button', { name: 'Ignore' }).click()
        await page.locator('.sky-mv-ignored-bar', { hasText: '1 ignored face' }).waitFor()
        const visibleBoxesAfterIgnore = await page.locator('.sky-mv-face-box').count()

        // 3b. Once confirmed, the face box hides at rest and returns when mousing near the face,
        //     hovering the People & Links chip, or hovering the face card (and highlights the chip bi-directionally).
        await page.mouse.move(10, 10)
        const boxHiddenAfterConfirm = await page.evaluate(() => {
          const box = document.querySelector<HTMLElement>('.sky-mv-face-box')
          return Boolean(box?.getAttribute('data-confirmed') === 'true' && !box.hasAttribute('data-revealed'))
        })
        const faceRect = await page.locator('.sky-mv-face-box').first().boundingBox()
        await page.mouse.move((faceRect?.x ?? 0) - 24, (faceRect?.y ?? 0) + (faceRect?.height ?? 0) / 2)
        const nearFaceReveal = await page.evaluate(() => ({
          boxRevealed: document.querySelector('.sky-mv-face-box')?.getAttribute('data-revealed') === 'true',
          chipHighlighted: document.querySelector('.sky-mv-rel-chip')?.getAttribute('data-active') === 'true',
        }))
        await page.mouse.move(10, 10)
        await page.locator('.sky-mv-rel-chip', { hasText: 'Jane Doe' }).hover()
        const boxRevealedOnChipHover = await page.evaluate(
          () => document.querySelector('.sky-mv-face-box')?.getAttribute('data-revealed') === 'true',
        )
        await page.mouse.move(10, 10)
        await page.locator('.sky-mv-face-card').first().hover()
        const boxRevealedOnCardHover = await page.evaluate(
          () => document.querySelector('.sky-mv-face-box')?.getAttribute('data-revealed') === 'true',
        )
        await page.mouse.move(10, 10)

        // 4. Advance to photo 2 -> asks "Is this Jane Doe?" -> confirm Yes (confirmed example #2) + suggest caption.
        await page.locator('.sky-mv-foot').getByRole('button', { name: 'Next' }).click()
        await page.locator('.sky-mv-face-card', { hasText: 'Is this Jane Doe?' }).waitFor()
        await page.locator('.sky-mv-face-card').getByRole('button', { name: 'Yes', exact: true }).click()
        await page.locator('.sky-mv-status', { hasText: 'Confirmed Jane Doe' }).waitFor()

        await page.locator('.sky-mv-details').getByRole('button', { name: 'Suggest caption' }).click()
        await page.locator('.sky-mv-suggest').getByRole('button', { name: 'Use caption' }).click()
        await page.locator('.sky-mv-status', { hasText: 'Caption saved' }).waitFor()

        // 5. Advance to photo 3 -> auto-tags Jane Doe with "Recognized by Sky" badge and writes plain rel: to YAML.
        await page.locator('.sky-mv-foot').getByRole('button', { name: 'Next' }).click()
        await page.locator('.sky-mv-face-badge', { hasText: 'Recognized by Sky' }).waitFor()
        await page.locator('.sky-mv-rel-chip', { hasText: 'Jane Doe' }).waitFor()

        // 6. Close viewer with Escape -> title restores to document title.
        await page.keyboard.press('Escape')
        await page.locator('.sky-mv-head').waitFor({ state: 'detached' })
        const docTitleAfter = await page.title()

        // 7. Prose text selection stays intact and clicking an inline image opens the viewer.
        const selected = await page.evaluate(() => {
          const p = document.querySelector('.sky-doc-body p')
          if (!p?.firstChild) return ''
          const range = document.createRange()
          range.setStart(p.firstChild, 0)
          range.setEnd(p.firstChild, 10)
          const sel = window.getSelection()
          sel?.removeAllRanges()
          sel?.addRange(range)
          return sel?.toString() ?? ''
        })
        await page.evaluate(() => window.getSelection()?.removeAllRanges())
        await page.click('.sky-doc-body img')
        await page.waitForSelector('.sky-mv-head')
        const inlineOpenedTitle = await page.locator('.sky-mv-title').textContent()
        await page.keyboard.press('Escape')

        const savedDisk = await readMarkdownFromDisk(file)

        assert({
          given: 'a document with photos, inline image, and local face recognition enabled',
          should:
            'show unified Files thumbnails without rail reveal, sync viewer title and reveal, persist minimal YAML, and complete unnamed -> tentative -> auto face flow',
          actual: {
            dragHighlightInReadMode,
            dragCleared,
            autoOpenedAfterDrop,
            removedFromDiskFrontmatter,
            railCards,
            railHasReveal,
            railHasCaption,
            pdfChipCount,
            docTitleBefore,
            viewerTitle,
            docTitleAfter,
            revealed,
            visibleBoxesAfterIgnore,
            boxHiddenAfterConfirm,
            nearFaceReveal,
            boxRevealedOnChipHover,
            boxRevealedOnCardHover,
            selected,
            inlineOpenedTitle: inlineOpenedTitle?.trim(),
            savedHasCaption: savedDisk.includes('caption: Fixing the spar in the grass before launch.'),
            savedHasPlainRel: savedDisk.includes('rel: Jane Doe'),
            savedNoNoiseKeys: !/(?:^|\s)(?:people:|motion:|preview:|by:\s*sky)/m.test(savedDisk),
            errors,
          },
          expected: {
            dragHighlightInReadMode: true,
            dragCleared: true,
            autoOpenedAfterDrop: '2026-06-13_15-42_Red-kite-frame-repair-on-grass.jpg',
            removedFromDiskFrontmatter: true,
            railCards: [
              { file: '2026-06-14_Kite-Sunset.jpg', name: '2026-06-14_Kite-Sunset.jpg' },
              { file: '2026-06-14_Kite-Repair.jpg', name: '2026-06-14_Kite-Repair.jpg' },
              { file: '2026-06-14_Kite-Flight.jpg', name: '2026-06-14_Kite-Flight.jpg' },
            ],
            railHasReveal: 0,
            railHasCaption: 0,
            pdfChipCount: 1,
            docTitleBefore: 'sky · Kite Afternoon',
            viewerTitle: 'sky · 2026-06-14_Kite-Sunset.jpg · Kite Afternoon',
            docTitleAfter: 'sky · Kite Afternoon',
            revealed: ['notes/2026-06-14_Kite-Sunset.jpg'],
            visibleBoxesAfterIgnore: 1,
            boxHiddenAfterConfirm: true,
            nearFaceReveal: { boxRevealed: true, chipHighlighted: true },
            boxRevealedOnChipHover: true,
            boxRevealedOnCardHover: true,
            selected: 'We carried',
            inlineOpenedTitle: '2026-06-14_Kite-Sunset.jpg',
            savedHasCaption: true,
            savedHasPlainRel: true,
            savedNoNoiseKeys: true,
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'photos — identifying people automatically renames device-default photo, supports Undo, and allows manual rename',
    timeout: 45000,
  },
  async (t) => {
    const dayDoc = `---
when: 2026-06-14
summary: Park Walk
attachments:
  - file: IMG_4821.jpg
---

# Park Walk

![Park photo](IMG_4821.jpg)
`
    const fakeEngine: FaceDetectionEngine = {
      modelId: 'buffalo_l',
      detectAndEmbed: async () => [
        {
          box: { x: 0.25, y: 0.2, w: 0.25, h: 0.3 },
          score: 0.99,
          landmarks: [
            { x: 40, y: 35 },
            { x: 65, y: 35 },
            { x: 52, y: 48 },
            { x: 43, y: 58 },
            { x: 62, y: 58 },
          ],
          embedding: [1, 0, 0, 0],
        },
      ],
    }

    await runWysiwygE2e(
      t,
      {
        initialMarkdown: dayDoc,
        tempPrefix: 'sky-photos-rename-e2e-',
        file: 'time/2026/W24/06-14/journal_Park-Walk.md',
        files: PEOPLE,
        store: true,
        media: (_notebookBaseDir, userDataDir) => ({
          skyLocalDir: path.join(userDataDir, 'sky-local'),
          cacheDir: path.join(userDataDir, 'preview-cache'),
          platform: 'darwin',
          readPhotosConfig: () => ({
            faceRecognition: true,
            faceModel: 'buffalo_l',
            autoDescribe: true,
            firstNamesInFilenames: true,
          }),
          describeCaller: async (_jpeg, _signal, peopleFirstNames) => {
            if (peopleFirstNames?.length === 2) {
              return JSON.stringify({
                sceneSummary: `${peopleFirstNames[0]} and ${peopleFirstNames[1]} at the park`,
                caption: `${peopleFirstNames[0]} and ${peopleFirstNames[1]} smiling at the park.`,
              })
            }
            if (peopleFirstNames?.length === 1) {
              return JSON.stringify({
                sceneSummary: `${peopleFirstNames[0]} at the park`,
                caption: `${peopleFirstNames[0]} flying a kite at the park.`,
              })
            }
            return JSON.stringify({
              sceneSummary: 'Red kite over park hill',
              caption: 'Flying the red kite over the hill.',
            })
          },
          faceEngine: () => fakeEngine,
        }),
      },
      async ({ page, origin, file, relativePath, userDataDir, errors }) => {
        const dayFilesDir = path.join(userDataDir, 'attachments/2026/06/14')
        await mkdir(dayFilesDir, { recursive: true })
        await writeFile(path.join(dayFilesDir, 'IMG_4821.jpg'), await makeTestJpeg(200, 90, 75))
        const modelDir = path.join(userDataDir, 'sky-local', 'models', 'face', 'buffalo_l')
        await mkdir(modelDir, { recursive: true })
        const stubBytes = Buffer.alloc(2048, 1)
        await writeFile(path.join(modelDir, 'det_10g.onnx'), stubBytes)
        await writeFile(path.join(modelDir, 'w600k_r50.onnx'), stubBytes)

        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(`${origin}/explorer/${relativePath}`)
        await page.waitForSelector('.sky-rail .sky-files-media-card[data-file="IMG_4821.jpg"]')

        // 1. Open photo and identify Jane via face recognition -> auto-renames naturally to 2026-06-14_Jane-at-the-park.jpg.
        await page.click('.sky-files-media-card[data-file="IMG_4821.jpg"] .sky-files-media-name')
        await page.waitForSelector('.sky-mv-head')
        await page.locator('.sky-mv-face-card').getByRole('button', { name: 'Name person' }).click()
        await page.locator('.sky-mv-face-card input[placeholder="Search People…"]').fill('Jane')
        await page.locator('.sky-mv-face-card .sky-mv-picker-opt', { hasText: 'Jane Doe' }).click()
        await page.locator('.sky-mv-title', { hasText: '2026-06-14_Jane-at-the-park.jpg' }).waitFor()
        const afterJaneTitle = await page.title()

        // 2. Tag a second person (Maya Lin) -> auto-renames naturally to 2026-06-14_Jane-and-Maya-at-the-park.jpg.
        await page.locator('.sky-mv-details input[placeholder="Tag a person…"]').fill('Maya')
        await page.locator('.sky-mv-details .sky-mv-picker-opt', { hasText: 'Maya Lin' }).click()
        await page.locator('.sky-mv-title', { hasText: '2026-06-14_Jane-and-Maya-at-the-park.jpg' }).waitFor()

        // 3. Click Undo -> reverts back to 2026-06-14_Jane-at-the-park.jpg.
        await page.locator('.sky-mv-status').getByRole('button', { name: 'Undo' }).click()
        await page.locator('.sky-mv-title', { hasText: '2026-06-14_Jane-at-the-park.jpg' }).waitFor()

        // 4. Manual rename (omitting .jpg keeps extension) -> 2026-06-14_Park-Highlight.jpg.
        await page.locator('.sky-mv-details').getByRole('button', { name: 'Rename', exact: true }).click()
        const input = page.locator('.sky-mv-rename-form input')
        await input.fill('2026-06-14_Park-Highlight')
        await input.press('Enter')
        await page.locator('.sky-mv-title', { hasText: '2026-06-14_Park-Highlight.jpg' }).waitFor()

        await page.keyboard.press('Escape')
        await page.waitForSelector('.sky-rail .sky-files-media-card[data-file="2026-06-14_Park-Highlight.jpg"]')

        const savedDisk = await readMarkdownFromDisk(file)
        assert({
          given:
            'a journal entry with IMG_4821.jpg renamed after identifying Jane, adding Maya, undoing, and manually renaming',
          should:
            'auto-rename on person identification, update title/rail/frontmatter/inline links, undo cleanly, and preserve extension on manual rename',
          actual: {
            afterJaneTitle,
            oldGone: !existsSync(path.join(dayFilesDir, 'IMG_4821.jpg')),
            finalExists: existsSync(path.join(dayFilesDir, '2026-06-14_Park-Highlight.jpg')),
            hasFinalYaml: savedDisk.includes('file: 2026-06-14_Park-Highlight.jpg'),
            hasFinalInline: savedDisk.includes('![Park photo](2026-06-14_Park-Highlight.jpg)'),
            hasBothPeople: savedDisk.includes('rel: Jane Doe, Maya Lin'),
            errors,
          },
          expected: {
            afterJaneTitle: 'sky · 2026-06-14_Jane-at-the-park.jpg · Park Walk',
            oldGone: true,
            finalExists: true,
            hasFinalYaml: true,
            hasFinalInline: true,
            hasBothPeople: true,
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'photos — pulled-in message images stay distinct from dragged document files in Explorer and MediaViewer',
    timeout: 45000,
  },
  async (t) => {
    const slackDoc = `---
from: Jane Doe
to: "#eng"
when: 2026-06-14 12:01
medium: Slack
summary: Workspace Updates
attachments:
  - file: workspace-updates/status_board.jpg
---

# Workspace Updates

## Conversation

### 2026-06-14 12:01 - **Jane Doe**

Sharing the weekly status board.

[status_board.jpg](#attachment-slack-F0STATUS)

## Attachments

<a id="attachment-slack-F0STATUS"></a>

### status_board.jpg

[Original file](<workspace-updates/status_board.jpg>)
`
    let faceCalls = 0
    const revealed: string[] = []
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: slackDoc,
        tempPrefix: 'sky-photos-message-origin-e2e-',
        file: 'time/2026/W24/06-14/actions/messages/12-01_slack_Jane-to-eng_Workspace-Updates.md',
        files: PEOPLE,
        store: true,
        media: (_notebookBaseDir, userDataDir) => ({
          skyLocalDir: path.join(userDataDir, 'sky-local'),
          cacheDir: path.join(userDataDir, 'preview-cache'),
          platform: 'darwin',
          readPhotosConfig: () => ({
            faceRecognition: true,
            faceModel: 'buffalo_l',
            autoDescribe: true,
            firstNamesInFilenames: true,
          }),
          reveal: async (filePath) => {
            revealed.push(path.basename(filePath))
            return { ok: true, label: 'Show in Finder' }
          },
          faceEngine: () => ({
            modelId: 'buffalo_l',
            detectAndEmbed: async () => {
              faceCalls++
              return []
            },
          }),
        }),
      },
      async ({ page, origin, relativePath, userDataDir, errors }) => {
        const msgFilesDir = path.join(userDataDir, 'attachments/2026/06/14/workspace-updates')
        await mkdir(msgFilesDir, { recursive: true })
        await writeFile(path.join(msgFilesDir, 'status_board.jpg'), await makeTestJpeg(120, 140, 210))

        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(`${origin}/explorer/${relativePath}`)
        await page.waitForSelector('.sky-rail .sky-files-message-row[data-origin="message"]')

        const draggedCardCount = await page.locator('.sky-rail .sky-files-media-card').count()
        const originNote = await page.locator('.sky-rail .sky-files-origin-note').textContent()

        // Open pulled-in message image in MediaViewer: read-only, Show in Finder works, no Rename/Caption/People/Faces.
        await page.click('.sky-rail .sky-files-message-btn')
        await page.waitForSelector('.sky-mv-head')
        await page.locator('.sky-mv-details [data-origin="message"]').waitFor()
        await page.locator('.sky-mv-head').getByRole('button', { name: 'Show in Finder' }).click()
        await page.locator('.sky-mv-status').waitFor()

        const viewerHasRename = await page.locator('.sky-mv-details').getByRole('button', { name: 'Rename' }).count()
        const viewerHasCaption = await page.locator('.sky-mv-details').getByText('Caption', { exact: true }).count()
        const viewerHasFaces = await page
          .locator('.sky-mv-details')
          .getByText('Face Recognition', { exact: true })
          .count()

        await page.keyboard.press('Escape')

        assert({
          given: 'a Slack message capture opened in Explorer',
          should:
            'show compact message-origin rows instead of dragged-photo tiles, open read-only with Show in Finder, and never invoke face detection or rename UI',
          actual: {
            draggedCardCount,
            originNote: originNote?.trim(),
            revealed,
            viewerHasRename,
            viewerHasCaption,
            viewerHasFaces,
            faceCalls,
            errors,
          },
          expected: {
            draggedCardCount: 0,
            originNote: 'Pulled in from this message (inline archive).',
            revealed: ['status_board.jpg'],
            viewerHasRename: 0,
            viewerHasCaption: 0,
            viewerHasFaces: 0,
            faceCalls: 0,
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'photos — EXIF GPS shows location, map links, one-click city tagging in MediaViewer, and auto-tags city on drop',
    timeout: 45000,
  },
  async (t) => {
    const gpsDoc = `---
when: 2026-06-14
summary: Paris Walk
attachments:
  - file: 2026-06-14_Tower-View.jpg
---

# Paris Walk

Walking along the river in the afternoon.
`
    const parisGps = {
      latRef: 'N' as const,
      lat: '48/1 51/1 3013/100',
      lngRef: 'E' as const,
      lng: '2/1 17/1 4013/100',
    }
    const parisGeography = {
      kind: 'city' as const,
      name: 'Paris',
      country: 'FR',
      coordinates: { latitude: 48.8566, longitude: 2.3522 },
      googlePlaceId: 'ChIJParisTest',
    }

    await runWysiwygE2e(
      t,
      {
        initialMarkdown: gpsDoc,
        tempPrefix: 'sky-photos-gps-e2e-',
        files: PEOPLE,
        store: true,
        now: new ZonedDateTime('2026-06-14 14:35', 'UTC'),
        places: {
          maps: {
            config: async () => ({ browserKey: '', mapId: '', searchAvailable: true, configurable: true }),
            configure: async () => ({ browserKey: '', mapId: '', searchAvailable: true, configurable: true }),
            search: async () => [],
            detail: async () => {
              throw new Error('unused')
            },
            locate: async () => parisGeography,
            reverseGeocode: async () => parisGeography,
          },
        },
        media: (_notebookBaseDir, userDataDir) => ({
          skyLocalDir: path.join(userDataDir, 'sky-local'),
          cacheDir: path.join(userDataDir, 'preview-cache'),
          platform: 'darwin',
          readPhotosConfig: () => ({
            faceRecognition: false,
            faceModel: 'buffalo_l',
            autoDescribe: true,
            firstNamesInFilenames: true,
          }),
          describeCaller: async () =>
            JSON.stringify({
              sceneSummary: 'Iron tower above park trees',
              caption: 'Afternoon view of the iron tower above the trees.',
            }),
        }),
      },
      async ({ page, origin, file, errors }) => {
        const notesDir = path.dirname(file)
        const notebookRoot = path.dirname(notesDir)
        await mkdir(notesDir, { recursive: true })
        await writeFile(
          path.join(notesDir, '2026-06-14_Tower-View.jpg'),
          await makeTestJpeg(140, 155, 190, '2026:06:14 14:35:00', parisGps),
        )

        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(`${origin}/explorer/notes/preview.md`)
        await page.waitForSelector('.sky-rail .sky-files-media-card[data-file="2026-06-14_Tower-View.jpg"]')

        // 1. Open existing GPS photo -> Location section shows coordinates, Apple/Google Maps links, and Tag Paris, France.
        await page.click('.sky-files-media-card[data-file="2026-06-14_Tower-View.jpg"] .sky-files-media-name')
        await page.waitForSelector('.sky-mv-sec[data-section="location"]')
        await page
          .locator('.sky-mv-sec[data-section="location"]')
          .getByRole('button', { name: 'Tag Paris, France' })
          .waitFor()
        const coordsText = (await page.locator('a.sky-mv-coords').textContent())?.trim()
        const coordsHref = await page.locator('a.sky-mv-coords').getAttribute('href')
        const appleMapsHref = await page
          .locator('.sky-mv-sec[data-section="location"]')
          .getByRole('link', { name: 'Apple Maps' })
          .getAttribute('href')
        const googleMapsHref = await page
          .locator('.sky-mv-sec[data-section="location"]')
          .getByRole('link', { name: 'Google Maps' })
          .getAttribute('href')

        // 2. Click Tag Paris, France -> creates places/locations/FR/Paris.md and writes rel: places/FR/Paris.
        await page
          .locator('.sky-mv-sec[data-section="location"]')
          .getByRole('button', { name: 'Tag Paris, France' })
          .click()
        await page.locator('.sky-mv-status', { hasText: 'Tagged Paris, France' }).waitFor()
        await page.locator('.sky-mv-rel-chip a[href="/places/FR/Paris"]', { hasText: 'Paris, France' }).waitFor()
        await page.keyboard.press('Escape')
        await page.locator('.sky-mv-head').waitFor({ state: 'detached' })

        // 3. Drop a new GPS-tagged camera photo -> auto-renames with EXIF timestamp AND auto-tags places/FR/Paris.
        const droppedGpsBytes = [...(await makeTestJpeg(170, 145, 120, '2026:06:14 16:10:00', parisGps))]
        await page.evaluate((bytes) => {
          const sec = document.querySelector<HTMLElement>('.sky-rail .sky-rail-sec[data-section="files"]')!
          const dt = new DataTransfer()
          dt.items.add(new File([new Uint8Array(bytes)], 'IMG_4833.jpg', { type: 'image/jpeg' }))
          sec.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }))
          sec.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
          sec.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
        }, droppedGpsBytes)
        const expectedDrop = '2026-06-14_16-10_Iron-tower-above-park-trees.jpg'
        await page.locator('.sky-mv-title', { hasText: expectedDrop }).waitFor()
        await page.locator('.sky-mv-rel-chip a[href="/places/FR/Paris"]').waitFor()
        await page.keyboard.press('Escape')

        const savedDisk = await readMarkdownFromDisk(file)
        const parisFileExists = existsSync(path.join(notebookRoot, 'places/locations/FR/Paris.md'))

        assert({
          given: 'an existing GPS photo tagged via MediaViewer and a newly dropped GPS photo',
          should:
            'display EXIF coordinates and map links, create the city Place record, tag places/FR/Paris in frontmatter, and auto-tag on drop',
          actual: {
            coordsText,
            coordsHrefOpensGoogleMaps: Boolean(
              coordsHref?.startsWith('https://www.google.com/maps/') && coordsHref.includes('48.858369'),
            ),
            hasAppleMapsCoords: Boolean(
              (appleMapsHref?.startsWith('maps://?ll=') || appleMapsHref?.startsWith('https://maps.apple.com/?ll=')) &&
              appleMapsHref.includes('48.858369,2.294481'),
            ),
            hasGoogleMapsCoords: Boolean(googleMapsHref?.includes('48.858369')),
            parisFileExists,
            savedHasPlaceRef: savedDisk.includes('places/FR/Paris'),
            savedHasDroppedFile: savedDisk.includes(expectedDrop),
            errors,
          },
          expected: {
            coordsText: '48.85837, 2.29448',
            coordsHrefOpensGoogleMaps: true,
            hasAppleMapsCoords: true,
            hasGoogleMapsCoords: true,
            parisFileExists: true,
            savedHasPlaceRef: true,
            savedHasDroppedFile: true,
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'photos — Person page shows sectioned Recent Photos above Recent Activity, hides when empty, and opens MediaViewer with From link',
    timeout: 45000,
  },
  async (t) => {
    const octJournal = [
      '---',
      'title: Lake Weekend',
      'attachments:',
      '  - file: 2026-10-18_16-42_Dock-Golden-Hour.jpg',
      '    rel: [Jane Doe, places/US/VT/Burlington]',
      '    caption: Evening light by the boats.',
      '  - file: 2026-10-04_10-15_Church-Street-Coffee.jpg',
      '    rel: [Jane Doe, places/US/VT/Burlington]',
      '---',
      '',
      'Great fall weekend by the lake.',
    ].join('\n')

    const junJournal = [
      '---',
      'title: Afternoon Walk in Paris',
      'attachments:',
      '  - file: 2026-06-14_18-05_Bookshop-Stroll.jpg',
      '    rel: [Jane Doe, places/FR/Paris]',
      '---',
      '',
      'Golden hour walk past the bookshops.',
    ].join('\n')

    const slackMessage = [
      '---',
      'summary: Slack screenshot',
      'attachments:',
      '  - file: pulled-screenshot.jpg',
      '    rel: Jane Doe',
      '---',
      '',
      'Pulled in from a message.',
    ].join('\n')

    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'sky-person-photos-e2e-',
        file: 'time/2026/W42/10-18/journal/Lake-Weekend.md',
        initialMarkdown: octJournal,
        store: true,
        people: true,
        places: {},
        now: new ZonedDateTime('2026-10-20 10:00', 'America/Chicago'),
        files: {
          'people/Jane-Doe.md': '---\nname: Jane Doe\ntitle: Design Director\n---\n\nLeads design at Northstar.\n',
          'people/Alex-Rivera.md': '---\nname: Alex Rivera\ntitle: Engineer\n---\n\nWorks on systems.\n',
          'places/locations/US/VT.md': '---\nname: Vermont\nkind: region\n---\n',
          'places/locations/US/VT/Burlington.md': '---\nname: Burlington\nkind: city\nparent: places/US/VT\n---\n',
          'places/locations/FR/Paris.md': '---\nname: Paris\nkind: city\n---\n',
          'time/2026/W24/06-14/journal/Afternoon-Walk-in-Paris.md': junJournal,
          'time/2026/W42/10-19/actions/messages/10-00_slack_Jane-Note.md': slackMessage,
        },
        media: () => ({
          readPhotosConfig: () => ({
            faceRecognition: false,
            faceModel: 'buffalo_l',
            autoDescribe: false,
            firstNamesInFilenames: false,
          }),
        }),
      },
      async ({ page, origin, file, errors }) => {
        const notebookRoot = path.resolve(path.dirname(file), '../../../../..')
        const octDir = path.dirname(file)
        const junDir = path.join(notebookRoot, 'time/2026/W24/06-14/journal')
        const msgDir = path.join(notebookRoot, 'time/2026/W42/10-19/actions/messages')
        await writeFile(path.join(octDir, '2026-10-18_16-42_Dock-Golden-Hour.jpg'), await makeTestJpeg(165, 130, 110))
        await writeFile(
          path.join(octDir, '2026-10-04_10-15_Church-Street-Coffee.jpg'),
          await makeTestJpeg(135, 155, 120),
        )
        await writeFile(path.join(junDir, '2026-06-14_18-05_Bookshop-Stroll.jpg'), await makeTestJpeg(150, 140, 175))
        await writeFile(path.join(msgDir, 'pulled-screenshot.jpg'), await makeTestJpeg(90, 90, 90))

        await page.setViewportSize({ width: 1400, height: 900 })

        // 1. Person with zero linked photos must not show a Recent Photos section.
        await page.goto(`${origin}/people/alex-rivera`)
        await page.locator('h1', { hasText: 'Alex Rivera' }).waitFor()
        const alexHasPhotosSection = await page.locator('.sky-people-photos').count()

        // 2. Person with linked photos shows sectioned Recent Photos ABOVE Recent Activity.
        await page.goto(`${origin}/people/jane-doe`)
        await page.locator('h1', { hasText: 'Jane Doe' }).waitFor()
        await page.locator('#sky-people-photos-heading').waitFor()

        const layoutInfo = await page.evaluate(() => {
          const photosSec = document.querySelector('.sky-people-photos')
          const activityHeading = [...document.querySelectorAll('h2')].find((el) =>
            el.textContent?.includes('Recent Activity'),
          )
          const dividers = [...document.querySelectorAll('.sky-people-photo-divider-label')].map((el) =>
            [...el.children]
              .map((child) => child.textContent?.trim())
              .filter(Boolean)
              .join(' '),
          )
          const tiles = document.querySelectorAll('.sky-people-photo-btn').length
          const photosBeforeActivity = Boolean(
            photosSec &&
            activityHeading &&
            (photosSec.compareDocumentPosition(activityHeading) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
          )
          return {
            countText: document.querySelector('#sky-people-photos-heading .sky-people-count')?.textContent?.trim(),
            dividers,
            tiles,
            photosBeforeActivity,
          }
        })

        // 3. Click first photo -> opens MediaViewer with synced title, From entry link, and editable caption.
        const titleBefore = await page.title()
        await page.locator('.sky-people-photo-btn').first().click()
        await page.locator('.sky-mv-title', { hasText: '2026-10-18_16-42_Dock-Golden-Hour.jpg' }).waitFor()
        const titleOpen = await page.title()
        const fromTitle = (await page.locator('.sky-mv-source-title').textContent())?.replace('↗', '').trim()

        // Edit caption from the Person page viewer and verify persistence to the source journal markdown.
        const captionBox = page.locator('.sky-mv-details textarea')
        await captionBox.fill('Updated from Jane profile viewer.')
        await page.locator('.sky-mv-details').getByRole('button', { name: 'Save caption' }).click()
        await page.locator('.sky-mv-status', { hasText: 'Caption saved' }).waitFor()

        // Close viewer -> browser tab title restores.
        await page.keyboard.press('Escape')
        await page.locator('.sky-mv-head').waitFor({ state: 'detached' })
        const titleAfterClose = await page.title()

        // Re-open third photo (Paris) and click Open entry -> navigates to source document.
        await page.locator('.sky-people-photo-btn').nth(2).click()
        await page.locator('.sky-mv-title', { hasText: '2026-06-14_18-05_Bookshop-Stroll.jpg' }).waitFor()
        await page.locator('.sky-mv-details').getByRole('link', { name: 'Open entry ↗' }).click()
        await page.waitForURL('**/explorer/time/2026/W24/06-14/journal/Afternoon-Walk-in-Paris.md')
        const navigatedPath = new URL(page.url()).pathname

        const updatedDisk = await readMarkdownFromDisk(file)

        assert({
          given: 'Person pages with and without linked photos across multiple months and cities',
          should:
            'hide Recent Photos when empty, lead with Month · City sections above Recent Activity when populated, open MediaViewer with From link and title sync, persist caption edits, and navigate to source entry',
          actual: {
            alexHasPhotosSection,
            layoutInfo,
            titleBefore,
            titleOpen,
            titleAfterClose,
            fromTitle,
            captionSavedToDisk: updatedDisk.includes('Updated from Jane profile viewer.'),
            navigatedPath,
            errors,
          },
          expected: {
            alexHasPhotosSection: 0,
            layoutInfo: {
              countText: '3',
              dividers: ['Oct 2026 · Burlington, VT', 'Jun 2026 · Paris, France'],
              tiles: 3,
              photosBeforeActivity: true,
            },
            titleBefore: 'sky · Jane Doe',
            titleOpen: 'sky · 2026-10-18_16-42_Dock-Golden-Hour.jpg · Jane Doe',
            titleAfterClose: 'sky · Jane Doe',
            fromTitle: 'Lake Weekend',
            captionSavedToDisk: true,
            navigatedPath: '/explorer/time/2026/W24/06-14/journal/Afternoon-Walk-in-Paris.md',
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'photos — dropping a short video auto-captions and auto-names it, and tagging people auto-renames the video with Undo',
    timeout: 45000,
  },
  async (t) => {
    const dayDoc = `---
when: 2026-06-16
summary: Kite Video Afternoon
attachments: []
---

# Kite Video Afternoon

Testing short video drops.
`

    await runWysiwygE2e(
      t,
      {
        initialMarkdown: dayDoc,
        tempPrefix: 'sky-photos-video-e2e-',
        file: 'time/2026/W24/06-16/journal_Kite-Video.md',
        files: PEOPLE,
        store: true,
        media: (_notebookBaseDir, userDataDir) => ({
          skyLocalDir: path.join(userDataDir, 'sky-local'),
          cacheDir: path.join(userDataDir, 'preview-cache'),
          platform: 'darwin',
          readPhotosConfig: () => ({
            faceRecognition: false,
            faceModel: 'buffalo_l',
            autoDescribe: true,
            firstNamesInFilenames: true,
          }),
          describeCaller: async (_jpeg, _signal, peopleFirstNames) => {
            if (peopleFirstNames?.length === 2) {
              return JSON.stringify({
                sceneSummary: `${peopleFirstNames[0]} and ${peopleFirstNames[1]} launching a red kite`,
                caption: `${peopleFirstNames[0]} and ${peopleFirstNames[1]} launch a red kite over the hill.`,
              })
            }
            if (peopleFirstNames?.length === 1) {
              return JSON.stringify({
                sceneSummary: `${peopleFirstNames[0]} launching a red kite`,
                caption: `${peopleFirstNames[0]} launches a red kite over the hill.`,
              })
            }
            return JSON.stringify({
              sceneSummary: 'Red kite launch on hill',
              caption: 'Launching a red kite across the grassy hill.',
            })
          },
        }),
      },
      async ({ page, origin, file, relativePath, userDataDir, errors }) => {
        const dayFilesDir = path.join(userDataDir, 'attachments/2026/06/16')
        await mkdir(dayFilesDir, { recursive: true })

        const datedMp4 = path.join(userDataDir, 'dated-clip.mp4')
        await runFfmpeg(
          'ffmpeg',
          [
            '-y',
            '-f',
            'lavfi',
            '-i',
            'testsrc=size=160x120:rate=10:duration=2',
            '-c:v',
            'libx264',
            '-pix_fmt',
            'yuv420p',
            '-movflags',
            'use_metadata_tags',
            '-metadata',
            'com.apple.quicktime.creationdate=2026-06-14T15:20:00-0500',
            datedMp4,
          ],
          { describe: 'generate dated mp4 test clip' },
        )
        const plainMp4 = path.join(userDataDir, 'plain-clip.mp4')
        await runFfmpeg(
          'ffmpeg',
          [
            '-y',
            '-f',
            'lavfi',
            '-i',
            'color=c=green:s=160x120:d=2',
            '-c:v',
            'libx264',
            '-pix_fmt',
            'yuv420p',
            plainMp4,
          ],
          { describe: 'generate plain mp4 test clip' },
        )

        const datedBytes = [...(await readFile(datedMp4))]
        const plainBytes = [...(await readFile(plainMp4))]

        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(`${origin}/explorer/${relativePath}`)
        await page.locator('.sky-rail .sky-rail-sec[data-section="files"][data-files-drop]').waitFor()

        // 1. Drop camera-default short video -> auto-renames with QuickTime capture timestamp,
        //    auto-saves caption in YAML, and opens MediaViewer with video + Suggest buttons.
        await page.evaluate((bytes) => {
          const sec = document.querySelector<HTMLElement>('.sky-rail .sky-rail-sec[data-section="files"]')!
          const dt = new DataTransfer()
          dt.items.add(new File([new Uint8Array(bytes)], 'IMG_4821.mp4', { type: 'video/mp4' }))
          sec.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }))
          sec.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
          sec.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
        }, datedBytes)

        const initialDroppedName = '2026-06-14_15-20_Red-kite-launch-on-hill.mp4'
        await page.locator('.sky-mv-title', { hasText: initialDroppedName }).waitFor()
        const initialCaptionValue = await page.locator('.sky-mv-details textarea').inputValue()
        const hasSuggestName = await page
          .locator('.sky-mv-details')
          .getByRole('button', { name: 'Suggest name' })
          .count()
        const hasSuggestCaption = await page
          .locator('.sky-mv-details')
          .getByRole('button', { name: 'Suggest caption' })
          .count()
        await page.locator('.sky-mv-meta-line', { hasText: 'Duration' }).waitFor()

        // 2. Tag Jane Doe -> auto-renames the video to include Jane AND auto-updates the caption with Jane's name.
        await page.locator('.sky-mv-details input[placeholder="Tag a person…"]').fill('Jane')
        await page.locator('.sky-mv-details .sky-mv-picker-opt', { hasText: 'Jane Doe' }).click()
        const janeVideoName = '2026-06-14_15-20_Jane-launching-a-red-kite.mp4'
        await page.locator('.sky-mv-title', { hasText: janeVideoName }).waitFor()
        const titleAfterJane = await page.title()
        await page.waitForFunction(
          (expected) => document.querySelector<HTMLTextAreaElement>('.sky-mv-details textarea')?.value === expected,
          'Jane launches a red kite over the hill.',
        )

        // 3. Tag Maya Lin -> auto-renames to Jane-and-Maya & updates caption, then Undo reverts both to Jane.
        await page.locator('.sky-mv-details input[placeholder="Tag a person…"]').fill('Maya')
        await page.locator('.sky-mv-details .sky-mv-picker-opt', { hasText: 'Maya Lin' }).click()
        const janeMayaVideoName = '2026-06-14_15-20_Jane-and-Maya-launching-a-red-kite.mp4'
        await page.locator('.sky-mv-title', { hasText: janeMayaVideoName }).waitFor()

        await page.locator('.sky-mv-status').getByRole('button', { name: 'Undo' }).click()
        await page.locator('.sky-mv-title', { hasText: janeVideoName }).waitFor()
        await page.waitForFunction(
          (expected) => document.querySelector<HTMLTextAreaElement>('.sky-mv-details textarea')?.value === expected,
          'Jane launches a red kite over the hill.',
        )
        await page.keyboard.press('Escape')
        await page.locator('.sky-mv-head').waitFor({ state: 'detached' })

        // 4. Drop custom-named short video -> preserves custom filename AND auto-captions it in YAML.
        await page.evaluate((bytes) => {
          const sec = document.querySelector<HTMLElement>('.sky-rail .sky-rail-sec[data-section="files"]')!
          const dt = new DataTransfer()
          dt.items.add(new File([new Uint8Array(bytes)], 'Park-Highlight.mp4', { type: 'video/mp4' }))
          sec.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }))
          sec.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
          sec.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
        }, plainBytes)

        await page.locator('.sky-mv-title', { hasText: 'Park-Highlight.mp4' }).waitFor()
        const customCaptionValue = await page.locator('.sky-mv-details textarea').inputValue()
        await page.keyboard.press('Escape')
        await page.locator('.sky-mv-head').waitFor({ state: 'detached' })

        const savedDisk = await readMarkdownFromDisk(file)
        const savedEntries = readAttachmentEntries(splitFrontmatter(savedDisk).frontmatter ?? '')
        const janeEntry = savedEntries.find((e) => e.file === janeVideoName)
        const customEntry = savedEntries.find((e) => e.file === 'Park-Highlight.mp4')

        assert({
          given:
            'short camera-default and custom-named videos dropped onto Files and tagged with people in MediaViewer',
          should:
            'auto-caption on drop, rename camera-default videos with capture timestamp, auto-update filename on person tags with Undo, and preserve custom filenames',
          actual: {
            initialCaptionValue,
            hasSuggestName,
            hasSuggestCaption,
            titleAfterJane,
            customCaptionValue,
            janeVideoOnDisk: existsSync(path.join(dayFilesDir, janeVideoName)),
            customVideoOnDisk: existsSync(path.join(dayFilesDir, 'Park-Highlight.mp4')),
            janeEntry,
            customEntry,
            errors,
          },
          expected: {
            initialCaptionValue: 'Launching a red kite across the grassy hill.',
            hasSuggestName: 1,
            hasSuggestCaption: 1,
            titleAfterJane: 'sky · 2026-06-14_15-20_Jane-launching-a-red-kite.mp4 · Kite Video Afternoon',
            customCaptionValue: 'Launching a red kite across the grassy hill.',
            janeVideoOnDisk: true,
            customVideoOnDisk: true,
            janeEntry: {
              file: janeVideoName,
              rel: ['Jane Doe', 'Maya Lin'],
              caption: 'Jane launches a red kite over the hill.',
            },
            customEntry: {
              file: 'Park-Highlight.mp4',
              rel: [],
              caption: 'Launching a red kite across the grassy hill.',
            },
            errors: [],
          },
        })
      },
    )
  },
)
