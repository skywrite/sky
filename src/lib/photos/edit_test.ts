import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import sharp from 'sharp'
import { runExecutable } from '#lib/sys/mod.ts'
import { assert, test } from '#test'
import { PhotoEditRefused, photoEditSupport, renderPhotoEdit } from './edit.ts'
import { extractExifMetadataFromBuffer } from './exif.ts'

const WIDTH = 400
const HEIGHT = 300

/** Four colored quarters as stored: red and green on top, blue and yellow below. */
function quarters(): Buffer {
  const raw = Buffer.alloc(WIDTH * HEIGHT * 3)
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const left = x < WIDTH / 2
      const top = y < HEIGHT / 2
      raw.set(top ? (left ? [255, 0, 0] : [0, 255, 0]) : left ? [0, 0, 255] : [255, 255, 0], (y * WIDTH + x) * 3)
    }
  }
  return raw
}

function colorName(r: number, g: number, b: number): string {
  if (r > 180 && g < 90 && b < 90) return 'red'
  if (r < 90 && g > 180 && b < 90) return 'green'
  if (r < 90 && g < 90 && b > 180) return 'blue'
  if (r > 180 && g > 180 && b < 90) return 'yellow'
  return `other(${r},${g},${b})`
}

/** The picture's size and the color in each corner, read as any viewer would show it. */
async function look(data: Uint8Array): Promise<{ size: string; corners: string }> {
  const { data: pixels, info } = await sharp(data)
    .autoOrient()
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const at = (x: number, y: number) => {
    const i = (y * info.width + x) * info.channels
    return colorName(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!)
  }
  const inset = 10
  return {
    size: `${info.width}x${info.height}`,
    corners: [
      at(inset, inset),
      at(info.width - inset, inset),
      at(inset, info.height - inset),
      at(info.width - inset, info.height - inset),
    ].join(' '),
  }
}

test('photoEditSupport names the photo formats Sky can save back and explains the rest', () => {
  const heicElsewhere = photoEditSupport('IMG_0001.HEIC', 'linux')
  const tiffOnAMac = photoEditSupport('scan.tif', 'darwin')
  const tiffElsewhere = photoEditSupport('scan.tif', 'linux')
  const pdf = photoEditSupport('notes.pdf')

  assert({
    given: 'JPEG, PNG and WebP names, HEIC on a Mac and elsewhere, a TIFF and a PDF',
    should: 'allow HEIC only on a Mac, and give a reason in plain words for whatever it refuses',
    actual: {
      jpg: photoEditSupport('a.jpg'),
      jpeg: photoEditSupport('folder/b.JPEG'),
      png: photoEditSupport('c.png'),
      webp: photoEditSupport('d.webp'),
      heicOnAMac: photoEditSupport('IMG_0001.HEIC', 'darwin'),
      heifOnAMac: photoEditSupport('IMG_0002.heif', 'darwin'),
      heicElsewhereSaysWhy:
        !heicElsewhere.ok && heicElsewhere.reason.includes('Mac') && heicElsewhere.reason.includes('another app'),
      tiffNamesItsFormat: [
        !tiffOnAMac.ok && tiffOnAMac.reason.includes('TIF') && tiffOnAMac.reason.includes('HEIC'),
        !tiffElsewhere.ok && tiffElsewhere.reason.includes('TIF') && !tiffElsewhere.reason.includes('HEIC'),
      ],
      pdf,
    },
    expected: {
      jpg: { ok: true, format: 'jpeg' },
      jpeg: { ok: true, format: 'jpeg' },
      png: { ok: true, format: 'png' },
      webp: { ok: true, format: 'webp' },
      heicOnAMac: { ok: true, format: 'heic' },
      heifOnAMac: { ok: true, format: 'heic' },
      heicElsewhereSaysWhy: true,
      tiffNamesItsFormat: [true, true],
      pdf: { ok: false, reason: 'Only photos can be cropped or rotated.' },
    },
  })
})

