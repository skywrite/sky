/**
 * The picture a crop or rotate produces: the photo's own pixels, turned and trimmed, saved in the
 * photo's own format with its capture date, place and color profile intact.
 *
 * The camera's orientation flag is applied to the pixels first and then cleared, so the saved
 * file looks the same in every program whether or not it reads the flag.
 */

import * as path from 'node:path'
import sharp from 'sharp'
import { changesPicture, cropPixels, isWholePicture, type PhotoEdit, turnedSize } from '#universal/photos/edit.ts'
import { isPhotoFile } from './mediaTypes.ts'

export type EditablePhotoFormat = 'jpeg' | 'png' | 'webp'

/** The formats an edited photo can be saved back in, by extension. HEIC is missing: Sky can read it on a Mac but not write it. */
const EDITABLE_FORMATS: Record<string, EditablePhotoFormat> = {
  '.jpg': 'jpeg',
  '.jpeg': 'jpeg',
  '.png': 'png',
  '.webp': 'webp',
}

/** The same ceiling previews use, so a photo that can be shown can be edited. */
const MAX_INPUT_PIXELS = 100_000_000

/**
 * High enough that a few rounds of editing leave no visible trace, without doubling the size of
 * a phone photo.
 */
const LOSSY_QUALITY = 92

/** A photo Sky cannot edit, with the reason in words for the person. */
export class PhotoEditRefused extends Error {}

/** Whether an edited copy of this photo can be saved in its own format, and why not when it cannot. */
export function photoEditSupport(
  fileName: string,
): { ok: true; format: EditablePhotoFormat } | { ok: false; reason: string } {
  const ext = path.extname(fileName).toLowerCase()
  const format = EDITABLE_FORMATS[ext]
  if (format) return { ok: true, format }
  if (!isPhotoFile(fileName)) return { ok: false, reason: 'Only photos can be cropped or rotated.' }
  return {
    ok: false,
    reason: `Sky can crop and rotate JPEG, PNG and WebP photos. This one is ${ext.slice(1).toUpperCase()}, so open the original to edit it in another app.`,
  }
}

export interface RenderedPhotoEdit {
  data: Uint8Array
  width: number
  height: number
}

/** The edited picture as bytes, read from the photo on disk; the file itself is left alone. */
export async function renderPhotoEdit(sourcePath: string, edit: PhotoEdit): Promise<RenderedPhotoEdit> {
  const support = photoEditSupport(sourcePath)
  if (!support.ok) throw new PhotoEditRefused(support.reason)
  if (!changesPicture(edit)) throw new PhotoEditRefused('Turn or crop the photo first; there is nothing to save yet.')

  const meta = await sharp(sourcePath, { limitInputPixels: MAX_INPUT_PIXELS }).metadata()
  if ((meta.pages ?? 1) > 1) throw new PhotoEditRefused('Animated pictures can’t be cropped or rotated.')
  const shown = meta.autoOrient ?? { width: meta.width, height: meta.height }
  const turned = turnedSize(shown.width, shown.height, edit.turns)

  let picture = sharp(sourcePath, { limitInputPixels: MAX_INPUT_PIXELS }).autoOrient()
  if (edit.turns) picture = picture.rotate(edit.turns * 90)
  if (!isWholePicture(edit.crop)) picture = picture.extract(cropPixels(edit.crop, turned.width, turned.height))
  picture = picture.keepMetadata()

  if (support.format === 'jpeg') {
    // Sharper color sampling is kept when the photo has it; phones do not, and matching them keeps the file size close.
    picture = picture.jpeg({
      quality: LOSSY_QUALITY,
      chromaSubsampling: meta.chromaSubsampling === '4:4:4' ? '4:4:4' : '4:2:0',
    })
  } else if (support.format === 'webp') {
    picture = picture.webp({ quality: LOSSY_QUALITY })
  } else {
    picture = picture.png()
  }

  const { data, info } = await picture.toBuffer({ resolveWithObject: true })
  return { data: new Uint8Array(data), width: info.width, height: info.height }
}
