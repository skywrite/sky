import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import sharp from 'sharp'
import type { FaceDetectionEngine } from '#lib/photos/faces/onnxEngine.ts'
import { runExecutable } from '#lib/sys/mod.ts'
import { assert, test } from '#test'
import { rectAfterEdit, type UnitRect } from '#universal/photos/edit.ts'
import { createTestHttpApp } from '../httpTestHelpers.ts'

/** A 120 × 90 photo with a capture time, as a camera would save it. */
async function samplePhoto(r: number, g: number, b: number): Promise<Buffer> {
  return await sharp({ create: { width: 120, height: 90, channels: 3, background: { r, g, b } } })
    .jpeg({ quality: 85 })
    .withExif({ IFD2: { DateTimeOriginal: '2026:06:14 16:45:00' } })
    .toBuffer()
}

const sizeOf = async (file: string): Promise<string> => {
  const meta = await sharp(file).metadata()
  return `${meta.width}x${meta.height}`
}

interface Version {
  id: string
  label: string
  made: string
  current: boolean
}

/** What the viewer's History list would read: each label newest first, with a star on the current one. */
const shown = (versions: Version[]): string => versions.map((v) => `${v.label}${v.current ? '*' : ''}`).join(', ')

const NOTE = `---
title: Park Day
attachments:
  - file: kite.jpg
    rel: Jane Doe
    caption: The red kite over the hill.
  - file: scan.tif
  - file: linked.jpg
---

# Park Day

![Kite](kite.jpg)
`