test('renderPhotoEdit turns and crops the picture as displayed and keeps its date, place and color profile', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sky-photo-edit-test-'))
  try {
    // Stored sideways with the camera's "rotate me" flag, as a phone held upright saves it.
    const sideways = path.join(dir, 'sideways.jpg')
    await writeFile(
      sideways,
      await sharp(quarters(), { raw: { width: WIDTH, height: HEIGHT, channels: 3 } })
        .withExif({
          IFD2: { DateTimeOriginal: '2026:06:14 16:45:00' },
          IFD3: {
            GPSLatitudeRef: 'N',
            GPSLatitude: '48/1 51/1 30/1',
            GPSLongitudeRef: 'E',
            GPSLongitude: '2/1 17/1 40/1',
          },
        })
        .withIccProfile('p3')
        .withMetadata({ orientation: 6 })
        .jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
        .toBuffer(),
    )
    const before = await readFile(sideways)

    const turned = await renderPhotoEdit(sideways, { turns: 1 })
    const turnedBack = await renderPhotoEdit(sideways, { turns: 3 })
    const cropped = await renderPhotoEdit(sideways, { turns: 0, crop: { x: 0, y: 0, w: 0.5, h: 0.5 } })
    const turnedThenCropped = await renderPhotoEdit(sideways, { turns: 1, crop: { x: 0.5, y: 0, w: 0.5, h: 0.5 } })

    assert({
      given: 'a photo stored sideways that displays as 300 × 400 with blue, red, yellow and green corners',
      should: 'turn what is displayed, and crop the turned picture, not the stored pixels',
      actual: {
        displayed: await look(before),
        turned: await look(turned.data),
        turnedBack: await look(turnedBack.data),
        cropped: await look(cropped.data),
        turnedThenCropped: await look(turnedThenCropped.data),
        reportedSizes: [turned, cropped, turnedThenCropped].map((r) => `${r.width}x${r.height}`),
      },
      expected: {
        displayed: { size: '300x400', corners: 'blue red yellow green' },
        turned: { size: '400x300', corners: 'yellow blue green red' },
        turnedBack: { size: '400x300', corners: 'red green blue yellow' },
        cropped: { size: '150x200', corners: 'blue blue blue blue' },
        turnedThenCropped: { size: '200x150', corners: 'blue blue blue blue' },
        reportedSizes: ['400x300', '150x200', '200x150'],
      },
    })

    const meta = await sharp(turned.data).metadata()
    const exif = meta.exif ? extractExifMetadataFromBuffer(meta.exif) : null

    assert({
      given:
        'the turned copy of a photo carrying a capture time, GPS position, a P3 color profile and an orientation flag',
      should: 'keep the time, the place and the profile, clear the flag, stay a JPEG, and leave the file on disk alone',
      actual: {
        format: meta.format,
        taken: exif?.taken?.prefix,
        location: exif?.location,
        colorProfile: Boolean(meta.icc && meta.icc.byteLength > 0),
        orientationFlag: meta.orientation ?? 1,
        chroma: meta.chromaSubsampling,
        fileUntouched: (await readFile(sideways)).equals(before),
      },
      expected: {
        format: 'jpeg',
        taken: '2026-06-14_16-45',
        location: { latitude: 48.858333, longitude: 2.294444 },
        colorProfile: true,
        orientationFlag: 1,
        chroma: '4:4:4',
        fileUntouched: true,
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('renderPhotoEdit saves PNG and WebP photos back in their own format', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sky-photo-edit-test-'))
  try {
    const seeThrough = path.join(dir, 'see-through.png')
    await writeFile(
      seeThrough,
      await sharp({ create: { width: 40, height: 30, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.5 } } })
        .png()
        .toBuffer(),
    )
    const web = path.join(dir, 'web.webp')
    await writeFile(
      web,
      await sharp(quarters(), { raw: { width: WIDTH, height: HEIGHT, channels: 3 } })
        .webp({ quality: 95 })
        .toBuffer(),
    )

    const png = await sharp((await renderPhotoEdit(seeThrough, { turns: 1 })).data).metadata()
    const webp = await renderPhotoEdit(web, { turns: 2, crop: { x: 0, y: 0, w: 0.5, h: 0.5 } })

    assert({
      given: 'a half-transparent PNG turned once, and a WebP turned upside down then cropped to its top-left quarter',
      should: 'stay PNG with its transparency, and stay WebP showing the quarter that was bottom-right',
      actual: {
        png: { format: png.format, size: `${png.width}x${png.height}`, alpha: png.hasAlpha },
        webp: { format: (await sharp(webp.data).metadata()).format, ...(await look(webp.data)) },
      },
      expected: {
        png: { format: 'png', size: '30x40', alpha: true },
        webp: { format: 'webp', size: '200x150', corners: 'yellow yellow yellow yellow' },
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('renderPhotoEdit refuses what it cannot save, in words for the person', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sky-photo-edit-test-'))
  try {
    const plain = path.join(dir, 'plain.jpg')
    await writeFile(
      plain,
      await sharp(quarters(), { raw: { width: WIDTH, height: HEIGHT, channels: 3 } })
        .jpeg()
        .toBuffer(),
    )
    const moving = path.join(dir, 'moving.webp')
    await writeFile(
      moving,
      // Two different frames: identical ones collapse into a still picture.
      await sharp(Buffer.concat([quarters(), Buffer.alloc(WIDTH * HEIGHT * 3)]), {
        raw: { width: WIDTH, height: HEIGHT * 2, channels: 3, pageHeight: HEIGHT },
      })
        .webp({ delay: [120, 120], loop: 0 })
        .toBuffer(),
    )

    const refusal = async (file: string, edit: Parameters<typeof renderPhotoEdit>[1]): Promise<string> => {
      try {
        await renderPhotoEdit(file, edit)
        return 'saved'
      } catch (err) {
        return err instanceof PhotoEditRefused ? err.message : `unexpected: ${String(err)}`
      }
    }

    assert({
      given: 'an edit that changes nothing, a TIFF photo, and an animated WebP',
      should: 'refuse each with its own reason instead of saving a damaged picture',
      actual: {
        nothingToSave: await refusal(plain, { turns: 0 }),
        tiff: (await refusal(path.join(dir, 'scan.tif'), { turns: 1 })).includes('TIF'),
        animated: await refusal(moving, { turns: 1 }),
        plainStillSaves: await refusal(plain, { turns: 1 }),
      },
      expected: {
        nothingToSave: 'Turn or crop the photo first; there is nothing to save yet.',
        tiff: true,
        animated: 'Animated pictures can’t be cropped or rotated.',
        plainStillSaves: 'saved',
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// HEIC is read and written by macOS's own tool, so this runs only on a Mac.
test(
  {
    name: 'renderPhotoEdit turns and crops a HEIC photo, keeps it HEIC, and keeps its capture time and place',
    skip: process.platform !== 'darwin',
    timeout: 60000,
  },
  async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sky-photo-edit-heic-test-'))
    try {
      const sips = async (...args: string[]) => {
        const result = await runExecutable('sips', args, { timeout: 30_000 })
        if (!result.success) throw new Error(result.stderr)
        return result.stdout
      }
      // The colored quarters with a capture time and a place, made into a HEIC the way a Mac would.
      const jpeg = path.join(dir, 'quarters.jpg')
      const heic = path.join(dir, 'quarters.heic')
      await writeFile(
        jpeg,
        await sharp(quarters(), { raw: { width: WIDTH, height: HEIGHT, channels: 3 } })
          .withExif({
            IFD2: { DateTimeOriginal: '2026:06:14 16:45:00' },
            IFD3: {
              GPSLatitudeRef: 'N',
              GPSLatitude: '48/1 51/1 30/1',
              GPSLongitudeRef: 'E',
              GPSLongitude: '2/1 17/1 40/1',
            },
          })
          .jpeg({ quality: 98, chromaSubsampling: '4:4:4' })
          .toBuffer(),
      )
      await sips('-s', 'format', 'heic', jpeg, '--out', heic)
      const before = await readFile(heic)

      /** A HEIC as a viewer would show it: macOS unpacks it, then the usual look. */
      const lookAtHeic = async (data: Uint8Array, name: string) => {
        const packed = path.join(dir, `${name}.heic`)
        const unpacked = path.join(dir, `${name}.png`)
        await writeFile(packed, data)
        await sips('-s', 'format', 'png', packed, '--out', unpacked)
        const format = /format: (\w+)/.exec(await sips('-g', 'format', packed))?.[1]
        return { format, ...(await look(await readFile(unpacked))) }
      }

      const turned = await renderPhotoEdit(heic, { turns: 1 })
      // The top-left quarter: a box starting at a left corner is the case macOS's own crop gets wrong.
      const corner = await renderPhotoEdit(heic, { turns: 0, crop: { x: 0, y: 0, w: 0.5, h: 0.5 } })
      const turnedThenCropped = await renderPhotoEdit(heic, { turns: 1, crop: { x: 0.5, y: 0, w: 0.5, h: 0.5 } })
      const meta = await sharp(turned.data).metadata()
      const exif = meta.exif ? extractExifMetadataFromBuffer(meta.exif) : null

      assert({
        given: 'a HEIC photo showing red, green, blue and yellow quarters, with a capture time and a GPS position',
        should:
          'turn and crop it like any other photo, save it as HEIC, keep the time and the place, and leave the file alone',
        actual: {
          turned: await lookAtHeic(turned.data, 'turned'),
          corner: await lookAtHeic(corner.data, 'corner'),
          turnedThenCropped: await lookAtHeic(turnedThenCropped.data, 'turned-then-cropped'),
          reportedSizes: [turned, corner, turnedThenCropped].map((r) => `${r.width}x${r.height}`),
          taken: exif?.taken?.prefix,
          location: exif?.location,
          fileUntouched: (await readFile(heic)).equals(before),
        },
        expected: {
          turned: { format: 'heic', size: '300x400', corners: 'blue red yellow green' },
          corner: { format: 'heic', size: '200x150', corners: 'red red red red' },
          turnedThenCropped: { format: 'heic', size: '150x200', corners: 'red red red red' },
          reportedSizes: ['300x400', '200x150', '150x200'],
          taken: '2026-06-14_16-45',
          location: { latitude: 48.858333, longitude: 2.294444 },
          fileUntouched: true,
        },
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
)
