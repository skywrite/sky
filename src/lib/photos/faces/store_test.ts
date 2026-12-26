import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { cosineSimilarity, faceBoxKey, LocalFaceStore, matchFaceEmbedding } from './store.ts'

function unitVec(values: number[]): number[] {
  const norm = Math.sqrt(values.reduce((acc, v) => acc + v * v, 0))
  return values.map((v) => v / norm)
}

test('matchFaceEmbedding enforces >= 2 distinct photos, margin, and rejection suppression', () => {
  const janeVec = unitVec([1, 0, 0, 0])
  const mayaVec = unitVec([0, 1, 0, 0])
  const probeJane = unitVec([0.96, 0.28, 0, 0]) // cosine ~0.96 to Jane, ~0.28 to Maya
  const ambiguous = unitVec([0.74, 0.67, 0, 0]) // close to both Jane and Maya (margin < 0.10)

  const singlePhoto = [
    {
      id: 'ex-1',
      modelId: 'buffalo_l' as const,
      personName: 'Jane Doe',
      embedding: janeVec,
      sourceDoc: 'notes/a.md',
      sourceFile: 'a.jpg',
      fileDigest: 'digest-a',
      box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      createdAt: '2026-06-14T00:00:00Z',
    },
  ]

  const twoPhotos = [
    ...singlePhoto,
    {
      ...singlePhoto[0]!,
      id: 'ex-2',
      sourceFile: 'b.jpg',
      fileDigest: 'digest-b',
    },
    {
      ...singlePhoto[0]!,
      id: 'ex-3',
      personName: 'Maya Lin',
      embedding: mayaVec,
      sourceFile: 'c.jpg',
      fileDigest: 'digest-c',
    },
  ]

  assert({
    given: '1 confirmed photo vs 2 distinct confirmed photos vs a close runner-up vs a rejected box',
    should:
      'ask tentatively on 1 photo, auto-match on 2 with clear margin, hold back ambiguous matches, and honor rejections',
    actual: [
      cosineSimilarity(janeVec, janeVec) > 0.999,
      matchFaceEmbedding(probeJane, singlePhoto, { modelId: 'buffalo_l' }).kind,
      matchFaceEmbedding(probeJane, twoPhotos, { modelId: 'buffalo_l' }).kind,
      matchFaceEmbedding(ambiguous, twoPhotos, { modelId: 'buffalo_l' }).kind,
      matchFaceEmbedding(probeJane, twoPhotos, {
        modelId: 'buffalo_l',
        fileDigest: 'digest-new',
        boxKey: '2:2:4:4',
        rejections: [
          {
            fileDigest: 'digest-new',
            boxKey: '2:2:4:4',
            personKey: 'jane doe',
            createdAt: '2026-06-14T00:00:00Z',
          },
        ],
      }).kind,
    ],
    expected: [true, 'tentative', 'auto', 'tentative', 'unnamed'],
  })
})

