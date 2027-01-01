/**
 * Extract definitive capture date/time (`DateTimeOriginal`, falling back to `DateTimeDigitized`
 * and `DateTime`) and GPS coordinates (`GPSLatitude` / `GPSLongitude`) from photo EXIF metadata.
 *
 * Parses raw TIFF/EXIF IFD bytes directly from `sharp(...).metadata().exif` with zero
 * JS `Date` usage so camera wall-clock timestamps never drift across timezones.
 * On macOS, falls back to `sips` / `mdls` for HEIC/HEIF files when sharp lacks libheif.
 */

import * as path from 'node:path'
import sharp from 'sharp'
import runFfmpeg from '#lib/media/ffmpeg/runFfmpeg.ts'
import { runExecutable } from '#lib/sys/mod.ts'
import { isPhotoFile, isVideoFile, needsImageConversion } from './mediaTypes.ts'

export interface ExifTakenTimestamp {
  /** Capture calendar date (`YYYY-MM-DD`). */
  date: string
  /** Capture local wall-clock hour & minute (`HH-MM`). */
  time: string
  /** Definitive filename prefix (`YYYY-MM-DD_HH-MM`). */
  prefix: string
}

export interface ExifGpsCoordinates {
  latitude: number
  longitude: number
}

export interface ExifPhotoMetadata {
  taken: ExifTakenTimestamp | null
  location: ExifGpsCoordinates | null
}

const EXIF_DATETIME_RE = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