test('a photo edit takes the photo’s place, keeps every version in its history, and any version can be put back', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-photo-edit-routes-'))
  try {
    const notesDir = path.join(root, 'notes')
    const userDataDir = path.join(root, 'data')
    const trashDir = path.join(root, 'trash')
    // A photo beside a note in the notebook keeps its history under `in-notebook/`.
    const historyDir = path.join(userDataDir, 'state/photo-history/in-notebook/notes/kite.jpg')
    await mkdir(notesDir, { recursive: true })
    const notePath = path.join(notesDir, 'park.md')
    const kitePath = path.join(notesDir, 'kite.jpg')
    const original = await samplePhoto(180, 70, 60)
    await writeFile(notePath, NOTE)
    await writeFile(kitePath, original)
    await writeFile(path.join(notesDir, 'scan.tif'), 'not really a photo')
    await writeFile(path.join(notesDir, 'real.jpg'), await samplePhoto(60, 70, 180))
    await symlink(path.join(notesDir, 'real.jpg'), path.join(notesDir, 'linked.jpg'))

    // The one face in the photo, wherever the picture currently has it.
    let faceBox: UnitRect = { x: 0.25, y: 0.2, w: 0.25, h: 0.3 }
    const fakeEngine: FaceDetectionEngine = {
      modelId: 'buffalo_l',
      detectAndEmbed: async () => [{ box: faceBox, score: 0.98, landmarks: [], embedding: [1, 0, 0, 0] }],
    }
    const revealed: string[] = []
    const app = createTestHttpApp([notesDir], {
      userDataDir,
      trashDir,
      media: {
        skyLocalDir: path.join(root, '.sky-local'),
        cacheDir: path.join(root, 'cache'),
        readPhotosConfig: () => ({
          faceRecognition: true,
          faceModel: 'buffalo_l',
          autoDescribe: false,
          firstNamesInFilenames: false,
        }),
        faceEngine: () => fakeEngine,
        reveal: async (target) => {
          revealed.push(target)
          return { ok: true, label: 'Show in Finder' }
        },
      },
    })
    const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
      app.request(`http://localhost/docs/_api/media/${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })
    const get = (route: string) => app.request(`http://localhost/docs/_api/media/${route}`)
    const kite = 'notes/kite.jpg?document=notes/park.md'
    const metaOf = async (file: string) =>
      (await (await get(`meta/${file}`)).json()) as {
        width?: number
        height?: number
        canEdit: boolean
        editBlocked?: string
        exifDatePrefix?: string
      }
    const versionsOf = async (file = kite) =>
      ((await (await get(`history/${file}`)).json()) as { versions: Version[] }).versions
    const checkFaces = async () =>
      (
        (await (await post(`faces/analyze/${kite}`, { recordAutoTags: false })).json()) as {
          regions: Array<{ regionId: string; decision: { kind: string }; pendingAutoTag: boolean }>
        }
      ).regions[0]!

    // What the viewer learns before offering Edit.
    const kiteMeta = await metaOf(kite)
    const tiffMeta = await metaOf('notes/scan.tif?document=notes/park.md')
    const historyBeforeAnyEdit = await versionsOf()

    // Jane is confirmed on the photo before it is edited.
    const faceBefore = await checkFaces()
    await post('faces/confirm', { regionId: faceBefore.regionId, personName: 'Jane Doe' })

    // Requests that must change nothing.
    const refused = {
      nothingToSave: await post(`edit/${kite}`, { turns: 0 }),
      unreadable: await post(`edit/${kite}`, { turns: 1, crop: { x: 0.5, y: 0, w: 0.9, h: 1 } }),
      tiff: await post('edit/notes/scan.tif?document=notes/park.md', { turns: 1 }),
      symlink: await post('edit/notes/linked.jpg?document=notes/park.md', { turns: 1 }),
      otherSite: await post(
        `edit/${kite}`,
        { turns: 1 },
        { origin: 'https://example.com', 'sec-fetch-site': 'cross-site' },
      ),
    }
    const refusedStatuses = Object.fromEntries(Object.entries(refused).map(([name, res]) => [name, res.status]))
    const tiffMessage = ((await refused.tiff.json()) as { message: string }).message

    assert({
      given: 'a JPEG with a confirmed face, a TIFF photo, a symlinked photo, and requests that carry no real change',
      should: 'offer editing only where Sky can save the result, refuse the rest, and start no history for them',
      actual: {
        kite: [kiteMeta.canEdit, kiteMeta.editBlocked, `${kiteMeta.width}x${kiteMeta.height}`],
        tiff: [tiffMeta.canEdit, tiffMeta.editBlocked?.includes('TIF'), tiffMessage.includes('TIF')],
        historyBeforeAnyEdit,
        refusedStatuses,
        untouchedAfterRefusals: (await readFile(kitePath)).equals(original),
        historyStarted: existsSync(path.join(userDataDir, 'state/photo-history')),
      },
      expected: {
        kite: [true, undefined, '120x90'],
        tiff: [false, true, true],
        historyBeforeAnyEdit: [],
        refusedStatuses: { nothingToSave: 400, unreadable: 400, tiff: 400, symlink: 409, otherSite: 403 },
        untouchedAfterRefusals: true,
        historyStarted: false,
      },
    })

    // One clockwise turn.
    const edit = { turns: 1 as const }
    faceBox = rectAfterEdit(faceBox, edit)!
    const editRes = await post(`edit/${kite}`, edit)
    const edited = (await editRes.json()) as { ok: boolean; width: number; height: number; previous: string }
    const editedBytes = await readFile(kitePath)
    const afterEdit = await versionsOf()
    const rotatedId = afterEdit[0]!.id
    const faceAfterEdit = await checkFaces()
    const lateConfirm = await post('faces/confirm', { regionId: faceBefore.regionId, personName: 'Jane Doe' })
    const thumb = await get(`history-file/${kite}&version=${encodeURIComponent(edited.previous)}&w=160`)
    const whole = await get(`history-file/${kite}&version=${encodeURIComponent(edited.previous)}`)
    const noSuchVersion = await get(`history-file/${kite}&version=2020-01-01_000000_Cropped.jpg`)
    const notAVersion = await get(`history-file/${kite}&version=${encodeURIComponent('../kite.jpg')}`)
    const reveal = await post(`history-reveal/${kite}`, {})

    assert({
      given: 'one clockwise turn saved from the viewer',
      should:
        'put the turned picture under the same name, keep its capture time, leave the note alone, keep both pictures as versions in state, send nothing to the Trash, and keep the confirmed face',
      actual: {
        response: [editRes.status, edited.ok, `${edited.width}x${edited.height}`],
        onDisk: await sizeOf(kitePath),
        captureTime: (await metaOf(kite)).exifDatePrefix,
        noteUnchanged: (await readFile(notePath, 'utf8')) === NOTE,
        history: shown(afterEdit),
        undoNamesTheOriginal: edited.previous === afterEdit[1]!.id,
        versionNames: afterEdit.map((v) => /^\d{4}-\d{2}-\d{2}_\d{6}_(Rotated|Original)\.jpg$/.test(v.id)),
        originalKept: (await readFile(path.join(historyDir, edited.previous))).equals(original),
        editedKept: (await readFile(path.join(historyDir, rotatedId))).equals(editedBytes),
        nothingInTheTrash: existsSync(trashDir),
        noStagingFileLeft: (await readdir(notesDir)).filter((name) => name.startsWith('.sky-edit-')),
        face: [faceAfterEdit.decision.kind, faceAfterEdit.pendingAutoTag],
        answerToTheOldFaceCheck: lateConfirm.status,
        versionPictures: [
          [thumb.status, thumb.headers.get('content-type')],
          [whole.status, Buffer.from(await whole.arrayBuffer()).equals(original)],
          noSuchVersion.status,
          notAVersion.status,
        ],
        reveal: [reveal.status, revealed.map((target) => path.relative(historyDir, target) === rotatedId)],
      },
      expected: {
        response: [200, true, '90x120'],
        onDisk: '90x120',
        captureTime: '2026-06-14_16-45',
        noteUnchanged: true,
        history: 'Rotated*, Original',
        undoNamesTheOriginal: true,
        versionNames: [true, true],
        originalKept: true,
        editedKept: true,
        nothingInTheTrash: false,
        noStagingFileLeft: [],
        face: ['auto', false],
        answerToTheOldFaceCheck: 409,
        versionPictures: [[200, 'image/jpeg'], [200, true], 404, 404],
        reveal: [200, [true]],
      },
    })

    // Undo is putting the previous version back. The edited picture stays in the history.
    faceBox = { x: 0.25, y: 0.2, w: 0.25, h: 0.3 }
    const undoRes = await post(`history-restore/${kite}`, { version: edited.previous })
    const undone = (await undoRes.json()) as { ok: boolean; width: number; height: number; previous: string }
    const faceAfterUndo = await checkFaces()
    const unknown = await post(`history-restore/${kite}`, { version: '2020-01-01_000000_Cropped.jpg' })

    assert({
      given: 'the original put back right after the edit, then a version that does not exist',
      should:
        'restore the original byte for byte, add no version, say which version to go back to, restore the confirmed face exactly, and refuse the unknown one',
      actual: {
        response: [undoRes.status, undone.ok, `${undone.width}x${undone.height}`, undone.previous === rotatedId],
        backToOriginal: (await readFile(kitePath)).equals(original),
        history: shown(await versionsOf()),
        face: [faceAfterUndo.decision.kind, faceAfterUndo.pendingAutoTag],
        unknown: [unknown.status, ((await unknown.json()) as { message: string }).message],
      },
      expected: {
        response: [200, true, '120x90', true],
        backToOriginal: true,
        history: 'Rotated, Original*',
        face: ['auto', false],
        unknown: [404, 'That version is no longer in this photo’s history.'],
      },
    })

    // A crop, then another program changes the photo, then the original is put back.
    const cropRes = await post(`edit/${kite}`, { turns: 0, crop: { x: 0.25, y: 0, w: 0.5, h: 1 } })
    const cropped = (await cropRes.json()) as { width: number; height: number }
    const croppedSize = await sizeOf(kitePath)
    const elsewhere = await samplePhoto(10, 200, 10)
    await writeFile(kitePath, elsewhere)
    const whileChanged = shown(await versionsOf())
    const rescueRes = await post(`history-restore/${kite}`, { version: edited.previous })
    const rescue = (await rescueRes.json()) as { previous: string }
    const afterRescue = {
      history: shown(await versionsOf()),
      outsidePictureKept: (await readFile(path.join(historyDir, rescue.previous))).equals(elsewhere),
      photoIsOriginalAgain: (await readFile(kitePath)).equals(original),
    }

    // Renaming the photo takes its history along.
    const renameRes = await post(`rename/${kite}`, { newName: 'red-kite.jpg' })
    const renamedHistory = path.join(userDataDir, 'state/photo-history/in-notebook/notes/red-kite.jpg')

    assert({
      given: 'a crop, a change made outside Sky, the original put back, and then a rename',
      should:
        'save the crop as a version, keep the outside picture before replacing it, and move the whole history to the new name',
      actual: {
        cropped: [cropRes.status, `${cropped.width}x${cropped.height}`, croppedSize],
        whileChanged,
        afterRescue,
        rename: renameRes.status,
        historyUnderTheNewName: shown(await versionsOf('notes/red-kite.jpg?document=notes/park.md')),
        folders: [existsSync(historyDir), (await readdir(renamedHistory)).length],
      },
      expected: {
        cropped: [200, '60x90', '60x90'],
        whileChanged: 'Cropped, Rotated, Original',
        afterRescue: {
          history: 'Edited elsewhere, Cropped, Rotated, Original*',
          outsidePictureKept: true,
          photoIsOriginalAgain: true,
        },
        rename: 200,
        historyUnderTheNewName: 'Edited elsewhere, Cropped, Rotated, Original*',
        folders: [false, 4],
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a photo in a day’s files keeps its history under the same path in state', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-photo-edit-day-'))
  try {
    const momentRel = 'time/2026/W24/06-14/actions/moments/Kite-Afternoon.md'
    const userDataDir = path.join(root, '.user-data')
    const photosDir = path.join(userDataDir, 'attachments/2026/06/14/moments/Kite-Afternoon')
    await mkdir(path.dirname(path.join(root, momentRel)), { recursive: true })
    await mkdir(photosDir, { recursive: true })
    await writeFile(
      path.join(root, momentRel),
      '---\nsummary: Kite Afternoon\nattachments:\n  - file: moments/Kite-Afternoon/Launch.jpg\n---\n',
    )
    await writeFile(path.join(photosDir, 'Launch.jpg'), await samplePhoto(180, 70, 60))

    const app = createTestHttpApp([path.join(root, 'time')], {
      userDataDir,
      media: { skyLocalDir: path.join(root, '.sky-local'), cacheDir: path.join(root, 'cache') },
    })
    const address = `time/2026/W24/06-14/actions/moments/moments/Kite-Afternoon/Launch.jpg?document=${encodeURIComponent(momentRel)}`
    const res = await app.request(`http://localhost/docs/_api/media/edit/${address}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ turns: 1 }),
    })
    const historyDir = path.join(
      userDataDir,
      'state/photo-history/attachments/2026/06/14/moments/Kite-Afternoon/Launch.jpg',
    )

    assert({
      given: 'a photo in a Moment’s folder, turned once',
      should:
        'keep its two versions in state, under the path the photo has in the data folder, and add nothing beside the photo',
      actual: {
        status: res.status,
        versions: (await readdir(historyDir)).map((name) => name.replace(/^\d{4}-\d{2}-\d{2}_\d{6}_/, '')).toSorted(),
        besideThePhoto: await readdir(photosDir),
      },
      expected: { status: 200, versions: ['Original.jpg', 'Rotated.jpg'], besideThePhoto: ['Launch.jpg'] },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a photo pulled in from a message cannot be edited or restored', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-photo-edit-message-'))
  try {
    const msgRel = 'time/2026/W24/06-14/actions/messages/12-01_slack_Alex-to-eng_Workspace-Updates.md'
    const userDataDir = path.join(root, '.user-data')
    const filesDir = path.join(userDataDir, 'attachments/2026/06/14/workspace-updates')
    await mkdir(path.dirname(path.join(root, msgRel)), { recursive: true })
    await mkdir(filesDir, { recursive: true })
    await writeFile(
      path.join(root, msgRel),
      '---\nfrom: Alex Rivera\nmedium: Slack\nattachments:\n  - file: workspace-updates/screenshot.jpg\n---\n',
    )
    const screenshot = await samplePhoto(120, 120, 180)
    await writeFile(path.join(filesDir, 'screenshot.jpg'), screenshot)

    const app = createTestHttpApp([path.join(root, 'time')], {
      userDataDir,
      media: { skyLocalDir: path.join(root, '.sky-local'), cacheDir: path.join(root, 'cache') },
    })
    const address = `time/2026/W24/06-14/actions/messages/workspace-updates/screenshot.jpg?document=${encodeURIComponent(msgRel)}`
    const post = (route: string, body: unknown) =>
      app.request(`http://localhost/docs/_api/media/${route}/${address}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const meta = (await (await app.request(`http://localhost/docs/_api/media/meta/${address}`)).json()) as {
      canEdit: boolean
      editBlocked?: string
    }
    const edit = await post('edit', { turns: 1 })
    const restore = await post('history-restore', { version: '2026-06-14_101500_Original.jpg' })

    assert({
      given: 'a screenshot that arrived with a Slack message',
      should: 'not offer editing, and refuse an edit or a restore while leaving the file as it arrived',
      actual: {
        meta: [meta.canEdit, meta.editBlocked],
        edit: [edit.status, ((await edit.json()) as { message: string }).message],
        restore: restore.status,
        untouched: (await readFile(path.join(filesDir, 'screenshot.jpg'))).equals(screenshot),
        historyStarted: existsSync(path.join(userDataDir, 'state/photo-history')),
      },
      expected: {
        meta: [false, undefined],
        edit: [409, 'Photos pulled in from messages stay as they arrived, so this one can’t be edited here.'],
        restore: 409,
        untouched: true,
        historyStarted: false,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a HEIC photo is offered for editing on a Mac and refused, with the reason, anywhere else', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-photo-edit-heic-elsewhere-'))
  try {
    const notesDir = path.join(root, 'notes')
    await mkdir(notesDir, { recursive: true })
    await writeFile(path.join(notesDir, 'park.md'), '---\ntitle: Park Day\nattachments:\n  - file: beach.heic\n---\n')
    await writeFile(path.join(notesDir, 'beach.heic'), 'stands in for a photo; nothing reads it here')
    const answers = async (platform: NodeJS.Platform) => {
      const app = createTestHttpApp([notesDir], {
        userDataDir: path.join(root, 'data'),
        media: { skyLocalDir: path.join(root, '.sky-local'), cacheDir: path.join(root, 'cache'), platform },
      })
      const address = 'notes/beach.heic?document=notes/park.md'
      const meta = (await (await app.request(`http://localhost/docs/_api/media/meta/${address}`)).json()) as {
        canEdit: boolean
        editBlocked?: string
      }
      return { meta, app, address }
    }
    const mac = await answers('darwin')
    const linux = await answers('linux')
    const refused = await linux.app.request(`http://localhost/docs/_api/media/edit/${linux.address}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ turns: 1 }),
    })

    assert({
      given: 'the same HEIC photo, asked about on a Mac and on a Linux computer',
      should: 'offer Edit on the Mac, and elsewhere say that only a Mac can save HEIC',
      actual: {
        mac: [mac.meta.canEdit, mac.meta.editBlocked],
        linux: [linux.meta.canEdit, linux.meta.editBlocked?.includes('only when Sky runs on a Mac')],
        refused: [refused.status, ((await refused.json()) as { message: string }).message.includes('Mac')],
      },
      expected: { mac: [true, undefined], linux: [false, true], refused: [400, true] },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// HEIC is read and written by macOS's own tool, so this runs only on a Mac.
test(
  {
    name: 'a HEIC photo is edited in place, stays HEIC, and its versions show as pictures a browser can open',
    skip: process.platform !== 'darwin',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'sky-photo-edit-heic-'))
    try {
      const notesDir = path.join(root, 'notes')
      const userDataDir = path.join(root, 'data')
      const historyDir = path.join(userDataDir, 'state/photo-history/in-notebook/notes/beach.heic')
      await mkdir(notesDir, { recursive: true })
      await writeFile(path.join(notesDir, 'park.md'), '---\ntitle: Park Day\nattachments:\n  - file: beach.heic\n---\n')
      const sips = async (...args: string[]) => {
        const result = await runExecutable('sips', args, { timeout: 30_000 })
        if (!result.success) throw new Error(result.stderr)
        return result.stdout
      }
      const jpeg = path.join(root, 'beach.jpg')
      const heicPath = path.join(notesDir, 'beach.heic')
      await writeFile(jpeg, await samplePhoto(60, 140, 200))
      await sips('-s', 'format', 'heic', jpeg, '--out', heicPath)
      const original = await readFile(heicPath)
      /** What macOS reads from the file: its format and its size. */
      const onDisk = async () => {
        const out = await sips('-g', 'format', '-g', 'pixelWidth', '-g', 'pixelHeight', heicPath)
        const value = (key: string) => new RegExp(`${key}: (\\w+)`).exec(out)?.[1]
        return `${value('format')} ${value('pixelWidth')}x${value('pixelHeight')}`
      }
      const before = await onDisk()

      const app = createTestHttpApp([notesDir], {
        userDataDir,
        media: { skyLocalDir: path.join(root, '.sky-local'), cacheDir: path.join(root, 'cache') },
      })
      const address = 'notes/beach.heic?document=notes/park.md'
      const post = (route: string, body: unknown) =>
        app.request(`http://localhost/docs/_api/media/${route}/${address}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      const editRes = await post('edit', { turns: 1 })
      const edited = (await editRes.json()) as { width: number; height: number; previous: string }
      const afterEdit = await onDisk()
      const versions = (
        (await (await app.request(`http://localhost/docs/_api/media/history/${address}`)).json()) as {
          versions: Version[]
        }
      ).versions
      const whole = await app.request(
        `http://localhost/docs/_api/media/history-file/${address}&version=${encodeURIComponent(edited.previous)}`,
      )
      const small = await app.request(
        `http://localhost/docs/_api/media/history-file/${address}&version=${encodeURIComponent(edited.previous)}&w=160`,
      )
      const undoRes = await post('history-restore', { version: edited.previous })

      assert({
        given: 'a 120 × 90 HEIC photo, turned once from the viewer, then put back',
        should:
          'save the turned picture as HEIC under the same name, keep both versions as HEIC, show a version as a JPEG, and restore the original byte for byte',
        actual: {
          before,
          edit: [editRes.status, `${edited.width}x${edited.height}`, afterEdit],
          history: shown(versions),
          versionFiles: (await readdir(historyDir)).map((name) => path.extname(name)),
          versionPictures: [
            [whole.status, whole.headers.get('content-type')],
            [small.status, small.headers.get('content-type')],
          ],
          undo: [undoRes.status, (await readFile(heicPath)).equals(original)],
        },
        expected: {
          before: 'heic 120x90',
          edit: [200, '90x120', 'heic 90x120'],
          history: 'Rotated*, Original',
          versionFiles: ['.heic', '.heic'],
          versionPictures: [
            [200, 'image/jpeg'],
            [200, 'image/jpeg'],
          ],
          undo: [200, true],
        },
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)
