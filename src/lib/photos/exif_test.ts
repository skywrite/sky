import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'
import runFfmpeg from '#lib/media/ffmpeg/runFfmpeg.ts'
import { assert, test } from '#test'
import {
  extractExifMetadataFromBuffer,
  extractExifTakenFromBuffer,
  extractVideoMetadataFromFfprobeJson,
  parseExifDateTime,
  parseIso6709Location,
  readMediaCaptureMetadata,
  readPhotoExifMetadata,
  readPhotoTakenPrefix,
  readPhotoTakenTimestamp,
} from './exif.ts'

/** Build a synthetic big-endian (`MM`) TIFF/EXIF buffer to verify byte-order handling directly. */
function buildBigEndianExif(dateTimeOriginal: string): Uint8Array {
  // Layout:
  // 0..5:   "Exif\0\0"
  // 6..13:  TIFF header ("MM", 0x002A, IFD0 offset = 8)
  // 14..31: IFD0 (1 entry: 0x8769 ExifIFDPointer -> 26, plus 4-byte next IFD = 0)
  // 32..49: Exif SubIFD (1 entry: 0x9003 DateTimeOriginal -> 44, plus 4-byte next IFD = 0)
  // 50..69: ASCII string + NUL (20 bytes)
  const str = `${dateTimeOriginal}\0`
  const buf = new Uint8Array(50 + str.length)
  const view = new DataView(buf.buffer)
  buf.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 0)
  // TIFF header at offset 6
  buf.set([0x4d, 0x4d], 6)
  view.setUint16(8, 42, false)
  view.setUint32(10, 8, false)
  // IFD0 at TIFF+8 = byte 14
  view.setUint16(14, 1, false)
  view.setUint16(16, 0x8769, false)
  view.setUint16(18, 4, false)
  view.setUint32(20, 1, false)
  view.setUint32(24, 26, false)
  view.setUint32(28, 0, false)
  // Exif SubIFD at TIFF+26 = byte 32
  view.setUint16(32, 1, false)
  view.setUint16(34, 0x9003, false)
  view.setUint16(36, 2, false)
  view.setUint32(38, str.length, false)
  view.setUint32(42, 44, false)
  view.setUint32(46, 0, false)
  // String at TIFF+44 = byte 50
  for (let i = 0; i < str.length; i++) buf[50 + i] = str.charCodeAt(i)
  return buf
}

test('parseExifDateTime parses camera wall-clock strings and rejects placeholders', () => {
  assert({
    given: 'valid EXIF timestamps, zeroed placeholders, and invalid dates',
    should: 'return exact YYYY-MM-DD_HH-MM prefixes without timezone shifts and null on invalid input',
    actual: [
      parseExifDateTime('2026:06:14 14:35:22'),
      parseExifDateTime('2026:01:05 07:09:00'),
      parseExifDateTime('0000:00:00 00:00:00'),
      parseExifDateTime('2026:13:45 99:99:00'),
      parseExifDateTime('not a date'),
    ],
    expected: [
      { date: '2026-06-14', time: '14-35', prefix: '2026-06-14_14-35' },
      { date: '2026-01-05', time: '07-09', prefix: '2026-01-05_07-09' },
      null,
      null,
      null,
    ],
  })
})

test('extractExifTakenFromBuffer handles big-endian EXIF, bare TIFF, and truncated garbage safely', () => {
  const bigEndian = buildBigEndianExif('2026:09:21 08:17:44')
  const bareTiff = bigEndian.subarray(6)
  assert({
    given: 'big-endian Exif APP1, bare TIFF payload, and truncated/random buffers',
    should: 'extract the capture timestamp cleanly and return null safely on malformed input',
    actual: [
      extractExifTakenFromBuffer(bigEndian),
      extractExifTakenFromBuffer(bareTiff),
      extractExifTakenFromBuffer(new Uint8Array([1, 2, 3, 4])),
      extractExifTakenFromBuffer(bigEndian.subarray(0, 20)),
    ],
    expected: [
      { date: '2026-09-21', time: '08-17', prefix: '2026-09-21_08-17' },
      { date: '2026-09-21', time: '08-17', prefix: '2026-09-21_08-17' },
      null,
      null,
    ],
  })
})

