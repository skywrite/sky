import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'
import runFfmpeg from '#lib/media/ffmpeg/runFfmpeg.ts'
import { ROLES, taskProfile } from '#shared/ai/models.ts'
import { assert, test } from '#test'
import { MODEL_TASKS } from '#universal/ai/tasks.ts'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { cleanVideoTranscriptExcerpt, describePhoto, formatMomentDateContext, suggestMomentTitle } from './describe.ts'
import { extractExifTakenFromBuffer } from './exif.ts'
import { extractVideoAudioExcerpt, parsePeakVolumeDb, sampleVideoTimestamps } from './preview.ts'

test('photo-description task assignment follows balanced role by default, honors overrides, and resets cleanly', () => {
  const baseAi = { models: { strong: '', fast: '', transcription: '' } }
  const registered = MODEL_TASKS.find((task) => task.id === 'photo-description')
  const defaultProfile = taskProfile('photo-description', baseAi)
  const defaultEffort = registered && 'effort' in registered ? registered.effort : undefined
  const roleOverride = taskProfile('photo-description', {
    ...baseAi,
    taskAssignments: { 'photo-description': { kind: 'role', value: 'fast' } },
  })
  const taskPin = taskProfile('photo-description', {
    ...baseAi,
    taskAssignments: { 'photo-description': { kind: 'preset', value: 'default-opus-5.6' } },
  })
  const afterReset = taskProfile('photo-description', {
    ...baseAi,
    taskAssignments: {},
  })

  assert({
    given: 'synthetic AI config with default role, changed role, pinned preset, and reset',
    should: 'resolve balanced at low effort by default, follow role/preset overrides, and restore default on reset',
    actual: {
      found: Boolean(registered),
      defaultRole: registered?.role,
      defaultEffort,
      defaultProfile,
      roleOverride,
      taskPin,
      afterReset,
    },
    expected: {
      found: true,
      defaultRole: 'balanced',
      defaultEffort: 'low',
      defaultProfile: ROLES.balanced,
      roleOverride: ROLES.fast,
      taskPin: 'default-opus-5.6',
      afterReset: ROLES.balanced,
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

test('suggestMomentTitle synthesizes one cohesive title for multi-item batches and skips the model for single items', async () => {
  let singleCalls = 0
  const single = await suggestMomentTitle(
    [{ sceneSummary: 'red kite over the park hill.', caption: 'Flying a kite.' }],
    {
      callModel: async () => {
        singleCalls += 1
        return JSON.stringify({ title: 'Should not be called' })
      },
    },
  )

  let seenPrompt = ''
  const multi = await suggestMomentTitle(
    [
      { sceneSummary: 'Sparklers glowing along the wooden dock', caption: 'Two friends waving sparklers at dusk.' },
      {
        sceneSummary: 'Colorful bursts over calm lake water',
        caption: 'Bright red and gold bursts reflected on the lake.',
      },
      { sceneSummary: 'Blankets spread across the grassy shore', caption: 'Watching the sky from lawn chairs.' },
    ],
    {
      when: new PlainDateTime('2026-07-04 19:30'),
      endWhen: new PlainDateTime('2026-07-04 20:45'),
      callModel: async (prompt) => {
        seenPrompt = prompt
        return JSON.stringify({ title: ' "Fourth of July fireworks by the lake." ' })
      },
    },
  )

  const fallback = await suggestMomentTitle(
    [{ sceneSummary: 'Picnic blanket by the lake' }, { sceneSummary: 'Sailboats gliding past sunset' }],
    {
      callModel: async () => {
        throw new Error('offline')
      },
    },
  )

  assert({
    given: 'single-item, date-contextualized multi-item, and failing-model Moment title synthesis inputs',
    should:
      'clean single summaries without a model call, pass calendar date and time-of-day context to multi-item synthesis, and fall back gracefully on error',
    actual: {
      single,
      singleCalls,
      multi,
      promptIncludedDateContext: seenPrompt.includes('Date context: Saturday, July 4, 2026 (evening)'),
      promptIncludedAllItems:
        seenPrompt.includes('Sparklers glowing') &&
        seenPrompt.includes('calm lake water') &&
        seenPrompt.includes('Blankets spread'),
      fallback,
    },
    expected: {
      single: 'Red kite over the park hill',
      singleCalls: 0,
      multi: 'Fourth of July fireworks by the lake',
      promptIncludedDateContext: true,
      promptIncludedAllItems: true,
      fallback: 'Picnic blanket by the lake',
    },
  })
})

test('short video audio extraction, transcript cleaning, and transcript-assisted describePhoto enrich captions safely', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sky-describe-video-audio-test-'))
  try {
    const audiblePath = path.join(dir, 'IMG_5100.mp4')
    const silentPath = path.join(dir, 'IMG_5101.mp4')

    // Audible video (440 Hz tone at audible volume) + silent video (anullsrc)
    await runFfmpeg(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=160x120:rate=10:duration=2',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=2',
        '-pix_fmt',
        'yuv420p',
        '-c:v',
        'libx264',
        '-c:a',
        'aac',
        '-shortest',
        audiblePath,
      ],
      { describe: 'generate audible test video' },
    )
    await runFfmpeg(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=160x120:rate=10:duration=2',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=16000:cl=mono',
        '-t',
        '2',
        '-pix_fmt',
        'yuv420p',
        '-c:v',
        'libx264',
        '-c:a',
        'aac',
        '-shortest',
        silentPath,
      ],
      { describe: 'generate silent-audio test video' },
    )

    const audibleExcerpt = await extractVideoAudioExcerpt(audiblePath)
    const silentExcerpt = await extractVideoAudioExcerpt(silentPath)

    let seenTranscript: string | undefined
    const enriched = await describePhoto({
      sourcePath: audiblePath,
      originalFilename: 'IMG_5100.mp4',
      datePrefix: '2026-06-14',
      transcribeAudio: async () => 'Happy birthday Jane, make a wish and blow out the candles!',
      callModel: async (_jpeg, _signal, _names, ctx) => {
        seenTranscript = ctx?.transcriptExcerpt
        return JSON.stringify({
          sceneSummary: 'Birthday cake candle wish',
          caption: 'Everyone sings happy birthday while Jane blows out the candles.',
        })
      },
    })

    // Transcription errors degrade cleanly to frames-only description.
    let fallbackTranscript: string | undefined = 'unexpected'
    const fallback = await describePhoto({
      sourcePath: audiblePath,
      originalFilename: 'IMG_5100.mp4',
      datePrefix: '2026-06-14',
      transcribeAudio: async () => {
        throw new Error('transcription offline')
      },
      callModel: async (_jpeg, _signal, _names, ctx) => {
        fallbackTranscript = ctx?.transcriptExcerpt
        return JSON.stringify({
          sceneSummary: 'Singing around dinner table',
          caption: 'Friends gathered around a lit dinner table.',
        })
      },
    })

    const multiDayLabel = formatMomentDateContext(
      new PlainDateTime('2026-06-10 18:00'),
      new PlainDateTime('2026-06-12 09:00'),
    )

    assert({
      given: 'audible and silent short clips, phantom Whisper strings, a failing transcriber, and a multi-day span',
      should:
        'extract audio for audible clips only, discard silence hallucinations, enrich describePhoto with cleaned transcript, fall back on error, and label multi-day spans accurately',
      actual: {
        audibleExtracted: Boolean(audibleExcerpt && audibleExcerpt.audio.byteLength > 100),
        silentSkipped: silentExcerpt === null,
        parsedPeak: parsePeakVolumeDb('[Parsed_volumedetect_0] max_volume: -12.4 dB'),
        cleanedSpeech: cleanVideoTranscriptExcerpt('  Happy birthday   Jane!  '),
        filteredPhantoms: [
          cleanVideoTranscriptExcerpt('Thank you.'),
          cleanVideoTranscriptExcerpt('Thanks for watching!'),
          cleanVideoTranscriptExcerpt('[music]'),
          cleanVideoTranscriptExcerpt('...'),
        ],
        seenTranscript,
        enrichedCaption: enriched?.caption,
        fallbackTranscript,
        fallbackCaption: fallback?.caption,
        multiDayLabel,
      },
      expected: {
        audibleExtracted: true,
        silentSkipped: true,
        parsedPeak: -12.4,
        cleanedSpeech: 'Happy birthday Jane!',
        filteredPhantoms: [null, null, null, null],
        seenTranscript: 'Happy birthday Jane, make a wish and blow out the candles!',
        enrichedCaption: 'Everyone sings happy birthday while Jane blows out the candles.',
        fallbackTranscript: undefined,
        fallbackCaption: 'Friends gathered around a lit dinner table.',
        multiDayLabel: 'Wednesday, June 10, 2026 to Friday, June 12, 2026',
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
