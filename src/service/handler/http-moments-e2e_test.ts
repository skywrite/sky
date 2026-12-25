// End-to-end browser verification for Personal Moments:
// - Day page hides the Moments block when empty while offering Add moment
// - Photo-first drop on `/<ymd>/moments/new` creates the Moment file immediately with EXIF time & GPS place
// - Gallery opens MediaViewer with tab title sync, tags a person in the photo, and offers one-click Who promotion
// - Returning to the Day page shows the Moments block with thumbnails, and direct URL reload works cleanly

import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'
import * as config from '#config'
import runFfmpeg from '#lib/media/ffmpeg/runFfmpeg.ts'
import { dayDir, dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { Instant, PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'
import { createImportHost } from './import/createImportHost.ts'

const DAY = new PlainDate('2026-06-14')
const DAY_FILE = `time/${dayFile(DAY)}`
const DAY_MD = `---
started: 08:00
tz: UTC
---

# **2026-06-14 - Sun**

## Professional Complete
-

## Personal Complete
-
`

const PARIS_GPS = {
  latRef: 'N' as const,
  lat: '48/1 51/1 3013/100',
  lngRef: 'E' as const,
  lng: '2/1 17/1 4013/100',
}

const PARIS_GEO = {
  kind: 'city' as const,
  name: 'Paris',
  country: 'FR',
  coordinates: { latitude: 48.8566, longitude: 2.3522 },
  googlePlaceId: 'ChIJParisMomentTest',
}

async function makePhoto(): Promise<Buffer> {
  return await sharp({ create: { width: 160, height: 120, channels: 3, background: { r: 210, g: 130, b: 90 } } })
    .jpeg({ quality: 85 })
    .withExif({
      IFD2: { DateTimeOriginal: '2026:06:14 15:42:00' },
      IFD3: {
        GPSLatitudeRef: PARIS_GPS.latRef,
        GPSLatitude: PARIS_GPS.lat,
        GPSLongitudeRef: PARIS_GPS.lngRef,
        GPSLongitude: PARIS_GPS.lng,
      },
    })
    .toBuffer()
}

test(
  {
    name: 'moments — hidden until created, photo-first drop with EXIF/GPS/MediaViewer, Who promotion, and Day thumbnails',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: DAY_MD,
        tempPrefix: 'sky-moments-e2e-',
        file: DAY_FILE,
        day: true,
        store: true,
        now: new ZonedDateTime('2026-06-14 09:00', 'UTC'),
        files: {
          'people/Jane-Doe.md': '---\nname: Jane Doe\norg: Acme\n---\n',
        },
        places: {
          maps: {
            config: async () => ({ browserKey: '', mapId: '', searchAvailable: true, configurable: true }),
            configure: async () => ({ browserKey: '', mapId: '', searchAvailable: true, configurable: true }),
            search: async () => [],
            detail: async () => {
              throw new Error('unused')
            },
            locate: async () => PARIS_GEO,
            reverseGeocode: async () => PARIS_GEO,
          },
        },
        media: (_base, userDataDir) => ({
          skyLocalDir: path.join(userDataDir, 'sky-local'),
          cacheDir: path.join(userDataDir, 'preview-cache'),
          platform: 'darwin',
          readPhotosConfig: () => ({
            faceRecognition: false,
            faceModel: 'buffalo_l',
            autoDescribe: true,
            firstNamesInFilenames: false,
          }),
          describeCaller: async (_jpeg, _signal, peopleFirstNames) =>
            JSON.stringify(
              peopleFirstNames?.length
                ? {
                    sceneSummary: `${peopleFirstNames.join(' and ')} flying a red kite`,
                    caption: `${peopleFirstNames.join(' and ')} flying the red kite on the ridge.`,
                  }
                : {
                    sceneSummary: 'Red kite over the park hill',
                    caption: 'Flying the red kite together on the ridge.',
                  },
            ),
          enrichMomentTags: async (input) =>
            input.who?.includes('Jane Doe') ? 'Family/Outdoors; Personal/Friends' : 'Family/Outdoors',
        }),
      },
      async ({ page, origin, file, userDataDir, errors }) => {
        await page.setViewportSize({ width: 1400, height: 900 })

        // 1. Day page starts with NO Moments block, and offers Add moment.
        await page.goto(`${origin}/${DAY.ymd}`)
        await page.locator('.sky-day-moment-link', { hasText: 'Add moment' }).waitFor()
        const emptyMomentsBlockCount = await page.locator('.sky-block-head', { hasText: 'Moments' }).count()

        // 2. Click Add moment -> navigates to /<ymd>/moments/new with proper tab title.
        await page.locator('.sky-day-moment-link').click()
        await page.waitForURL(`${origin}/${DAY.ymd}/moments/new`)
        await page.locator('.sky-moment-drop-empty').waitFor()
        const newMomentTitle = await page.title()

        // 3. Drop an EXIF+GPS photo directly onto the blank Moment gallery (no title typed first!).
        const photoBytes = [...(await makePhoto())]
        await page.evaluate((bytes) => {
          const gallery = document.querySelector<HTMLElement>('.sky-moment-gallery')!
          const dt = new DataTransfer()
          dt.items.add(new File([new Uint8Array(bytes)], 'Kite-Afternoon.jpg', { type: 'image/jpeg' }))
          gallery.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }))
          gallery.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
          gallery.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
        }, photoBytes)

        const expectedBase = '2026-06-14_15-42_Kite-Afternoon.jpg'
        const expectedPhoto = `moments/Kite-Afternoon/${expectedBase}`
        await page.locator(`.sky-moment-card[data-file="${expectedPhoto}"]`).waitFor()
        await page.waitForURL(`${origin}/${DAY.ymd}/moments/Kite-Afternoon`)
        await page.locator('.sky-head-count', { hasText: 'Saved' }).waitFor()
        const savedMomentTitle = await page.title()

        // 4. Open photo in MediaViewer -> tab title updates, tag Jane Doe in photo rel: -> caption auto-updates too.
        const railVisualFileCount = await page.locator('.sky-rail .sky-files-media-card').count()
        const invalidWhenHintCount = await page.locator('.sky-prop-hint.bad').count()
        await page.locator(`.sky-moment-card[data-file="${expectedPhoto}"] .sky-moment-thumb`).click()
        await page.waitForSelector('.sky-mv-head')
        const viewerTitle = await page.title()
        await page.locator('.sky-mv-details input[placeholder="Tag a person…"]').fill('Jane')
        await page.locator('.sky-mv-details .sky-mv-picker-opt', { hasText: 'Jane Doe' }).click()
        await page.locator('.sky-mv-rel-chip', { hasText: 'Jane Doe' }).waitFor()
        await page.locator('.sky-mv-status', { hasText: 'Updated caption' }).waitFor()
        await page.keyboard.press('Escape')
        await page.locator('.sky-mv-head').waitFor({ state: 'detached' })
        const restoredTitle = await page.title()

        // 5. Jane Doe is automatically linked in the Moment's who: (no extra Add to Who click needed)
        //    and live tag enrichment populates tags in the right rail.
        await page.locator('.sky-moment-facts', { hasText: 'Jane Doe' }).waitFor()
        await page.locator('.sky-rail', { hasText: 'Personal/Friends' }).waitFor()
        const remainingWhoSuggestionCount = await page.locator('.sky-moment-who-chip').count()
        await page.locator('.sky-head-count', { hasText: 'Saved' }).waitFor()

        // 5b. Verify visual layout order: Title -> Facts (when/where/who) -> Note -> Gallery.
        const layoutOrderCorrect = await page.evaluate(() => {
          const titleBox = document.querySelector('.sky-moment-title')?.getBoundingClientRect()
          const factsBox = document.querySelector('.sky-moment-facts')?.getBoundingClientRect()
          const storyBox = document.querySelector('.sky-moment-story-wrap')?.getBoundingClientRect()
          const galleryBox = document.querySelector('.sky-moment-gallery')?.getBoundingClientRect()
          if (!titleBox || !factsBox || !storyBox || !galleryBox) return false
          return (
            titleBox.bottom <= factsBox.top + 1 &&
            factsBox.bottom <= storyBox.top + 1 &&
            storyBox.bottom <= galleryBox.top + 1
          )
        })

        // 5c. Type a note below when/where/who, edit the title, toggle Markdown -> Rich Text, and verify persistence.
        await page.locator('.sky-moment-editor').click()
        await page.keyboard.type('Wind picked up on the ridge.')
        await page.locator('.sky-moment-title').fill('Windy Kite Afternoon')
        await page.locator('.sky-head-count', { hasText: 'Saved' }).waitFor()
        const renamedTitle = await page.title()
        await page.getByText('Markdown', { exact: true }).click()
        const markdownValue = await page.locator('textarea.sky-note-source-input').inputValue()
        const markdownHasNote =
          markdownValue.includes('summary: Windy Kite Afternoon') &&
          markdownValue.includes('# Windy Kite Afternoon\n\nWind picked up on the ridge.')
        await page.getByText('Rich Text', { exact: true }).click()
        await page.locator('.sky-moment-editor', { hasText: 'Wind picked up on the ridge.' }).waitFor()

        // 6. Direct reload preserves the moment, edited title, note, and gallery.
        await page.reload()
        await page.locator(`.sky-moment-card[data-file="${expectedPhoto}"]`).waitFor()
        await page.locator('.sky-moment-editor', { hasText: 'Wind picked up on the ridge.' }).waitFor()
        const reloadedTitle = await page.title()

        // 7. Return to Day page -> Moments block now shows with tilted photo stack to the right and clean place label.
        await page.locator('a.sky-crumb').first().click()
        await page.waitForURL(`${origin}/${DAY.ymd}`)
        await page.locator('.sky-block-head', { hasText: 'Moments' }).waitFor()
        const dayThumbCount = await page.locator('.sky-day-moment-thumb').count()
        const dayMomentMeta = (await page.locator('.sky-day-moment-meta').first().textContent())?.trim() ?? ''
        const dayStackToRightOfText = await page.evaluate(() => {
          const mainBox = document.querySelector('.sky-day-moment-main')?.getBoundingClientRect()
          const stackBox = document.querySelector('.sky-day-moment-stack')?.getBoundingClientRect()
          if (!mainBox || !stackBox) return false
          return stackBox.left >= mainBox.right - 1
        })

        const notebookRoot = path.dirname(path.dirname(path.dirname(path.dirname(path.dirname(file)))))
        const momentDisk = await readFile(
          path.join(notebookRoot, 'time', dayDir(DAY), 'actions', 'moments', 'Kite-Afternoon.md'),
          'utf8',
        )
        const storedInMomentsSubfolder = existsSync(
          path.join(userDataDir, 'attachments', '2026', '06', '14', 'moments', 'Kite-Afternoon', expectedBase),
        )
        const dayDisk = await readFile(file, 'utf8')

        assert({
          given:
            'a blank Moment receiving a dropped EXIF+GPS photo, MediaViewer tagging, Who promotion, note & title edits, reload, and return to Day',
          should:
            'hide Moments when empty, render Note after when/where/who, sync title + summary + note, store photos under moments/<slug>/, promote Who, and render tilted Day photo stack beside clean metadata',
          actual: {
            emptyMomentsBlockCount,
            newMomentTitle,
            savedMomentTitle,
            viewerTitle,
            restoredTitle,
            renamedTitle,
            reloadedTitle,
            dayThumbCount,
            dayMomentMeta,
            dayStackToRightOfText,
            railVisualFileCount,
            invalidWhenHintCount,
            remainingWhoSuggestionCount,
            layoutOrderCorrect,
            markdownHasNote,
            storedInMomentsSubfolder,
            hasExifWhen: momentDisk.includes('when: 2026-06-14 15:42'),
            hasPersonUpdatedCaption: momentDisk.includes('Jane flying the red kite on the ridge.'),
            hasPlaceWhere: momentDisk.includes('places/FR/Paris'),
            hasWhoJane: momentDisk.includes('who: Jane Doe'),
            hasEnrichedTags: momentDisk.includes('Family/Outdoors') && momentDisk.includes('Personal/Friends'),
            hasSyncedSummaryOnDisk: momentDisk.includes('summary: Windy Kite Afternoon'),
            hasSavedNoteOnDisk: momentDisk.includes('# Windy Kite Afternoon\n\nWind picked up on the ridge.'),
            hasPhotoRelJane: momentDisk.includes('Jane Doe'),
            listedInPersonalComplete: dayDisk.includes(
              '## Personal Complete\n- 09:00 > Moment -> [Kite Afternoon](actions/moments/Kite-Afternoon.md)',
            ),
            errors,
          },
          expected: {
            emptyMomentsBlockCount: 0,
            newMomentTitle: 'sky · New moment',
            savedMomentTitle: 'sky · Kite Afternoon',
            viewerTitle: `sky · ${expectedBase} · Kite Afternoon`,
            restoredTitle: 'sky · Kite Afternoon',
            renamedTitle: 'sky · Windy Kite Afternoon',
            reloadedTitle: 'sky · Windy Kite Afternoon',
            dayThumbCount: 1,
            dayMomentMeta: 'Jane Doe · Paris, FR',
            dayStackToRightOfText: true,
            railVisualFileCount: 0,
            invalidWhenHintCount: 0,
            remainingWhoSuggestionCount: 0,
            layoutOrderCorrect: true,
            markdownHasNote: true,
            storedInMomentsSubfolder: true,
            hasExifWhen: true,
            hasPersonUpdatedCaption: true,
            hasPlaceWhere: true,
            hasWhoJane: true,
            hasEnrichedTags: true,
            hasSyncedSummaryOnDisk: true,
            hasSavedNoteOnDisk: true,
            hasPhotoRelJane: true,
            listedInPersonalComplete: true,
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'moments — dropping mixed camera photos and a short video on Day auto-processes, synthesizes a slug, and opens the Moment page',
    timeout: 60000,
  },
  async (t) => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'sky-moments-drop-media-'))
    try {
      const photo1Bytes = await sharp({
        create: { width: 160, height: 120, channels: 3, background: { r: 220, g: 145, b: 95 } },
      })
        .jpeg({ quality: 85 })
        .withExif({
          IFD2: { DateTimeOriginal: '2026:06:14 13:15:00' },
          IFD3: {
            GPSLatitudeRef: PARIS_GPS.latRef,
            GPSLatitude: PARIS_GPS.lat,
            GPSLongitudeRef: PARIS_GPS.lngRef,
            GPSLongitude: PARIS_GPS.lng,
          },
        })
        .toBuffer()
      const photo2Bytes = await sharp({
        create: { width: 160, height: 120, channels: 3, background: { r: 95, g: 165, b: 220 } },
      })
        .jpeg({ quality: 85 })
        .withExif({
          IFD2: { DateTimeOriginal: '2026:06:14 13:20:00' },
          IFD3: {
            GPSLatitudeRef: PARIS_GPS.latRef,
            GPSLatitude: PARIS_GPS.lat,
            GPSLongitudeRef: PARIS_GPS.lngRef,
            GPSLongitude: PARIS_GPS.lng,
          },
        })
        .toBuffer()
      const movPath = path.join(tmp, '2026-06-14_IMG_1003.MOV')
      await runFfmpeg(
        'ffmpeg',
        [
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc=size=160x120:rate=10:duration=2',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          'use_metadata_tags',
          '-metadata',
          'com.apple.quicktime.creationdate=2026-06-14T13:25:00+0000',
          movPath,
        ],
        { describe: 'generate short test mov clip for day drop e2e' },
      )
      const movBytes = await readFile(movPath)

      const photoDescriptions = [
        { sceneSummary: 'Picnic blanket on sunny lawn', caption: 'Spreading out lunch on the sunny lawn.' },
        { sceneSummary: 'Red kite climbing into sky', caption: 'Launching the red kite into the breeze.' },
      ]

      await runWysiwygE2e(
        t,
        {
          initialMarkdown: DAY_MD,
          tempPrefix: 'sky-moments-day-drop-',
          file: DAY_FILE,
          day: true,
          store: true,
          now: new ZonedDateTime('2026-06-14 18:00', 'UTC'),
          files: {
            'people/Jane-Doe.md': '---\nname: Jane Doe\norg: Acme\n---\n',
          },
          places: {
            maps: {
              config: async () => ({ browserKey: '', mapId: '', searchAvailable: true, configurable: true }),
              configure: async () => ({ browserKey: '', mapId: '', searchAvailable: true, configurable: true }),
              search: async () => [],
              detail: async () => {
                throw new Error('unused')
              },
              locate: async () => PARIS_GEO,
              reverseGeocode: async () => PARIS_GEO,
            },
          },
          imports: (notebookBaseDir, userDataDir) =>
            createImportHost(
              {
                ...config,
                DIR_BASE: notebookBaseDir,
                DIR_TIME: path.join(notebookBaseDir, 'time'),
                DIR_DAY_ATTACHMENTS: path.join(userDataDir, 'attachments'),
                DIR_USER_DATA: userDataDir,
              },
              {},
            ),
          media: (_base, userDataDir) => ({
            skyLocalDir: path.join(userDataDir, 'sky-local'),
            cacheDir: path.join(userDataDir, 'preview-cache'),
            platform: 'darwin',
            readPhotosConfig: () => ({
              faceRecognition: false,
              faceModel: 'buffalo_l',
              autoDescribe: true,
              firstNamesInFilenames: false,
            }),
            describeCaller: async (jpeg, _signal, _people, mediaCtx) => {
              if (mediaCtx?.mediaKind === 'video') {
                return JSON.stringify({
                  sceneSummary: 'Running across park with kite',
                  caption: 'Running across the grass flying the kite.',
                })
              }
              const stats = await sharp(jpeg).stats()
              const isWarmPhoto1 = (stats.channels[0]?.mean ?? 0) > (stats.channels[2]?.mean ?? 0)
              return JSON.stringify(isWarmPhoto1 ? photoDescriptions[0]! : photoDescriptions[1]!)
            },
            suggestTitleCaller: async () => JSON.stringify({ title: 'Picnic by the Lake' }),
            enrichMomentTags: async () => 'Family/Outdoors; Personal/Picnic',
          }),
        },
        async ({ page, origin, file, userDataDir, downloads, errors }) => {
          await page.setViewportSize({ width: 1400, height: 900 })
          await page.goto(`${origin}/${DAY.ymd}`)
          await page.locator('.sky-day-moment-link', { hasText: 'Add moment' }).waitFor()

          // Place matching originals in Downloads (stands in for Desktop/Downloads) so Sky moves them to Trash after verifying copies.
          const dropTimeMs = Instant.from('2026-06-14T18:00:00Z').epochMilliseconds
          const dropSec = dropTimeMs / 1000
          const srcPhoto1 = path.join(downloads, '2026-06-14_IMG_1001.jpeg')
          const srcPhoto2 = path.join(downloads, '2026-06-14_IMG_1002.jpeg')
          const srcMov = path.join(downloads, '2026-06-14_IMG_1003.MOV')
          await Promise.all([
            writeFile(srcPhoto1, photo1Bytes).then(() => utimes(srcPhoto1, dropSec, dropSec)),
            writeFile(srcPhoto2, photo2Bytes).then(() => utimes(srcPhoto2, dropSec, dropSec)),
            writeFile(srcMov, movBytes).then(() => utimes(srcMov, dropSec, dropSec)),
          ])

          // Drop 2 camera .jpeg photos + 1 short .MOV straight onto the Day page — NO modal form submit click!
          await page.evaluate(
            ({ p1, p2, mov, lastModified }) => {
              const target = document.querySelector<HTMLElement>('.sky-app')!
              const dt = new DataTransfer()
              dt.items.add(
                new File([new Uint8Array(p1)], '2026-06-14_IMG_1001.jpeg', { type: 'image/jpeg', lastModified }),
              )
              dt.items.add(
                new File([new Uint8Array(p2)], '2026-06-14_IMG_1002.jpeg', { type: 'image/jpeg', lastModified }),
              )
              dt.items.add(
                new File([new Uint8Array(mov)], '2026-06-14_IMG_1003.MOV', { type: 'video/quicktime', lastModified }),
              )
              target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }))
              target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
              target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
            },
            { p1: [...photo1Bytes], p2: [...photo2Bytes], mov: [...movBytes], lastModified: dropTimeMs },
          )

          // Auto-starts processing, synthesizes the Moment slug, and navigates straight to /<ymd>/moments/Picnic-by-the-Lake.
          await page.waitForURL(`${origin}/${DAY.ymd}/moments/Picnic-by-the-Lake`, { timeout: 30000 })
          await page.locator('.sky-moment-card').first().waitFor()

          // Verify all 3 originals were moved off Downloads to Trash, and test the Put back Undo toast!
          await page.locator('.sky-undo', { hasText: 'Moved 3 original files from Downloads to Trash.' }).waitFor()
          const movedOffDownloads = !existsSync(srcPhoto1) && !existsSync(srcPhoto2) && !existsSync(srcMov)
          await page.locator('.sky-undo').getByRole('button', { name: 'Put back' }).click()
          await page.locator('.sky-undo', { hasText: 'Put 3 original files back.' }).waitFor()
          const restoredToDownloads = existsSync(srcPhoto1) && existsSync(srcPhoto2) && existsSync(srcMov)

          const cardCount = await page.locator('.sky-moment-card').count()
          const cardNames = await page.locator('.sky-moment-card-name').allTextContents()
          const momentTitle = await page.title()
          const momentMetaTime = (await page.locator('.sky-moment-time').textContent())?.trim() ?? ''
          const invalidWhenHintCount = await page.locator('.sky-prop-hint.bad').count()
          const railVisualFileCount = await page.locator('.sky-rail .sky-files-media-card').count()
          const railHasEnrichedTags = await page.locator('.sky-rail', { hasText: 'Personal/Picnic' }).count()

          // Clicking any file opens MediaViewer so face recognition, renaming, captions, GPS, and Reveal work normally.
          await page.locator('.sky-moment-card-name').first().click()
          await page.waitForSelector('.sky-mv-head')
          const viewerTitle = await page.title()
          await page.keyboard.press('Escape')
          await page.locator('.sky-mv-head').waitFor({ state: 'detached' })

          const notebookRoot = path.dirname(path.dirname(path.dirname(path.dirname(path.dirname(file)))))
          const momentDisk = await readFile(
            path.join(notebookRoot, 'time', dayDir(DAY), 'actions', 'moments', 'Picnic-by-the-Lake.md'),
            'utf8',
          )
          const allStoredUnderSlug = cardNames.every((name) =>
            existsSync(
              path.join(userDataDir, 'attachments', '2026', '06', '14', 'moments', 'Picnic-by-the-Lake', name),
            ),
          )

          assert({
            given: '2 EXIF+GPS camera photos and 1 short MOV dropped directly onto the Day page',
            should:
              'auto-process, enrich tags, move verified originals to Trash with Put back Undo, write a valid time range, hide duplicate rail thumbnails, auto-open the Moment page, and open MediaViewer cleanly',
            actual: {
              cardCount,
              momentTitle,
              momentMetaTime,
              invalidWhenHintCount,
              railVisualFileCount,
              railHasEnrichedTags: railHasEnrichedTags > 0,
              movedOffDownloads,
              restoredToDownloads,
              hasPhoto1Name: cardNames.includes('2026-06-14_13-15_Picnic-blanket-on-sunny-lawn.jpeg'),
              hasPhoto2Name: cardNames.includes('2026-06-14_13-20_Red-kite-climbing-into-sky.jpeg'),
              hasVideoName: cardNames.includes('2026-06-14_13-25_Running-across-park-with-kite.MOV'),
              viewerHasDescriptiveTitle: viewerTitle.includes('Picnic by the Lake'),
              allStoredUnderSlug,
              hasExifRangeWhen: momentDisk.includes('when: 2026-06-14 13:15 - 13:25'),
              hasGpsWhere: momentDisk.includes('where: places/FR/Paris'),
              hasEnrichedTagsOnDisk: momentDisk.includes('Family/Outdoors') && momentDisk.includes('Personal/Picnic'),
              errors,
            },
            expected: {
              cardCount: 3,
              momentTitle: 'sky · Picnic by the Lake',
              momentMetaTime: '13:15 – 13:25',
              invalidWhenHintCount: 0,
              railVisualFileCount: 0,
              railHasEnrichedTags: true,
              movedOffDownloads: true,
              restoredToDownloads: true,
              hasPhoto1Name: true,
              hasPhoto2Name: true,
              hasVideoName: true,
              viewerHasDescriptiveTitle: true,
              allStoredUnderSlug: true,
              hasExifRangeWhen: true,
              hasGpsWhere: true,
              hasEnrichedTagsOnDisk: true,
              errors: [],
            },
          })
        },
      )
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  },
)