test('readPhotoTakenTimestamp extracts DateTimeOriginal from JPEG files and returns null without EXIF', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sky-exif-test-'))
  try {
    const withExifPath = path.join(dir, 'with-exif.jpg')
    const fallbackExifPath = path.join(dir, 'fallback-exif.jpg')
    const plainPath = path.join(dir, 'plain.jpg')
    const pdfPath = path.join(dir, 'notes.pdf')

    const withExif = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 120, g: 140, b: 160 } },
    })
      .jpeg()
      .withExif({
        IFD0: { DateTime: '2026:06:16 19:00:00' },
        IFD2: { DateTimeOriginal: '2026:06:14 14:35:22', DateTimeDigitized: '2026:06:14 14:36:00' },
      })
      .toBuffer()

    const fallbackExif = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 80, g: 100, b: 120 } },
    })
      .jpeg()
      .withExif({
        IFD0: { DateTime: '2026:06:12 09:05:11' },
      })
      .toBuffer()

    const plain = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 50, g: 60, b: 70 } },
    })
      .jpeg()
      .toBuffer()

    await writeFile(withExifPath, withExif)
    await writeFile(fallbackExifPath, fallbackExif)
    await writeFile(plainPath, plain)
    await writeFile(pdfPath, '%PDF-1.4')

    assert({
      given: 'a JPEG with DateTimeOriginal + ModifyDate, a JPEG with only DateTime, a plain JPEG, and a PDF',
      should: 'prefer DateTimeOriginal, fall back to DateTime, and return null when no EXIF exists',
      actual: [
        await readPhotoTakenTimestamp(withExifPath),
        await readPhotoTakenPrefix(fallbackExifPath),
        await readPhotoTakenPrefix(plainPath),
        await readPhotoTakenPrefix(pdfPath),
      ],
      expected: [{ date: '2026-06-14', time: '14-35', prefix: '2026-06-14_14-35' }, '2026-06-12_09-05', null, null],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('readPhotoExifMetadata extracts EXIF GPS coordinates across hemispheres and rejects Null Island', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sky-exif-gps-test-'))
  try {
    const parisPath = path.join(dir, 'paris.jpg')
    const southWestPath = path.join(dir, 'sw.jpg')
    const nullIslandPath = path.join(dir, 'zero.jpg')

    const makeGpsJpeg = async (
      latRef: 'N' | 'S',
      lat: string,
      lngRef: 'E' | 'W',
      lng: string,
      dateTimeOriginal?: string,
    ) =>
      await sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 90, g: 130, b: 170 } } })
        .jpeg()
        .withExif({
          ...(dateTimeOriginal ? { IFD2: { DateTimeOriginal: dateTimeOriginal } } : {}),
          IFD3: { GPSLatitudeRef: latRef, GPSLatitude: lat, GPSLongitudeRef: lngRef, GPSLongitude: lng },
        })
        .toBuffer()

    await writeFile(
      parisPath,
      await makeGpsJpeg('N', '48/1 51/1 3013/100', 'E', '2/1 17/1 4013/100', '2026:06:14 14:35:22'),
    )
    await writeFile(southWestPath, await makeGpsJpeg('S', '33/1 51/1 2450/100', 'W', '74/1 2/1 4020/100'))
    await writeFile(nullIslandPath, await makeGpsJpeg('N', '0/1 0/1 0/1', 'E', '0/1 0/1 0/1'))

    const paris = await readPhotoExifMetadata(parisPath)
    const southWest = await readPhotoExifMetadata(southWestPath)
    const zero = await readPhotoExifMetadata(nullIslandPath)
    const empty = extractExifMetadataFromBuffer(new Uint8Array([1, 2, 3]))

    assert({
      given: 'JPEGs with N/E GPS, S/W GPS, Null Island (0, 0), and an invalid buffer',
      should: 'decode signed decimal latitude/longitude alongside DateTimeOriginal and reject (0, 0)',
      actual: { paris, southWest, zero, empty },
      expected: {
        paris: {
          taken: { date: '2026-06-14', time: '14-35', prefix: '2026-06-14_14-35' },
          location: { latitude: 48.858369, longitude: 2.294481 },
        },
        southWest: {
          taken: null,
          location: { latitude: -33.856806, longitude: -74.0445 },
        },
        zero: { taken: null, location: null },
        empty: { taken: null, location: null },
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('parseIso6709Location and readMediaCaptureMetadata extract QuickTime capture dates and GPS from videos', async () => {
  const parsedTags = extractVideoMetadataFromFfprobeJson(
    JSON.stringify({
      format: {
        tags: {
          creation_time: '2026-06-16T22:00:00.000000Z',
          'com.apple.quicktime.creationdate': '2026-06-14T15:20:00-0500',
          'com.apple.quicktime.location.ISO6709': '+48.8584+002.2945+035.000/',
        },
      },
    }),
  )
  const copyTimeOnly = extractVideoMetadataFromFfprobeJson(
    JSON.stringify({
      format: {
        tags: {
          creation_time: '2026-06-16T22:00:00.000000Z',
        },
      },
    }),
  )

  const dir = await mkdtemp(path.join(os.tmpdir(), 'sky-video-meta-test-'))
  try {
    const movPath = path.join(dir, 'clip.mov')
    await runFfmpeg(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:s=160x120:d=1',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        'use_metadata_tags',
        '-metadata',
        'com.apple.quicktime.creationdate=2026-06-14T15:20:00-0500',
        '-metadata',
        'com.apple.quicktime.location.ISO6709=+48.8584+002.2945+035.000/',
        movPath,
      ],
      { describe: 'generate synthetic mov clip' },
    )
    const fromVideo = await readMediaCaptureMetadata(movPath)

    assert({
      given: 'ISO 6709 strings, ffprobe JSON, and a real QuickTime mov carrying creationdate + GPS',
      should:
        'extract wall-clock QuickTime capture dates and GPS coordinates, ignore copy-mutated creation_time, and reject Null Island',
      actual: {
        locations: [
          parseIso6709Location('+48.8584+002.2945+035.000/'),
          parseIso6709Location('-33.8568-074.0445/'),
          parseIso6709Location('+00.0000+000.0000/'),
          parseIso6709Location('not-gps'),
        ],
        parsedTags,
        copyTimeOnly,
        fromVideo,
      },
      expected: {
        locations: [{ latitude: 48.8584, longitude: 2.2945 }, { latitude: -33.8568, longitude: -74.0445 }, null, null],
        parsedTags: {
          taken: { date: '2026-06-14', time: '15-20', prefix: '2026-06-14_15-20' },
          location: { latitude: 48.8584, longitude: 2.2945 },
        },
        copyTimeOnly: { taken: null, location: null },
        fromVideo: {
          taken: { date: '2026-06-14', time: '15-20', prefix: '2026-06-14_15-20' },
          location: { latitude: 48.8584, longitude: 2.2945 },
        },
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
