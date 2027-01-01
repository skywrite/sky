/**
 * The picture a crop or rotate produces: the photo's own pixels, turned and trimmed, saved in the
 * photo's own format with its capture date, place and color profile intact.
 *
 * The camera's orientation flag is applied to the pixels first and then cleared, so the saved
 * file looks the same in every program whether or not it reads the flag.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'
import { runExecutable } from '#lib/sys/mod.ts'
import { changesPicture, cropPixels, isWholePicture, type PhotoEdit, turnedSize } from '#universal/photos/edit.ts'
import { isPhotoFile } from './mediaTypes.ts'

export type EditablePhotoFormat = 'jpeg' | 'png' | 'webp' | 'heic'

/** The formats an edited photo can be saved back in, by extension. */
const EDITABLE_FORMATS: Record<string, EditablePhotoFormat> = {
  '.jpg': 'jpeg',
  '.jpeg': 'jpeg',
  '.png': 'png',
  '.webp': 'webp',
  '.heic': 'heic',
  '.heif': 'heic',
}

/** The same ceiling previews use, so a photo that can be shown can be edited. */
const MAX_INPUT_PIXELS = 100_000_000

/**
 * High enough that a few rounds of editing leave no visible trace, without doubling the size of
 * a phone photo.
 */
const LOSSY_QUALITY = 92

/** Unpacking and packing a full-size phone photo takes about a second; this is for a stuck tool, not a slow one. */
const SIPS_TIMEOUT_MS = 60_000

/** A photo Sky cannot edit, with the reason in words for the person. */
export class PhotoEditRefused extends Error {}

/**
 * Whether an edited copy of this photo can be saved in its own format, and why not when it cannot.
 * HEIC is read and written by macOS's own `sips`, so it can be edited only where Sky runs on a Mac.
 */
export function photoEditSupport(
  fileName: string,
  platform: NodeJS.Platform = process.platform,
): { ok: true; format: EditablePhotoFormat } | { ok: false; reason: string } {
  const ext = path.extname(fileName).toLowerCase()
  const format = EDITABLE_FORMATS[ext]
  if (format === 'heic' && platform !== 'darwin') {
    return {
      ok: false,
      reason:
        'HEIC photos can be cropped and rotated only when Sky runs on a Mac, which has the tool that saves them. Open the original to edit it in another app.',
    }
  }
  if (format) return { ok: true, format }
  if (!isPhotoFile(fileName)) return { ok: false, reason: 'Only photos can be cropped or rotated.' }
  const kinds = platform === 'darwin' ? 'JPEG, PNG, WebP and HEIC' : 'JPEG, PNG and WebP'
  return {
    ok: false,
    reason: `Sky can crop and rotate ${kinds} photos. This one is ${ext.slice(1).toUpperCase()}, so open the original to edit it in another app.`,
  }
}

export interface RenderedPhotoEdit {
  data: Uint8Array
  width: number
  height: number
}

/** The picture at `inputPath`, turned and cropped as the edit says, with everything it carries kept. */
async function editedPicture(inputPath: string, edit: PhotoEdit) {
  const meta = await sharp(inputPath, { limitInputPixels: MAX_INPUT_PIXELS }).metadata()
  if ((meta.pages ?? 1) > 1) throw new PhotoEditRefused('Animated pictures can’t be cropped or rotated.')
  const shown = meta.autoOrient ?? { width: meta.width, height: meta.height }
  const turned = turnedSize(shown.width, shown.height, edit.turns)

  let picture = sharp(inputPath, { limitInputPixels: MAX_INPUT_PIXELS }).autoOrient()
  if (edit.turns) picture = picture.rotate(edit.turns * 90)
  if (!isWholePicture(edit.crop)) picture = picture.extract(cropPixels(edit.crop, turned.width, turned.height))
  return { picture: picture.keepMetadata(), meta }
}

async function sips(args: string[]): Promise<void> {
  const result = await runExecutable('sips', args, { timeout: SIPS_TIMEOUT_MS })
  if (!result.success) throw new Error(result.stderr.trim() || 'macOS could not convert this photo.')
}

/**
 * A HEIC edit goes through macOS: the image library here can neither read nor write HEIC, and
 * `sips` does both. `sips` unpacks the photo to a lossless PNG, the same turn-and-crop as every
 * other format runs on that, and `sips` packs the result as HEIC again, so the photo is
 * compressed once, at the end.
 *
 * Two things here look replaceable and are not. The PNG carries the capture time, the place and
 * the color profile in both directions; a TIFF in between loses the first two. And `sips` can
 * turn and crop by itself, but its crop goes wrong for a box that starts at a left corner of the
 * picture: it comes out centered, or not cropped at all.
 */
async function renderHeicEdit(sourcePath: string, edit: PhotoEdit): Promise<RenderedPhotoEdit> {
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'sky-heic-edit-'))
  try {
    const unpacked = path.join(workDir, 'unpacked.png')
    const edited = path.join(workDir, 'edited.png')
    const packed = path.join(workDir, `edited${path.extname(sourcePath).toLowerCase()}`)
    await sips(['-s', 'format', 'png', path.resolve(sourcePath), '--out', unpacked])
    const { picture } = await editedPicture(unpacked, edit)
    // Uncompressed: this file lives for a moment, and squeezing it costs more time than it saves.
    const info = await picture.png({ compressionLevel: 0 }).toFile(edited)
    await sips(['-s', 'format', 'heic', edited, '--out', packed])
    return { data: new Uint8Array(await readFile(packed)), width: info.width, height: info.height }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

/** The edited picture as bytes, read from the photo on disk; the file itself is left alone. */
export async function renderPhotoEdit(sourcePath: string, edit: PhotoEdit): Promise<RenderedPhotoEdit> {
  const support = photoEditSupport(sourcePath)
  if (!support.ok) throw new PhotoEditRefused(support.reason)
  if (!changesPicture(edit)) throw new PhotoEditRefused('Turn or crop the photo first; there is nothing to save yet.')
  if (support.format === 'heic') return await renderHeicEdit(sourcePath, edit)

  const { picture, meta } = await editedPicture(sourcePath, edit)
  const encoded =
    support.format === 'jpeg'
      ? // Sharper color sampling is kept when the photo has it; phones do not, and matching them keeps the file size close.
        picture.jpeg({
          quality: LOSSY_QUALITY,
          chromaSubsampling: meta.chromaSubsampling === '4:4:4' ? '4:4:4' : '4:2:0',
        })
      : support.format === 'webp'
        ? picture.webp({ quality: LOSSY_QUALITY })
        : picture.png()

  const { data, info } = await encoded.toBuffer({ resolveWithObject: true })
  return { data: new Uint8Array(data), width: info.width, height: info.height }
}
