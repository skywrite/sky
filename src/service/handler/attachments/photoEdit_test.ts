import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'
import type { FaceDetectionEngine } from '#lib/photos/faces/onnxEngine.ts'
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

const NOTE = `---
title: Park Day
attachments:
  - file: kite.jpg
    rel: Jane Doe
    caption: The red kite over the hill.
  - file: beach.heic
  - file: linked.jpg
---

# Park Day

![Kite](kite.jpg)
`

test('a photo edit takes the photo’s place, keeps the earlier version in the Trash, and can be undone', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-photo-edit-routes-'))
  try {
    const notesDir = path.join(root, 'notes')
    const trashDir = path.join(root, 'trash')
    await mkdir(notesDir, { recursive: true })
    const notePath = path.join(notesDir, 'park.md')
    const kitePath = path.join(notesDir, 'kite.jpg')
    const original = await samplePhoto(180, 70, 60)
    await writeFile(notePath, NOTE)
    await writeFile(kitePath, original)
    await writeFile(path.join(notesDir, 'beach.heic'), 'not really a photo')
    await writeFile(path.join(notesDir, 'real.jpg'), await samplePhoto(60, 70, 180))
    await symlink(path.join(notesDir, 'real.jpg'), path.join(notesDir, 'linked.jpg'))

    // The one face in the photo, wherever the picture currently has it.
    let faceBox: UnitRect = { x: 0.25, y: 0.2, w: 0.25, h: 0.3 }
    const fakeEngine: FaceDetectionEngine = {
      modelId: 'buffalo_l',
      detectAndEmbed: async () => [{ box: faceBox, score: 0.98, landmarks: [], embedding: [1, 0, 0, 0] }],
    }
    const app = createTestHttpApp([notesDir], {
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
      },
    })
    const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
      app.request(`http://localhost/docs/_api/media/${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })
    const kite = 'notes/kite.jpg?document=notes/park.md'
    const metaOf = async (file: string) =>
      (await (await app.request(`http://localhost/docs/_api/media/meta/${file}`)).json()) as {
        width?: number
        height?: number
        canEdit: boolean
        editBlocked?: string
        exifDatePrefix?: string
      }
    const checkFaces = async () =>
      (
        (await (await post(`faces/analyze/${kite}`, { recordAutoTags: false })).json()) as {
          regions: Array<{ regionId: string; decision: { kind: string }; pendingAutoTag: boolean }>
        }
      ).regions[0]!

    // What the viewer learns before offering Edit.
    const kiteMeta = await metaOf(kite)
    const heicMeta = await metaOf('notes/beach.heic?document=notes/park.md')

    // Jane is confirmed on the photo before it is edited.
    const faceBefore = await checkFaces()
    await post('faces/confirm', { regionId: faceBefore.regionId, personName: 'Jane Doe' })

    // Requests that must change nothing.
    const refused = {
      nothingToSave: await post(`edit/${kite}`, { turns: 0 }),
      unreadable: await post(`edit/${kite}`, { turns: 1, crop: { x: 0.5, y: 0, w: 0.9, h: 1 } }),
      heic: await post('edit/notes/beach.heic?document=notes/park.md', { turns: 1 }),
      symlink: await post('edit/notes/linked.jpg?document=notes/park.md', { turns: 1 }),
      otherSite: await post(
        `edit/${kite}`,
        { turns: 1 },
        { origin: 'https://example.com', 'sec-fetch-site': 'cross-site' },
      ),
    }
    const refusedStatuses = Object.fromEntries(Object.entries(refused).map(([name, res]) => [name, res.status]))
    const heicMessage = ((await refused.heic.json()) as { message: string }).message
    const untouchedAfterRefusals = (await readFile(kitePath)).equals(original)

    // One clockwise turn.
    const edit = { turns: 1 as const }
    faceBox = rectAfterEdit(faceBox, edit)!
    const editRes = await post(`edit/${kite}`, edit)
    const edited = (await editRes.json()) as { ok: boolean; width: number; height: number; undo: string }
    const editedBytes = await readFile(kitePath)
    const trashAfterEdit = await readdir(trashDir)
    const faceAfterEdit = await checkFaces()
    const lateConfirm = await post('faces/confirm', { regionId: faceBefore.regionId, personName: 'Jane Doe' })

    assert({
      given: 'a JPEG with a confirmed face, a HEIC photo, a symlinked photo, and requests that carry no real change',
      should: 'offer editing only where Sky can save the result, and refuse the rest without touching the photo',
      actual: {
        kite: [kiteMeta.canEdit, kiteMeta.editBlocked, `${kiteMeta.width}x${kiteMeta.height}`],
        heic: [heicMeta.canEdit, heicMeta.editBlocked?.includes('HEIC'), heicMessage.includes('HEIC')],
        refusedStatuses,
        untouchedAfterRefusals,
      },
      expected: {
        kite: [true, undefined, '120x90'],
        heic: [false, true, true],
        refusedStatuses: { nothingToSave: 400, unreadable: 400, heic: 400, symlink: 409, otherSite: 403 },
        untouchedAfterRefusals: true,
      },
    })

    assert({
      given: 'one clockwise turn saved from the viewer',
      should:
        'put the turned picture under the same name, keep the capture time, leave the note alone, move the earlier version to the Trash, and keep the confirmed face without asking again',
      actual: {
        response: [editRes.status, edited.ok, `${edited.width}x${edited.height}`, typeof edited.undo],
        onDisk: await sizeOf(kitePath),
        captureTime: (await metaOf(kite)).exifDatePrefix,
        noteUnchanged: (await readFile(notePath, 'utf8')) === NOTE,
        trash: trashAfterEdit,
        earlierVersionIntact: (await readFile(path.join(trashDir, 'kite.jpg'))).equals(original),
        noStagingFileLeft: (await readdir(notesDir)).filter((name) => name.startsWith('.sky-edit-')),
        face: [faceAfterEdit.decision.kind, faceAfterEdit.pendingAutoTag],
        answerToTheOldFaceCheck: lateConfirm.status,
      },
      expected: {
        response: [200, true, '90x120', 'string'],
        onDisk: '90x120',
        captureTime: '2026-06-14_16-45',
        noteUnchanged: true,
        trash: ['kite.jpg'],
        earlierVersionIntact: true,
        noStagingFileLeft: [],
        face: ['auto', false],
        answerToTheOldFaceCheck: 409,
      },
    })

    // Undo: the earlier version comes back and the edited one takes its turn in the Trash.
    faceBox = { x: 0.25, y: 0.2, w: 0.25, h: 0.3 }
    const undoRes = await post('edit-undo', { undo: edited.undo })
    const undone = (await undoRes.json()) as { ok: boolean; width: number; height: number }
    const trashAfterUndo = await readdir(trashDir)
    const editedInTrash = await readFile(path.join(trashDir, trashAfterUndo[0]!))
    const faceAfterUndo = await checkFaces()
    const undoTwice = await post('edit-undo', { undo: edited.undo })

    assert({
      given: 'Undo on the saved edit, then the same Undo again',
      should:
        'bring the earlier version back byte for byte, keep the edited one in the Trash, restore the confirmed face, and explain the second attempt',
      actual: {
        response: [undoRes.status, undone.ok, `${undone.width}x${undone.height}`],
        backToOriginal: (await readFile(kitePath)).equals(original),
        trash: [trashAfterUndo.length, editedInTrash.equals(editedBytes)],
        face: [faceAfterUndo.decision.kind, faceAfterUndo.pendingAutoTag],
        undoTwice: [undoTwice.status, ((await undoTwice.json()) as { message: string }).message],
      },
      expected: {
        response: [200, true, '120x90'],
        backToOriginal: true,
        trash: [1, true],
        face: ['auto', false],
        undoTwice: [410, 'Sky no longer remembers that edit. The earlier version is still in the Trash.'],
      },
    })

    // A crop, then the photo changes again before Undo is pressed.
    const cropRes = await post(`edit/${kite}`, { turns: 0, crop: { x: 0.25, y: 0, w: 0.5, h: 1 } })
    const cropped = (await cropRes.json()) as { width: number; height: number; undo: string }
    const croppedSize = await sizeOf(kitePath)
    const replacedSince = await samplePhoto(10, 200, 10)
    await writeFile(kitePath, replacedSince)
    const staleUndo = await post('edit-undo', { undo: cropped.undo })

    assert({
      given: 'a crop to the middle half, then Undo after the photo was changed again',
      should: 'save the crop at its own size, and refuse the Undo without touching what is there now',
      actual: {
        cropped: [cropRes.status, `${cropped.width}x${cropped.height}`, croppedSize],
        staleUndo: [staleUndo.status, ((await staleUndo.json()) as { message: string }).message],
        photoLeftAlone: (await readFile(kitePath)).equals(replacedSince),
      },
      expected: {
        cropped: [200, '60x90', '60x90'],
        staleUndo: [409, 'This photo has changed since that edit. The earlier version is still in the Trash.'],
        photoLeftAlone: true,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a photo pulled in from a message cannot be edited', async () => {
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
      trashDir: path.join(root, 'trash'),
      media: { skyLocalDir: path.join(root, '.sky-local'), cacheDir: path.join(root, 'cache') },
    })
    const address = `time/2026/W24/06-14/actions/messages/workspace-updates/screenshot.jpg?document=${encodeURIComponent(msgRel)}`
    const meta = (await (await app.request(`http://localhost/docs/_api/media/meta/${address}`)).json()) as {
      canEdit: boolean
      editBlocked?: string
    }
    const res = await app.request(`http://localhost/docs/_api/media/edit/${address}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ turns: 1 }),
    })

    assert({
      given: 'a screenshot that arrived with a Slack message',
      should: 'not offer editing, and refuse an edit while leaving the file as it arrived',
      actual: {
        meta: [meta.canEdit, meta.editBlocked],
        edit: [res.status, ((await res.json()) as { message: string }).message],
        untouched: (await readFile(path.join(filesDir, 'screenshot.jpg'))).equals(screenshot),
      },
      expected: {
        meta: [false, undefined],
        edit: [409, 'Photos pulled in from messages stay as they arrived, so this one can’t be edited here.'],
        untouched: true,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
