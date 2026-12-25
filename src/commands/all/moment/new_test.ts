import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'
import { CommandPlatform } from '#commands/mod.ts'
import type { CommandContext } from '#commands/mod.ts'
import * as config from '#config'
import runFfmpeg from '#lib/media/ffmpeg/runFfmpeg.ts'
import { PHOTOS_DEFAULTS } from '#shared/config/loader.ts'
import MomentDocument from '#shared/models/Moment/mod.ts'
import { dayDir, dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import MomentNewTask from './new.ts'

async function makeTempContext() {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-moment-cmd-'))
  const timeDir = path.join(root, 'time')
  const attachmentsDir = path.join(root, 'data', 'attachments')
  const day = new PlainDate('2026-06-14')
  const dayPath = path.join(timeDir, dayFile(day))
  await mkdir(path.dirname(dayPath), { recursive: true })
  await writeFile(
    dayPath,
    '---\nstarted: 08:00\ntz: UTC\n---\n\n# **2026-06-14 - Sun**\n\n## Professional Complete\n-\n\n## Personal Complete\n-\n',
  )
  const ctx = {
    platform: CommandPlatform.Server,
    output: {
      log: () => {},
      warn: () => {},
      error: () => {},
      write: () => {},
      plan: () => {},
      stage: () => {},
      tick: () => {},
    },
    config: {
      ...config,
      DIR_BASE: root,
      DIR_TIME: timeDir,
      DIR_DAY_ATTACHMENTS: attachmentsDir,
    },
  } as unknown as CommandContext
  return { root, timeDir, attachmentsDir, day, dayPath, ctx }
}

test('moment:new files a personal moment under actions/moments/ and links Personal Complete', async () => {
  const { root, dayPath, ctx } = await makeTempContext()
  try {
    const cmd = new MomentNewTask()
    const result = await cmd.run({
      args: {
        summary: 'Kite Afternoon',
        when: new PlainDateTime('2026-06-14 15:30'),
        who: 'Jane Doe, Sam Park',
        where: 'places/US/CA/San-Francisco',
        body: 'Flew the red kite on the ridge.',
        tags: 'Family/Outdoors',
        category: 'Personal Complete',
        noAutoTag: true,
        fresh: false,
        fromMedia: undefined,
        fromAudio: undefined,
      },
      context: ctx,
      tasks: {} as never,
      rawArgs: { _: ['Kite Afternoon'], when: '2026-06-14 15:30' },
    })

    const saved = result.data?.file ? await readFile(result.data.file, 'utf8') : ''
    const parsed = MomentDocument.fromMarkdown(saved)
    const dayContent = await readFile(dayPath, 'utf8')

    assert({
      given: 'moment:new run with summary, who, where, body, and default Personal Complete category',
      should: 'create actions/moments/Kite-Afternoon.md and log it under Personal Complete',
      actual: {
        ok: result.ok,
        inMomentsDir: Boolean(result.data?.file.includes('/actions/moments/Kite-Afternoon.md')),
        summary: parsed.summary,
        who: parsed.who,
        where: parsed.where,
        dayLinePresent: dayContent.includes('15:30 > Moment -> [Kite Afternoon](actions/moments/Kite-Afternoon.md)'),
      },
      expected: {
        ok: true,
        inMomentsDir: true,
        summary: 'Kite Afternoon',
        who: 'Jane Doe, Sam Park',
        where: 'places/US/CA/San-Francisco',
        dayLinePresent: true,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('moment:new --from-media copies EXIF-prefixed photos into day attachments and sets capture time', async () => {
  const { root, attachmentsDir, day, dayPath, ctx } = await makeTempContext()
  try {
    const photoPath = path.join(root, 'IMG_4821.jpg')
    const jpeg = await sharp({
      create: { width: 120, height: 90, channels: 3, background: { r: 120, g: 160, b: 200 } },
    })
      .jpeg({ quality: 80 })
      .withExif({ IFD2: { DateTimeOriginal: '2026:06:14 16:45:00' } })
      .toBuffer()
    await writeFile(photoPath, jpeg)

    const cmd = new MomentNewTask()
    const result = await cmd.run(
      {
        args: {
          summary: 'Park Sunset',
          when: new PlainDateTime('2026-06-14 20:00'),
          who: undefined,
          where: undefined,
          body: undefined,
          tags: undefined,
          category: 'Personal Complete',
          noAutoTag: true,
          fresh: false,
          fromMedia: photoPath,
          fromAudio: undefined,
        },
        context: ctx,
        tasks: {} as never,
        rawArgs: { _: ['Park Sunset'] },
      },
      { readPhotosConfig: () => ({ ...PHOTOS_DEFAULTS, autoDescribe: false }) },
    )

    const saved = result.data?.file ? await readFile(result.data.file, 'utf8') : ''
    const parsed = MomentDocument.fromMarkdown(saved)
    const expectedFile = 'moments/Park-Sunset/2026-06-14_16-45_IMG_4821.jpg'
    const copiedPath = path.join(attachmentsDir, '2026/06/14', expectedFile)
    const dayContent = await readFile(dayPath, 'utf8')

    assert({
      given: 'moment:new --from-media with an EXIF-dated photo, automatic descriptions off and no explicit --when',
      should:
        'copy the EXIF-prefixed photo into attachments/YYYY/MM/DD/moments/<slug>/, adopt EXIF time, and list it in attachments:',
      actual: {
        ok: result.ok,
        copiedExists: existsSync(copiedPath),
        when: parsed.yaml['when'],
        attachments: parsed.attachments.map((a) => a.file),
        dayHasExifTime: dayContent.includes(`16:45 > Moment -> [Park Sunset](actions/moments/Park-Sunset.md)`),
        underDayDir: Boolean(result.data?.file.includes(dayDir(day))),
      },
      expected: {
        ok: true,
        copiedExists: true,
        when: '2026-06-14 16:45',
        attachments: [expectedFile],
        dayHasExifTime: true,
        underDayDir: true,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('moment:new --from-media processes mixed photos and short video in parallel, resolves GPS once, and synthesizes one cohesive slug', async () => {
  const { root, attachmentsDir, dayPath, ctx } = await makeTempContext()
  try {
    const photo1 = path.join(root, '2026-06-14_IMG_1001.jpeg')
    const photo2 = path.join(root, '2026-06-14_IMG_1002.jpeg')
    const clip = path.join(root, '2026-06-14_IMG_1003.MOV')

    const parisGps = {
      GPSLatitudeRef: 'N',
      GPSLatitude: '48/1 51/1 3013/100',
      GPSLongitudeRef: 'E',
      GPSLongitude: '2/1 17/1 4013/100',
    }
    await writeFile(
      photo1,
      await sharp({ create: { width: 120, height: 90, channels: 3, background: { r: 210, g: 130, b: 90 } } })
        .jpeg({ quality: 80 })
        .withExif({ IFD2: { DateTimeOriginal: '2026:06:14 14:10:00' }, IFD3: parisGps })
        .toBuffer(),
    )
    await writeFile(
      photo2,
      await sharp({ create: { width: 120, height: 90, channels: 3, background: { r: 90, g: 160, b: 210 } } })
        .jpeg({ quality: 80 })
        .withExif({ IFD2: { DateTimeOriginal: '2026:06:14 14:15:00' }, IFD3: parisGps })
        .toBuffer(),
    )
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
        'com.apple.quicktime.creationdate=2026-06-14T14:20:00+0000',
        clip,
      ],
      { describe: 'generate short test mov clip for moment:new' },
    )

    let geocodeCalls = 0
    let describeIndex = 0
    const responses = [
      { sceneSummary: 'Picnic basket on grassy shore', caption: 'Setting out lunch on the grass by the water.' },
      { sceneSummary: 'Red kite gliding above lake', caption: 'A red kite catching the afternoon breeze.' },
      { sceneSummary: 'Laughing while running with kite', caption: 'Running along the path towing the kite.' },
    ]
    let titlePrompt = ''

    const cmd = new MomentNewTask()
    const result = await cmd.run(
      {
        args: {
          summary: undefined,
          when: new PlainDateTime('2026-06-14 21:00'),
          who: undefined,
          where: undefined,
          body: undefined,
          tags: 'Personal/Weekends',
          category: 'Personal Complete',
          noAutoTag: false,
          fresh: false,
          fromMedia: [photo1, photo2, clip].join(','),
          fromAudio: undefined,
        },
        context: ctx,
        tasks: {} as never,
        rawArgs: { _: [] },
      },
      {
        readPhotosConfig: () => ({
          faceRecognition: false,
          faceModel: 'buffalo_l',
          autoDescribe: true,
          firstNamesInFilenames: false,
        }),
        reverseGeocode: async () => {
          geocodeCalls += 1
          return {
            kind: 'city',
            name: 'Paris',
            country: 'FR',
            coordinates: { latitude: 48.8566, longitude: 2.3522 },
            googlePlaceId: 'ChIJParisMomentCmdTest',
          }
        },
        placesStore: {
          index: () => [],
          matchText: () => null,
          addLocation: async () => ({
            ref: 'places/FR/Paris',
            name: 'Paris',
            aliases: [],
            label: 'Paris, France',
            kind: 'city',
            saved: true,
          }),
        },
        describeCaller: async (_jpeg, _signal, _people, mediaCtx) => {
          const reply = mediaCtx?.mediaKind === 'video' ? responses[2]! : responses[describeIndex++]!
          return JSON.stringify(reply)
        },
        suggestTitleCaller: async (prompt) => {
          titlePrompt = prompt
          return JSON.stringify({ title: 'Picnic by the Lake' })
        },
        enrichTags: async (enrichInput) =>
          enrichInput.summary === 'Picnic by the Lake' && enrichInput.where === 'places/FR/Paris'
            ? 'Family/Outdoors; Personal/Picnic'
            : undefined,
      },
    )

    const saved = result.data?.file ? await readFile(result.data.file, 'utf8') : ''
    const parsed = MomentDocument.fromMarkdown(saved)
    const slug = 'Picnic-by-the-Lake'
    const storedFiles = parsed.attachments.map((a) => a.file)
    const allExistOnDisk = storedFiles.every((rel) => existsSync(path.join(attachmentsDir, '2026/06/14', rel)))
    const dayContent = await readFile(dayPath, 'utf8')

    assert({
      given: '2 camera-default EXIF+GPS photos and 1 short MOV clip with no explicit summary',
      should:
        'describe all 3 files, deduplicate GPS lookup, synthesize one cohesive slug, store under moments/<slug>/, and adopt earliest EXIF time',
      actual: {
        ok: result.ok,
        summary: parsed.summary,
        resultSummary: result.data?.summary,
        inMomentsSlugFile: Boolean(result.data?.file.endsWith(`/actions/moments/${slug}.md`)),
        when: parsed.yaml['when'],
        where: parsed.where,
        tags: [...parsed.tags],
        geocodeCalls,
        attachmentCount: parsed.attachments.length,
        allUnderMomentsSlug: storedFiles.every((f) => f.startsWith(`moments/${slug}/`)),
        hasDescriptivePhotoName: storedFiles.some((f) => f.includes('Picnic-basket-on-grassy-shore.jpeg')),
        hasDescriptiveVideoName: storedFiles.some((f) => f.includes('Laughing-while-running-with-kite.MOV')),
        gpsTaggedAttachments: parsed.attachments.filter((a) => a.rel?.includes('places/FR/Paris')).length,
        captionedAttachments: parsed.attachments.filter((a) => Boolean(a.caption)).length,
        allExistOnDisk,
        titlePromptHasDateContext: titlePrompt.includes('Date context: Sunday, June 14, 2026 (afternoon)'),
        titlePromptHasAllDescriptions:
          titlePrompt.includes('Picnic basket') &&
          titlePrompt.includes('Red kite') &&
          titlePrompt.includes('Laughing while running'),
        dayLoggedEarliestTime: dayContent.includes(
          `14:10 > Moment -> [Picnic by the Lake](actions/moments/${slug}.md)`,
        ),
      },
      expected: {
        ok: true,
        summary: 'Picnic by the Lake',
        resultSummary: 'Picnic by the Lake',
        inMomentsSlugFile: true,
        when: '2026-06-14 14:10 - 14:20',
        where: 'places/FR/Paris',
        tags: ['Personal/Weekends', 'Family/Outdoors', 'Personal/Picnic'],
        geocodeCalls: 1,
        attachmentCount: 3,
        allUnderMomentsSlug: true,
        hasDescriptivePhotoName: true,
        hasDescriptiveVideoName: true,
        gpsTaggedAttachments: 2,
        captionedAttachments: 3,
        allExistOnDisk: true,
        titlePromptHasDateContext: true,
        titlePromptHasAllDescriptions: true,
        dayLoggedEarliestTime: true,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