test('LocalFaceStore persists confirmations, detects already-confirmed boxes, forgets a person, and clears all', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sky-face-store-test-'))
  try {
    const store = new LocalFaceStore(path.join(dir, 'notebook'), path.join(dir, 'local'))
    const box = { x: 0.2, y: 0.2, w: 0.25, h: 0.25 }
    const v1 = unitVec([1, 0, 0, 0])
    const v2 = unitVec([0.98, 0.2, 0, 0])

    const r1 = store.cacheRegion({
      modelId: 'buffalo_l',
      docPath: 'notes/park.md',
      file: 'photo-1.jpg',
      fileDigest: 'digest-1',
      box,
      embedding: v1,
    })
    await store.confirmRegion({ region: r1, personName: 'Jane Doe', personPath: 'people/Jane-Doe.md' })

    const r2 = store.cacheRegion({
      modelId: 'buffalo_l',
      docPath: 'notes/park.md',
      file: 'photo-2.jpg',
      fileDigest: 'digest-2',
      box,
      embedding: v2,
    })
    await store.confirmRegion({ region: r2, personName: 'Jane Doe', personPath: 'people/Jane-Doe.md' })

    const confirmed = await store.confirmedExampleFor('digest-1', faceBoxKey(box), 'buffalo_l')
    const beforeForget = await store.summary()
    const matchThird = await store.match(v1, {
      modelId: 'buffalo_l',
      fileDigest: 'digest-3',
      boxKey: faceBoxKey(box),
    })

    const removed = await store.forgetPerson('Jane Doe', 'people/Jane-Doe.md')
    const afterForget = await store.summary()

    const r3 = store.cacheRegion({
      modelId: 'buffalo_l',
      docPath: 'notes/park.md',
      file: 'photo-3.jpg',
      fileDigest: 'digest-3',
      box,
      embedding: unitVec([0, 1, 0, 0]),
    })
    await store.ignoreRegion(r3)
    const ignoredAfterMark = (await store.ignoredBoxKeysFor('digest-3')).has(r3.boxKey)
    await store.unignoreRegion(r3)
    const ignoredAfterRestore = (await store.ignoredBoxKeysFor('digest-3')).has(r3.boxKey)
    await store.ignoreRegion(r3)
    await store.confirmRegion({ region: r3, personName: 'Maya Lin' })
    const ignoredAfterConfirm = (await store.ignoredBoxKeysFor('digest-3')).has(r3.boxKey)
    await store.clearAll()
    const afterClear = await store.summary()

    assert({
      given: 'two confirmed photos of Jane Doe followed by forgetPerson, ignoreRegion/unignoreRegion, and clearAll',
      should: 'recognize confirmed boxes, auto-match photo 3, persist/restore ignored strangers, and clear all cleanly',
      actual: {
        confirmedPerson: confirmed?.example.personName,
        confirmedPhotos: confirmed?.confirmedPhotos,
        beforeForget,
        matchThirdKind: matchThird.kind,
        removed,
        afterForget,
        ignoredFlow: [ignoredAfterMark, ignoredAfterRestore, ignoredAfterConfirm],
        afterClear,
      },
      expected: {
        confirmedPerson: 'Jane Doe',
        confirmedPhotos: 2,
        beforeForget: { totalExamples: 2, peopleCount: 1, byPerson: { 'Jane Doe': 2 } },
        matchThirdKind: 'auto',
        removed: 2,
        afterForget: { totalExamples: 0, peopleCount: 0, byPerson: {} },
        ignoredFlow: [true, false, false],
        afterClear: { totalExamples: 0, peopleCount: 0, byPerson: {} },
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('LocalFaceStore serializes concurrent writes, isolates model packs & namesakes, and refuses to wipe corrupt index.json', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sky-face-store-safety-test-'))
  try {
    const notebookDir = path.join(dir, 'notebook')
    const localDir = path.join(dir, 'local')
    const store = new LocalFaceStore(notebookDir, localDir)
    const boxA = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }
    const boxB = { x: 0.6, y: 0.1, w: 0.2, h: 0.2 }

    // Concurrent confirmations on two faces must both persist (no lost-update race).
    const rA = store.cacheRegion({
      modelId: 'buffalo_l',
      docPath: 'notes/park.md',
      file: 'group.jpg',
      fileDigest: 'digest-group',
      box: boxA,
      embedding: unitVec([1, 0, 0, 0]),
    })
    const rB = store.cacheRegion({
      modelId: 'buffalo_l',
      docPath: 'notes/park.md',
      file: 'group.jpg',
      fileDigest: 'digest-group',
      box: boxB,
      embedding: unitVec([0, 1, 0, 0]),
    })
    // Same digest+box under auraface_v1 must not wipe buffalo_l example.
    const rAura = store.cacheRegion({
      modelId: 'auraface_v1',
      docPath: 'notes/park.md',
      file: 'group.jpg',
      fileDigest: 'digest-group',
      box: boxA,
      embedding: unitVec([0, 0, 1, 0]),
    })
    await Promise.all([
      store.confirmRegion({ region: rA, personName: 'Alex Smith', personPath: 'people/2024/al/Alex-Smith-1.md' }),
      store.confirmRegion({ region: rB, personName: 'Alex Smith', personPath: 'people/2024/al/Alex-Smith-2.md' }),
      store.confirmRegion({ region: rAura, personName: 'Alex Smith', personPath: 'people/2024/al/Alex-Smith-1.md' }),
    ])

    const afterConcurrent = await store.summary()
    // Forgetting Alex Smith #1 by personPath must keep Alex Smith #2 intact.
    const removedCount = await store.forgetPerson('Alex Smith', 'people/2024/al/Alex-Smith-1.md')
    const remainingAlex2 = await store.examplesForPerson('Alex Smith', 'people/2024/al/Alex-Smith-2.md')

    // Corrupt index.json must throw instead of silently returning empty and wiping stored vectors.
    const indexPath = (store as unknown as { filePath: string }).filePath
    await writeFile(indexPath, '{corrupt json', 'utf8')
    let corruptThrew = false
    try {
      await store.summary()
    } catch {
      corruptThrew = true
    }

    assert({
      given: 'concurrent confirmations across model packs, two namesakes with distinct personPaths, and corrupt JSON',
      should: 'preserve all concurrent writes, isolate packs and namesakes, and throw on corrupt index.json',
      actual: {
        totalAfterConcurrent: afterConcurrent.totalExamples,
        removedCount,
        remainingAlex2,
        corruptThrew,
      },
      expected: {
        totalAfterConcurrent: 3,
        removedCount: 2,
        remainingAlex2: 1,
        corruptThrew: true,
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('LocalFaceStore moves confirmed faces with a photo edited in place and puts them back on undo', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sky-face-store-edit-test-'))
  try {
    const store = new LocalFaceStore(path.join(dir, 'notebook'), dir)
    const jane = { x: 0.6, y: 0.2, w: 0.2, h: 0.2 }
    const maya = { x: 0.1, y: 0.2, w: 0.2, h: 0.2 }
    // The same picture attached a second time under another name: same digest, its own face.
    const sam = { x: 0.7, y: 0.6, w: 0.2, h: 0.2 }
    const region = (box: typeof jane, embedding: number[], file = 'group.jpg', fileDigest = 'before') =>
      store.cacheRegion({ modelId: 'buffalo_l', docPath: 'notes/park.md', file, fileDigest, box, embedding })

    const janeRegion = region(jane, unitVec([1, 0, 0, 0]))
    await store.confirmRegion({ region: janeRegion, personName: 'Jane Doe' })
    await store.confirmRegion({ region: region(maya, unitVec([0, 1, 0, 0])), personName: 'Maya Lin' })
    await store.confirmRegion({ region: region(sam, unitVec([0, 0, 1, 0]), 'copy.jpg'), personName: 'Sam Lee' })
    await store.recordAutoTag({
      modelId: 'buffalo_l',
      docPath: 'notes/park.md',
      file: 'group.jpg',
      fileDigest: 'before',
      personName: 'Jane Doe',
      boxKey: faceBoxKey(jane),
    })

    // A crop to the right half: Jane stays in the picture, Maya is cut out.
    const rightHalf = (box: typeof jane) => (box.x >= 0.5 ? { ...box, x: (box.x - 0.5) * 2, w: box.w * 2 } : null)
    const swap = await store.replaceAttachmentImage({
      docPath: 'notes/park.md',
      file: 'group.jpg',
      previousDigest: 'before',
      digest: 'after',
      mapBox: rightHalf,
    })
    const janeAfter = rightHalf(jane)!
    const afterEdit = {
      janeFollowsThePhoto: (await store.confirmedExampleFor('after', faceBoxKey(janeAfter), 'buffalo_l'))?.example
        .personName,
      janeGoneFromTheOldPicture: await store.confirmedExampleFor('before', faceBoxKey(jane), 'buffalo_l'),
      mayaKeptWithTheOldPicture: (await store.confirmedExampleFor('before', faceBoxKey(maya), 'buffalo_l'))?.example
        .personName,
      theCopyUntouched: (await store.confirmedExampleFor('before', faceBoxKey(sam), 'buffalo_l'))?.example.sourceFile,
      pendingAutoTags: (await store.pendingAutoTagsFor('notes/park.md', 'group.jpg')).length,
      earlierFaceCheckForgotten: store.getCachedRegion(janeRegion.regionId),
      examples: (await store.summary()).totalExamples,
    }

    await store.restoreAttachmentImage(swap)
    const afterUndo = {
      janeBack: (await store.confirmedExampleFor('before', faceBoxKey(jane), 'buffalo_l'))?.example.personName,
      nothingLeftOnTheEditedPicture: await store.confirmedExampleFor('after', faceBoxKey(janeAfter), 'buffalo_l'),
      pendingAutoTags: (await store.pendingAutoTagsFor('notes/park.md', 'group.jpg')).length,
      examples: (await store.summary()).totalExamples,
    }

    assert({
      given: 'a photo with two confirmed faces and a pending auto-tag, cropped so one face is cut out, then undone',
      should:
        'move the kept face to the edited picture, leave the cut-out face and the copy alone, drop then restore the auto-tag, and never lose an example',
      actual: { afterEdit, afterUndo },
      expected: {
        afterEdit: {
          janeFollowsThePhoto: 'Jane Doe',
          janeGoneFromTheOldPicture: null,
          mayaKeptWithTheOldPicture: 'Maya Lin',
          theCopyUntouched: 'copy.jpg',
          pendingAutoTags: 0,
          earlierFaceCheckForgotten: null,
          examples: 3,
        },
        afterUndo: {
          janeBack: 'Jane Doe',
          nothingLeftOnTheEditedPicture: null,
          pendingAutoTags: 1,
          examples: 3,
        },
      },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
