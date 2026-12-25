import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'
import runFfmpeg from '#lib/media/ffmpeg/runFfmpeg.ts'
import { assert, test } from '#test'
import { describePhoto, resolvePhotoDescriptionModel } from './describe.ts'
import { extractExifTakenFromBuffer } from './exif.ts'
import { sampleVideoTimestamps } from './preview.ts'

test('resolvePhotoDescriptionModel runs Balanced at low effort with room for thinking tokens', () => {
  const resolved = resolvePhotoDescriptionModel()
  assert({
    given: 'the default photo-description task assignment',
    should: 'use low effort and a generous maxOutputTokens budget so thinking models never truncate JSON',
    actual: {
      maxOutputTokens: resolved.maxOutputTokens,
      maxRetries: resolved.maxRetries,
      anthropicEffort: (resolved.providerOptions?.anthropic as Record<string, unknown> | undefined)?.effort,
    },
    expected: {
      maxOutputTokens: 2048,
      maxRetries: 0,
      anthropicEffort: 'low',
    },
  })
})

test('describePhoto uses definitive EXIF DateTimeOriginal as YYYY-MM-DD_HH-MM prefix while stripping EXIF from model input', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sky-describe-test-'))
  try {
    const filePath = path.join(dir, '2026-06-16_IMG_4821.jpeg')
    const withExif = await sharp({
      create: { width: 120, height: 90, channels: 3, background: { r: 160, g: 130, b: 95 } },
    })
      .jpeg({ quality: 85 })
      .withExif({
        IFD2: { DateTimeOriginal: '2026:06:14 14:35:22' },
      })
      .toBuffer()
    await writeFile(filePath, withExif)

    let modelSawExif = true
    const described = await describePhoto({
      sourcePath: filePath,
      originalFilename: '2026-06-16_IMG_4821.jpeg',
      datePrefix: '2026-06-16',
      callModel: async (jpeg) => {
        const meta = await sharp(jpeg).metadata()
        modelSawExif = Boolean(meta.exif && extractExifTakenFromBuffer(meta.exif))
        return JSON.stringify({
          sceneSummary: 'Red kite over park hill',
          caption: 'A bright red kite soaring over the green park hill.',
        })
      },
    })

    assert({
      given: 'a camera-default photo with EXIF DateTimeOriginal 2026:06:14 14:35:22 and stale document date 2026-06-16',
      should:
        'prefix the suggested filename with definitive 2026-06-14_14-35_ and strip EXIF before sending to the model',
      actual: {
        exifDatePrefix: described?.exifDatePrefix,
        suggestedFilename: described?.suggestedFilename,
        caption: described?.caption,
        modelSawExif,
      },
      expected: {
        exifDatePrefix: '2026-06-14_14-35',
        suggestedFilename: '2026-06-14_14-35_Red-kite-over-park-hill.jpeg',
        caption: 'A bright red kite soaring over the green park hill.',
        modelSawExif: false,
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('describePhoto collapses 4+ people locally without sending surnames to the vision model', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sky-describe-group-test-'))
  try {
    const filePath = path.join(dir, '2026-06-14_11-20_IMG_4821.jpeg')
    const withExif = await sharp({
      create: { width: 120, height: 90, channels: 3, background: { r: 120, g: 165, b: 120 } },
    })
      .jpeg({ quality: 85 })
      .withExif({ IFD2: { DateTimeOriginal: '2026:06:14 11:20:00' } })
      .toBuffer()
    await writeFile(filePath, withExif)

    let receivedNames: readonly string[] | undefined = ['unexpected']
    const described = await describePhoto({
      sourcePath: filePath,
      originalFilename: '2026-06-14_11-20_IMG_4821.jpeg',
      people: ['Pat Rivera', 'Alex Rivera', 'Sam Rivera', 'Jane Doe', 'Ben Doe', 'Alex Doe', 'Maya Doe', 'Liam Doe'],
      allowUnchanged: true,
      callModel: async (_jpeg, _signal, peopleFirstNames) => {
        receivedNames = peopleFirstNames
        return JSON.stringify({
          sceneSummary: 'Group smiling at sunny park',
          caption: 'A smiling group gathered together at the sunny park.',
        })
      },
    })

    assert({
      given: 'an 8-person photo spanning two families',
      should: 'omit individual/family names from the vision call and weave the family collapse locally',
      actual: {
        receivedNames,
        suggestedFilename: described?.suggestedFilename,
      },
      expected: {
        receivedNames: undefined,
        suggestedFilename: '2026-06-14_11-20_Rivera-and-Doe-families-smiling-at-sunny-park.jpeg',
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('describePhoto samples multiple keyframes from a short video and weaves people names into the video filename', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sky-describe-video-test-'))
  try {
    const movPath = path.join(dir, 'IMG_4821.MOV')
    await runFfmpeg(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=160x120:rate=10:duration=3',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        'use_metadata_tags',
        '-metadata',
        'com.apple.quicktime.creationdate=2026-06-14T15:20:00-0500',
        movPath,
      ],
      { describe: 'generate short test mov clip' },
    )

    let seenKind: string | undefined
    let frameCount = 0
    let allValidJpeg = false
    let receivedNames: readonly string[] | undefined

    const described = await describePhoto({
      sourcePath: movPath,
      originalFilename: 'IMG_4821.MOV',
      datePrefix: '2026-06-16',
      people: ['Jane Doe', 'Maya Lin'],
      callModel: async (_jpeg, _signal, peopleFirstNames, ctx) => {
        seenKind = ctx?.mediaKind
        frameCount = ctx?.frames.length ?? 0
        receivedNames = peopleFirstNames
        const metas = await Promise.all((ctx?.frames ?? []).map((f) => sharp(f).metadata()))
        allValidJpeg = metas.length > 0 && metas.every((m) => m.format === 'jpeg' && !m.exif)
        return JSON.stringify({
          sceneSummary: 'Jane and Maya launching a red kite',
          caption: 'Jane and Maya launch a bright red kite across the grassy hill.',
        })
      },
    })

    assert({
      given: 'a 3-second MOV video with QuickTime creationdate and two tagged people',
      should:
        'sample 3 clean JPEG keyframes, pass video context + first names, prefix with definitive capture time, and preserve .MOV extension',
      actual: {
        timestamps: {
          short: sampleVideoTimestamps(0.8),
          mid: sampleVideoTimestamps(3),
          longer: sampleVideoTimestamps(15),
        },
        seenKind,
        frameCount,
        allValidJpeg,
        receivedNames,
        exifDatePrefix: described?.exifDatePrefix,
        suggestedFilename: described?.suggestedFilename,
        caption: described?.caption,
      },
      expected: {
        timestamps: {
          short: [0.4],
          mid: [0.36, 1.5, 2.64],
          longer: [1.8, 5.6, 9.4, 13.2],
        },
        seenKind: 'video',
        frameCount: 3,
        allValidJpeg: true,
        receivedNames: ['Jane', 'Maya'],
        exifDatePrefix: '2026-06-14_15-20',
        suggestedFilename: '2026-06-14_15-20_Jane-and-Maya-launching-a-red-kite.MOV',
        caption: 'Jane and Maya launch a bright red kite across the grassy hill.',
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
