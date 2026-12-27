import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import {
  addPhotoVersion,
  editLabel,
  listPhotoVersions,
  movePhotoHistory,
  photoHistoryDir,
  PhotoVersionMissing,
  recordCurrentVersion,
  restorePhotoVersion,
} from './history.ts'

/** What the viewer would show: each version's label, newest first, with a star on the current one. */
const shown = async (historyDir: string, photo: string): Promise<string> =>
  (await listPhotoVersions(historyDir, photo)).map((v) => `${v.label}${v.current ? '*' : ''}`).join(', ')

test('photoHistoryDir files a photo’s history under the path the photo already has', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-photo-history-test-'))
  try {
    const homes = { userDataDir: path.join(root, 'data'), notebookDir: path.join(root, 'notebook') }
    const day = path.join(homes.userDataDir, 'attachments/2026/06/14')
    await mkdir(path.join(day, 'moments/Kite-Afternoon'), { recursive: true })
    await mkdir(path.join(homes.notebookDir, 'notes'), { recursive: true })
    await mkdir(path.join(homes.userDataDir, 'state'), { recursive: true })
    const history = path.join(homes.userDataDir, 'state/photo-history')
    const under = (dir: string | null) => (dir ? path.relative(history, dir) : null)

    assert({
      given:
        'a photo in a day’s files, one in a Moment’s folder, that folder itself, one beside a note, and two stray paths',
      should:
        'mirror the path inside the data folder, set notebook photos apart, and refuse Sky’s own state and outside paths',
      actual: {
        dayPhoto: under(await photoHistoryDir(path.join(day, 'Kite.jpg'), homes)),
        momentPhoto: under(await photoHistoryDir(path.join(day, 'moments/Kite-Afternoon/Launch.jpg'), homes)),
        momentFolder: under(await photoHistoryDir(path.join(day, 'moments/Kite-Afternoon'), homes)),
        notebookPhoto: under(await photoHistoryDir(path.join(homes.notebookDir, 'notes/Sketch.png'), homes)),
        insideState: await photoHistoryDir(path.join(homes.userDataDir, 'state/anything.jpg'), homes),
        outside: await photoHistoryDir(path.join(root, 'elsewhere.jpg'), homes),
      },
      expected: {
        dayPhoto: 'attachments/2026/06/14/Kite.jpg',
        momentPhoto: 'attachments/2026/06/14/moments/Kite-Afternoon/Launch.jpg',
        momentFolder: 'attachments/2026/06/14/moments/Kite-Afternoon',
        notebookPhoto: 'in-notebook/notes/Sketch.png',
        insideState: null,
        outside: null,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a photo’s history keeps every version in order and puts any of them back without losing one', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-photo-history-test-'))
  try {
    const photo = path.join(root, 'Kite.jpg')
    const historyDir = path.join(root, 'history/Kite.jpg')
    const original = Buffer.from('the original picture')
    const cropped = Buffer.from('cropped')
    const rotated = Buffer.from('rotated')
    await writeFile(photo, original)

    const untouched = await shown(historyDir, photo)

    // Two edits saved one after the other, well inside the same second.
    const first = await recordCurrentVersion(historyDir, photo)
    const second = await addPhotoVersion(historyDir, photo, cropped, 'Cropped')
    await writeFile(photo, cropped)
    const third = await addPhotoVersion(historyDir, photo, rotated, 'Rotated')
    await writeFile(photo, rotated)
    const afterEdits = await shown(historyDir, photo)
    const recordedAgain = await recordCurrentVersion(historyDir, photo)

    // Back to the original, then back to where we were.
    const back = await restorePhotoVersion(historyDir, photo, first)
    const afterRestore = {
      shown: await shown(historyDir, photo),
      photoIsOriginal: (await readFile(photo)).equals(original),
    }
    const forward = await restorePhotoVersion(historyDir, photo, back.previous)
    const same = await restorePhotoVersion(historyDir, photo, third)

    assert({
      given: 'a photo edited twice within one second, restored to its original, then restored to the newest version',
      should:
        'list versions newest first with the current one marked, never add a file for a restore, and say what it replaced',
      actual: {
        untouched,
        namesSortInTheOrderMade: [first, second, third].toSorted().join() === [first, second, third].join(),
        afterEdits,
        recordingTheCurrentPictureTwiceAddsNothing: recordedAgain === third,
        back: [back.previous === third, back.changed],
        afterRestore,
        forward: [forward.previous === first, forward.changed, (await readFile(photo)).equals(rotated)],
        restoringTheCurrentVersion: same.changed,
        files: (await readdir(historyDir)).length,
        leftBesideThePhoto: (await readdir(root)).toSorted(),
      },
      expected: {
        untouched: '',
        namesSortInTheOrderMade: true,
        afterEdits: 'Rotated*, Cropped, Original',
        recordingTheCurrentPictureTwiceAddsNothing: true,
        back: [true, true],
        afterRestore: { shown: 'Rotated, Cropped, Original*', photoIsOriginal: true },
        forward: [true, true, true],
        restoringTheCurrentVersion: false,
        files: 3,
        leftBesideThePhoto: ['Kite.jpg', 'history'],
      },
    })

    // Another program changes the photo; Sky then puts an earlier version back.
    const elsewhere = Buffer.from('changed in another program')
    await writeFile(photo, elsewhere)
    const beforeRescue = await shown(historyDir, photo)
    const rescue = await restorePhotoVersion(historyDir, photo, second)
    const refusal = async (id: string): Promise<string> => {
      try {
        await restorePhotoVersion(historyDir, photo, id)
        return 'restored'
      } catch (err) {
        return err instanceof PhotoVersionMissing ? 'refused' : `unexpected: ${String(err)}`
      }
    }

    assert({
      given:
        'a photo changed outside Sky, then an earlier version put back, and requests for versions that do not exist',
      should: 'record the outside picture before replacing it, so it can be put back too, and refuse the rest',
      actual: {
        beforeRescue,
        afterRescue: await shown(historyDir, photo),
        outsidePictureKept: (await readFile(path.join(historyDir, rescue.previous))).equals(elsewhere),
        photoIsCropped: (await readFile(photo)).equals(cropped),
        unknownVersion: await refusal('2026-01-01_000000_Cropped.jpg'),
        notAVersionName: await refusal('../Kite.jpg'),
        photoUntouchedByRefusals: (await readFile(photo)).equals(cropped),
      },
      expected: {
        beforeRescue: 'Rotated, Cropped, Original',
        afterRescue: 'Edited elsewhere, Rotated, Cropped*, Original',
        outsidePictureKept: true,
        photoIsCropped: true,
        unknownVersion: 'refused',
        notAVersionName: 'refused',
        photoUntouchedByRefusals: true,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a photo’s history follows it to a new name and names each edit', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-photo-history-test-'))
  try {
    const photo = path.join(root, 'Kite.jpg')
    const oldDir = path.join(root, 'history/Kite.jpg')
    const newDir = path.join(root, 'history/2026-06-14_Jane-with-kite.jpg')
    await writeFile(photo, 'first')
    // File times a month apart (seconds since 1970), so the two originals below get different names.
    await utimes(photo, 1_767_225_600, 1_767_225_600)
    await recordCurrentVersion(oldDir, photo)
    await addPhotoVersion(oldDir, photo, Buffer.from('second'), 'Cropped')
    await writeFile(photo, 'second')

    await movePhotoHistory(oldDir, newDir)
    const afterMove = {
      shown: await shown(newDir, photo),
      oldNameLeft: (await readdir(path.join(root, 'history'))).length,
    }

    // A later photo takes the old name and gets history of its own, then is renamed onto the first.
    await writeFile(photo, 'another photo')
    await utimes(photo, 1_769_817_600, 1_769_817_600)
    await recordCurrentVersion(oldDir, photo)
    await movePhotoHistory(oldDir, newDir)
    await movePhotoHistory(path.join(root, 'history/never-edited.jpg'), newDir)

    assert({
      given:
        'a renamed photo, a second history arriving under a name that already has one, and a photo with no history',
      should:
        'carry every version to the new name, join histories without dropping a file, and do nothing when there is none',
      actual: {
        afterMove,
        joined: (await readdir(newDir)).length,
        labels: [
          editLabel({ turns: 1 }),
          editLabel({ turns: 0, crop: { x: 0.1, y: 0, w: 0.9, h: 1 } }),
          editLabel({ turns: 3, crop: { x: 0.1, y: 0, w: 0.9, h: 1 } }),
        ],
      },
      expected: {
        afterMove: { shown: 'Cropped*, Original', oldNameLeft: 1 },
        joined: 3,
        labels: ['Rotated', 'Cropped', 'Cropped-and-rotated'],
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