/** Parse an EXIF timestamp string (`YYYY:MM:DD HH:MM:SS`) without using JS `Date`. */
export function parseExifDateTime(raw: string): ExifTakenTimestamp | null {
  const match = EXIF_DATETIME_RE.exec(raw.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  if (year < 1900 || year > 2100) return null
  if (month < 1 || month > 12) return null
  if (day < 1 || day > daysInMonth(year, month)) return null
  if (hour < 0 || hour > 23) return null
  if (minute < 0 || minute > 59) return null
  const date = `${match[1]}-${match[2]}-${match[3]}`
  const time = `${match[4]}-${match[5]}`
  return { date, time, prefix: `${date}_${time}` }
}

const TAG_DATETIME = 0x0132
const TAG_EXIF_IFD_POINTER = 0x8769
const TAG_GPS_IFD_POINTER = 0x8825
const TAG_DATETIME_ORIGINAL = 0x9003
const TAG_DATETIME_DIGITIZED = 0x9004

const TAG_GPS_LATITUDE_REF = 0x0001
const TAG_GPS_LATITUDE = 0x0002
const TAG_GPS_LONGITUDE_REF = 0x0003
const TAG_GPS_LONGITUDE = 0x0004

const TYPE_ASCII = 2
const TYPE_SHORT = 3
const TYPE_LONG = 4
const TYPE_RATIONAL = 5

function readU16(view: DataView, offset: number, le: boolean): number | null {
  if (offset < 0 || offset + 2 > view.byteLength) return null
  return view.getUint16(offset, le)
}

function readU32(view: DataView, offset: number, le: boolean): number | null {
  if (offset < 0 || offset + 4 > view.byteLength) return null
  return view.getUint32(offset, le)
}

interface ParsedIfd {
  ascii: Map<number, string>
  pointers: Map<number, number>
  rationals: Map<number, number[]>
}

function parseIfd(
  bytes: Uint8Array,
  view: DataView,
  tiffStart: number,
  ifdRelOffset: number,
  le: boolean,
  asciiTags: ReadonlySet<number>,
  pointerTags: ReadonlySet<number>,
  rationalTags: ReadonlySet<number>,
): ParsedIfd {
  const ascii = new Map<number, string>()
  const pointers = new Map<number, number>()
  const rationals = new Map<number, number[]>()
  const ifdStart = tiffStart + ifdRelOffset
  const count = readU16(view, ifdStart, le)
  if (count === null || count === 0 || count > 512) return { ascii, pointers, rationals }

  for (let i = 0; i < count; i++) {
    const entry = ifdStart + 2 + i * 12
    if (entry + 12 > bytes.byteLength) break
    const tag = readU16(view, entry, le)
    const type = readU16(view, entry + 2, le)
    const valueCount = readU32(view, entry + 4, le)
    if (tag === null || type === null || valueCount === null) break

    if (pointerTags.has(tag) && valueCount === 1) {
      const ptr =
        type === TYPE_LONG ? readU32(view, entry + 8, le) : type === TYPE_SHORT ? readU16(view, entry + 8, le) : null
      if (ptr !== null && ptr > 0) pointers.set(tag, ptr)
      continue
    }

    if (type === TYPE_ASCII && valueCount > 0 && valueCount <= 64 && asciiTags.has(tag)) {
      let start: number
      if (valueCount <= 4) {
        start = entry + 8
      } else {
        const rel = readU32(view, entry + 8, le)
        if (rel === null) continue
        start = tiffStart + rel
      }
      if (start < 0 || start + valueCount > bytes.byteLength) continue
      const slice = bytes.subarray(start, start + valueCount)
      let text = ''
      for (const byte of slice) {
        if (byte === 0) break
        text += String.fromCharCode(byte)
      }
      if (text.trim()) ascii.set(tag, text.trim())
      continue
    }

    if (type === TYPE_RATIONAL && valueCount === 3 && rationalTags.has(tag)) {
      const rel = readU32(view, entry + 8, le)
      if (rel === null) continue
      const start = tiffStart + rel
      if (start < 0 || start + 24 > bytes.byteLength) continue
      const values: number[] = []
      let valid = true
      for (let r = 0; r < 3; r++) {
        const num = readU32(view, start + r * 8, le)
        const den = readU32(view, start + r * 8 + 4, le)
        if (num === null || den === null || den === 0) {
          valid = false
          break
        }
        values.push(num / den)
      }
      if (valid) rationals.set(tag, values)
    }
  }

  return { ascii, pointers, rationals }
}

const IFD0_ASCII = new Set([TAG_DATETIME])
const IFD0_POINTERS = new Set([TAG_EXIF_IFD_POINTER, TAG_GPS_IFD_POINTER])
const EXIF_ASCII = new Set([TAG_DATETIME_ORIGINAL, TAG_DATETIME_DIGITIZED])
const GPS_ASCII = new Set([TAG_GPS_LATITUDE_REF, TAG_GPS_LONGITUDE_REF])
const GPS_RATIONALS = new Set([TAG_GPS_LATITUDE, TAG_GPS_LONGITUDE])
const EMPTY_TAGS = new Set<number>()

function roundCoord(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

function normalizeCoordinates(latitude: number, longitude: number): ExifGpsCoordinates | null {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null
  // Reject Null Island (0, 0) written by uninitialized camera GPS modules.
  if (Math.abs(latitude) < 0.00001 && Math.abs(longitude) < 0.00001) return null
  return { latitude: roundCoord(latitude), longitude: roundCoord(longitude) }
}

function dmsToDecimal(
  dms: readonly number[],
  ref: string | undefined,
  posRef: 'N' | 'E',
  negRef: 'S' | 'W',
): number | null {
  if (dms.length !== 3) return null
  const upper = ref?.trim().toUpperCase()
  if (upper !== posRef && upper !== negRef) return null
  const [deg, min, sec] = dms as [number, number, number]
  if (deg < 0 || min < 0 || sec < 0) return null
  const decimal = deg + min / 60 + sec / 3600
  if (!Number.isFinite(decimal)) return null
  return upper === negRef ? -decimal : decimal
}

/**
 * Extract capture timestamp and GPS coordinates from raw EXIF bytes (either `Exif\0\0`-prefixed
 * APP1 payload or bare TIFF header starting with `II` / `MM`).
 */
export function extractExifMetadataFromBuffer(buf: Uint8Array): ExifPhotoMetadata {
  const empty: ExifPhotoMetadata = { taken: null, location: null }
  if (buf.byteLength < 14) return empty
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)

  let tiffStart = 0
  if (buf[0] === 0x45 && buf[1] === 0x78 && buf[2] === 0x69 && buf[3] === 0x66 && buf[4] === 0x00 && buf[5] === 0x00) {
    tiffStart = 6
  }
  if (tiffStart + 8 > buf.byteLength) return empty

  const b0 = buf[tiffStart]
  const b1 = buf[tiffStart + 1]
  let le: boolean
  if (b0 === 0x49 && b1 === 0x49) le = true
  else if (b0 === 0x4d && b1 === 0x4d) le = false
  else return empty

  if (readU16(view, tiffStart + 2, le) !== 42) return empty
  const ifd0Offset = readU32(view, tiffStart + 4, le)
  if (ifd0Offset === null || ifd0Offset < 8) return empty

  const ifd0 = parseIfd(buf, view, tiffStart, ifd0Offset, le, IFD0_ASCII, IFD0_POINTERS, EMPTY_TAGS)

  // 1. Capture date/time: DateTimeOriginal > DateTimeDigitized > DateTime.
  let taken: ExifTakenTimestamp | null = null
  const exifPtr = ifd0.pointers.get(TAG_EXIF_IFD_POINTER)
  if (exifPtr !== undefined) {
    const exifIfd = parseIfd(buf, view, tiffStart, exifPtr, le, EXIF_ASCII, EMPTY_TAGS, EMPTY_TAGS)
    const original = exifIfd.ascii.get(TAG_DATETIME_ORIGINAL)
    if (original) taken = parseExifDateTime(original)
    if (!taken) {
      const digitized = exifIfd.ascii.get(TAG_DATETIME_DIGITIZED)
      if (digitized) taken = parseExifDateTime(digitized)
    }
  }
  if (!taken) {
    const modified = ifd0.ascii.get(TAG_DATETIME)
    if (modified) taken = parseExifDateTime(modified)
  }

  // 2. GPS coordinates from GPS SubIFD.
  let location: ExifGpsCoordinates | null = null
  const gpsPtr = ifd0.pointers.get(TAG_GPS_IFD_POINTER)
  if (gpsPtr !== undefined) {
    const gpsIfd = parseIfd(buf, view, tiffStart, gpsPtr, le, GPS_ASCII, EMPTY_TAGS, GPS_RATIONALS)
    const latDms = gpsIfd.rationals.get(TAG_GPS_LATITUDE)
    const lngDms = gpsIfd.rationals.get(TAG_GPS_LONGITUDE)
    if (latDms && lngDms) {
      const lat = dmsToDecimal(latDms, gpsIfd.ascii.get(TAG_GPS_LATITUDE_REF), 'N', 'S')
      const lng = dmsToDecimal(lngDms, gpsIfd.ascii.get(TAG_GPS_LONGITUDE_REF), 'E', 'W')
      if (lat !== null && lng !== null) location = normalizeCoordinates(lat, lng)
    }
  }

  return { taken, location }
}

/** Extract capture date/time from raw EXIF bytes. */
export function extractExifTakenFromBuffer(buf: Uint8Array): ExifTakenTimestamp | null {
  return extractExifMetadataFromBuffer(buf).taken
}

async function readCreationViaSips(filePath: string): Promise<ExifTakenTimestamp | null> {
  if (process.platform !== 'darwin') return null
  try {
    const result = await runExecutable('sips', ['-g', 'creation', path.resolve(filePath)], { timeout: 15_000 })
    if (!result.success) return null
    const match = /^\s*creation:\s*(.+)$/m.exec(result.stdout)
    return match?.[1] ? parseExifDateTime(match[1]) : null
  } catch {
    return null
  }
}

async function readGpsViaMdls(filePath: string): Promise<ExifGpsCoordinates | null> {
  if (process.platform !== 'darwin') return null
  try {
    const result = await runExecutable(
      'mdls',
      ['-name', 'kMDItemLatitude', '-name', 'kMDItemLongitude', path.resolve(filePath)],
      { timeout: 15_000 },
    )
    if (!result.success) return null
    const latMatch = /kMDItemLatitude\s*=\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(result.stdout)
    const lngMatch = /kMDItemLongitude\s*=\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(result.stdout)
    if (!latMatch?.[1] || !lngMatch?.[1]) return null
    return normalizeCoordinates(Number(latMatch[1]), Number(lngMatch[1]))
  } catch {
    return null
  }
}

/** Read a photo's EXIF capture timestamp and GPS coordinates in a single pass. */
export async function readPhotoExifMetadata(filePath: string): Promise<ExifPhotoMetadata> {
  if (!isPhotoFile(filePath)) return { taken: null, location: null }
  let parsed: ExifPhotoMetadata = { taken: null, location: null }
  try {
    const meta = await sharp(filePath, { limitInputPixels: 100_000_000 }).metadata()
    if (meta.exif && meta.exif.byteLength > 0) {
      parsed = extractExifMetadataFromBuffer(meta.exif)
    }
  } catch {
    // Fall through to macOS metadata fallbacks for HEIC/HEIF when sharp lacks libheif.
  }
  if (process.platform === 'darwin' && needsImageConversion(filePath)) {
    if (!parsed.taken) parsed.taken = await readCreationViaSips(filePath)
    if (!parsed.location) parsed.location = await readGpsViaMdls(filePath)
  }
  return parsed
}

/** Read a photo's definitive EXIF capture timestamp (`YYYY-MM-DD_HH-MM`), or `null` when absent. */
export async function readPhotoTakenTimestamp(filePath: string): Promise<ExifTakenTimestamp | null> {
  return (await readPhotoExifMetadata(filePath)).taken
}

/** Convenience helper returning the definitive `YYYY-MM-DD_HH-MM` EXIF prefix for a photo, or `null`. */
export async function readPhotoTakenPrefix(filePath: string): Promise<string | null> {
  return (await readPhotoExifMetadata(filePath)).taken?.prefix ?? null
}

const ISO6709_RE = /^([+-]\d{1,2}(?:\.\d+)?)([+-]\d{1,3}(?:\.\d+)?)(?:[+-]\d+(?:\.\d+)?)?\/?$/

/**
 * Parse an ISO 6709 location tag from QuickTime/MP4 containers
 * (for example `+48.8584+002.2945+035.000/` or `+37.3317-122.0307/`).
 */
export function parseIso6709Location(raw: string): ExifGpsCoordinates | null {
  const match = ISO6709_RE.exec(raw.trim())
  if (!match?.[1] || !match[2]) return null
  return normalizeCoordinates(Number(match[1]), Number(match[2]))
}

interface FfprobeTagsJson {
  format?: {
    tags?: Record<string, unknown>
  }
}

function readTagString(tags: Record<string, unknown> | undefined, keys: readonly string[]): string | null {
  if (!tags) return null
  for (const key of keys) {
    for (const [tagKey, value] of Object.entries(tags)) {
      if (tagKey.toLowerCase() === key.toLowerCase() && typeof value === 'string' && value.trim()) {
        return value.trim()
      }
    }
  }
  return null
}

/**
 * Extract definitive wall-clock capture date/time (`com.apple.quicktime.creationdate`, avoiding
 * copy-mutated UTC `creation_time`) and ISO 6709 GPS coordinates from `ffprobe` JSON output.
 */
export function extractVideoMetadataFromFfprobeJson(stdout: string): ExifPhotoMetadata {
  const empty: ExifPhotoMetadata = { taken: null, location: null }
  let parsed: FfprobeTagsJson
  try {
    parsed = JSON.parse(stdout) as FfprobeTagsJson
  } catch {
    return empty
  }
  const tags = parsed.format?.tags
  const rawDate = readTagString(tags, ['com.apple.quicktime.creationdate'])
  const rawLoc = readTagString(tags, ['com.apple.quicktime.location.ISO6709', 'location', 'location-eng'])
  return {
    taken: rawDate ? parseExifDateTime(rawDate) : null,
    location: rawLoc ? parseIso6709Location(rawLoc) : null,
  }
}

/** Read a video's QuickTime/MP4 capture timestamp and GPS coordinates via `ffprobe`, degrading safely if unavailable. */
export async function readVideoCaptureMetadata(filePath: string): Promise<ExifPhotoMetadata> {
  if (!isVideoFile(filePath)) return { taken: null, location: null }
  try {
    const stdout = await runFfmpeg(
      'ffprobe',
      ['-show_entries', 'format_tags', '-of', 'json', '-i', path.resolve(filePath)],
      {
        describe: `ffprobe could not read capture tags from ${filePath}`,
        timeout: 15_000,
      },
    )
    return extractVideoMetadataFromFfprobeJson(stdout)
  } catch {
    return { taken: null, location: null }
  }
}

/** Read capture timestamp and GPS coordinates for either a photo (EXIF) or a video (QuickTime/MP4 container tags). */
export async function readMediaCaptureMetadata(filePath: string): Promise<ExifPhotoMetadata> {
  if (isPhotoFile(filePath)) return await readPhotoExifMetadata(filePath)
  if (isVideoFile(filePath)) return await readVideoCaptureMetadata(filePath)
  return { taken: null, location: null }
}

/** Return the definitive `YYYY-MM-DD_HH-MM` capture prefix for a photo or video, or `null` when absent. */
export async function readMediaTakenPrefix(filePath: string): Promise<string | null> {
  return (await readMediaCaptureMetadata(filePath)).taken?.prefix ?? null
}
