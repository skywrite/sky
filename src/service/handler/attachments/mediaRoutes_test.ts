import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import sharp from 'sharp'
import runFfmpeg from '#lib/media/ffmpeg/runFfmpeg.ts'
import type { FaceDetectionEngine } from '#lib/photos/faces/onnxEngine.ts'
import type { PhotosConfig } from '#shared/config/types.ts'
import { assert, test } from '#test'
import { createTestHttpApp } from '../httpTestHelpers.ts'
import { fromTailnet } from '../localRequest.ts'

async function sampleJpeg(r: number, g: number, b: number, dateTimeOriginal?: string): Promise<Buffer> {
  const base = sharp({
    create: { width: 120, height: 90, channels: 3, background: { r, g, b } },
  }).jpeg({ quality: 85 })
  if (dateTimeOriginal) {
    return await base.withExif({ IFD2: { DateTimeOriginal: dateTimeOriginal } }).toBuffer()
  }
  return await base.toBuffer()
}

test('mediaRoutes serves thumbnails, metadata, local-only reveal, descriptions, and face lifecycle', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-media-routes-test-'))
  try {
    const notesDir = path.join(root, 'notes')
    const localDir = path.join(root, '.sky-local')
    await mkdir(notesDir, { recursive: true })
    await writeFile(
      path.join(notesDir, 'park.md'),
      `---
title: Park Day
attachments:
  - file: photo-1.jpg
  - file: photo-2.jpg
  - file: photo-3.jpg
---

# Park Day
`,
    )
    await writeFile(path.join(notesDir, 'photo-1.jpg'), await sampleJpeg(180, 70, 60))
    await writeFile(path.join(notesDir, 'photo-2.jpg'), await sampleJpeg(175, 75, 65))
    await writeFile(path.join(notesDir, 'photo-3.jpg'), await sampleJpeg(170, 80, 70))

    const revealedPaths: string[] = []
    let photosCfg: PhotosConfig = {
      faceRecognition: true,
      faceModel: 'buffalo_l',
      autoDescribe: false,
      firstNamesInFilenames: false,
    }
    const fakeEmbedding = [1, 0, 0, 0]
    const fakeEngine: FaceDetectionEngine = {
      modelId: 'buffalo_l',
      detectAndEmbed: async () => [
        {
          box: { x: 0.25, y: 0.2, w: 0.25, h: 0.3 },
          score: 0.98,
          landmarks: [
            { x: 35, y: 30 },
            { x: 55, y: 30 },
            { x: 45, y: 42 },
            { x: 37, y: 52 },
            { x: 53, y: 52 },
          ],
          embedding: fakeEmbedding,
        },
      ],
    }

    const app = createTestHttpApp([notesDir], {
      media: {
        skyLocalDir: localDir,
        cacheDir: path.join(root, 'cache'),
        platform: 'darwin',
        readPhotosConfig: () => photosCfg,
        reveal: async (filePath) => {
          revealedPaths.push(filePath)
          return { ok: true, label: 'Show in Finder' }
        },
        describeCaller: async () =>
          JSON.stringify({ sceneSummary: 'Red kite over park hill', caption: 'A red kite in clear evening light.' }),
        faceEngine: () => fakeEngine,
      },
    })

    // 1. Thumbnail & metadata
    const thumbRes = await app.request('http://localhost/docs/_api/media/thumb/notes/photo-1.jpg?w=320')
    const metaLocalRes = await app.request(
      'http://localhost/docs/_api/media/meta/notes/photo-1.jpg?document=notes/park.md',
    )
    const metaLocal = (await metaLocalRes.json()) as {
      kind: string
      origin: string
      canRename: boolean
      allowAutoFaceRecognition: boolean
      width: number
      height: number
      revealLabel: string
      canReveal: boolean
      firstNamesInFilenames: boolean
      autoDescribe: boolean
      datePrefix: string
      pendingAutoTags: unknown[]
    }
    const tailnet = { host: 'demo-host.tailnet.ts.net', login: 'owner@example.com' }
    const tailnetMetaReq = fromTailnet(
      new Request('http://demo-host.tailnet.ts.net/docs/_api/media/meta/notes/photo-1.jpg?document=notes/park.md', {
        headers: { 'tailscale-user-login': tailnet.login },
      }),
      tailnet,
    )
    const metaRemoteRes = await app.request(tailnetMetaReq)
    const metaRemote = (await metaRemoteRes.json()) as { canReveal: boolean }

    // 2. Reveal: allowed on loopback, blocked on Tailnet remote requests and traversal
    const revealLocal = await app.request('http://localhost/docs/_api/media/reveal/notes/photo-1.jpg', {
      method: 'POST',
    })
    const revealRemote = await app.request(
      fromTailnet(
        new Request('http://demo-host.tailnet.ts.net/docs/_api/media/reveal/notes/photo-1.jpg', {
          method: 'POST',
          headers: { 'tailscale-user-login': tailnet.login },
        }),
        tailnet,
      ),
    )
    const revealEscape = await app.request('http://localhost/docs/_api/media/reveal/..%2F..%2Fetc%2Fpasswd', {
      method: 'POST',
    })

    // 3. Describe caption suggestion
    const descRes = await app.request('http://localhost/docs/_api/media/describe/notes/photo-1.jpg', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ datePrefix: '2026-06-14' }),
    })
    const desc = (await descRes.json()) as { sceneSummary: string; caption: string; suggestedFilename: string }

    // 4. Local face lifecycle: photo 1 (unnamed) -> confirm -> photo 2 (tentative) -> confirm -> photo 3 (auto!)
    const analyze = async (file: string, recordAutoTags = true) => {
      const r = await app.request(
        `http://localhost/docs/_api/media/faces/analyze/notes/${file}?document=notes/park.md`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ recordAutoTags }),
        },
      )
      return (await r.json()) as {
        regions: Array<{
          regionId: string
          pendingAutoTag: boolean
          ignored?: boolean
          decision: { kind: string; personName?: string }
        }>
        autoMatchedNames: string[]
      }
    }

    const a1 = await analyze('photo-1.jpg')
    await app.request('http://localhost/docs/_api/media/faces/confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ regionId: a1.regions[0]!.regionId, personName: 'Jane Doe' }),
    })
    const a1Again = await analyze('photo-1.jpg')

    const a2 = await analyze('photo-2.jpg')
    await app.request('http://localhost/docs/_api/media/faces/confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ regionId: a2.regions[0]!.regionId, personName: 'Jane Doe' }),
    })

    const a3 = await analyze('photo-3.jpg')

    // Forget Jane -> photo 3 becomes unnamed again
    await app.request('http://localhost/docs/_api/media/faces/forget', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ personName: 'Jane Doe' }),
    })
    const a3AfterForget = await analyze('photo-3.jpg')

    // Ignore face on photo 3 -> stays ignored on re-analyze without auto-matching; restore clears it.
    await app.request('http://localhost/docs/_api/media/faces/ignore', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ regionId: a3AfterForget.regions[0]!.regionId, ignored: true }),
    })
    const a3Ignored = await analyze('photo-3.jpg')
    await app.request('http://localhost/docs/_api/media/faces/ignore', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ regionId: a3Ignored.regions[0]!.regionId, ignored: false }),
    })
    const a3Restored = await analyze('photo-3.jpg')

    // Disable face recognition -> returns enabled: false without invoking engine
    photosCfg = { ...photosCfg, faceRecognition: false }
    const disabledRes = await app.request(
      'http://localhost/docs/_api/media/faces/analyze/notes/photo-3.jpg?document=notes/park.md',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
    )
    const disabledBody = (await disabledRes.json()) as { enabled: boolean; regions: unknown[] }

    assert({
      given: 'thumbnails, metadata, local-only reveal, caption suggestion, and 3-photo face learning',
      should:
        'serve JPEG thumbnails, enforce loopback reveal, describe photos, and progress unnamed -> tentative -> auto',
      actual: {
        thumbOk: [thumbRes.status, thumbRes.headers.get('content-type')],
        metaLocal,
        metaRemoteCanReveal: metaRemote.canReveal,
        revealStatuses: [revealLocal.status, revealRemote.status, revealEscape.status],
        revealedCount: revealedPaths.length,
        desc,
        faceFlow: {
          p1First: a1.regions[0]?.decision.kind,
          p1AfterConfirm: [a1Again.regions[0]?.decision.kind, a1Again.regions[0]?.pendingAutoTag],
          p2First: [a2.regions[0]?.decision.kind, a2.regions[0]?.decision.personName],
          p3Auto: [a3.regions[0]?.decision.kind, a3.regions[0]?.pendingAutoTag, a3.autoMatchedNames],
          p3AfterForget: a3AfterForget.regions[0]?.decision.kind,
          p3Ignored: [Boolean(a3Ignored.regions[0]?.ignored), Boolean(a3Restored.regions[0]?.ignored)],
          disabledBody,
        },
      },
      expected: {
        thumbOk: [200, 'image/jpeg'],
        metaLocal: {
          kind: 'photo',
          origin: 'attached',
          canRename: true,
          canEdit: true,
          allowAutoFaceRecognition: true,
          width: 120,
          height: 90,
          revealLabel: 'Show in Finder',
          canReveal: true,
          firstNamesInFilenames: false,
          autoDescribe: false,
          datePrefix: metaLocal.datePrefix,
          pendingAutoTags: [],
        },
        metaRemoteCanReveal: false,
        revealStatuses: [200, 403, 403],
        revealedCount: 1,
        desc: {
          sceneSummary: 'Red kite over park hill',
          caption: 'A red kite in clear evening light.',
          suggestedFilename: '2026-06-14_Red-kite-over-park-hill.jpg',
          unchanged: false,
        },
        faceFlow: {
          p1First: 'unnamed',
          p1AfterConfirm: ['auto', false],
          p2First: ['tentative', 'Jane Doe'],
          p3Auto: ['auto', true, ['Jane Doe']],
          p3AfterForget: 'unnamed',
          p3Ignored: [true, false],
          disabledBody: { enabled: false, origin: 'attached', modelId: 'buffalo_l', regions: [] },
        },
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('mediaRoutes renames attachments on disk, updates frontmatter + inline links + sibling day notes, and handles collisions', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-media-rename-test-'))
  try {
    const dayDirPath = path.join(root, 'time/2026/W24/06-14')
    const userDataDir = path.join(root, '.user-data')
    const dayFilesDir = path.join(userDataDir, 'attachments/2026/06/14')
    await mkdir(dayDirPath, { recursive: true })
    await mkdir(dayFilesDir, { recursive: true })

    const journalRel = 'time/2026/W24/06-14/journal_Park.md'
    const siblingRel = 'time/2026/W24/06-14/note_Summary.md'
    await writeFile(
      path.join(root, journalRel),
      `---
when: 2026-06-14
attachments:
  - file: IMG_4821.jpg
    rel: Jane Doe
    caption: Sunset at the hill.
---

# Park Day

![Kite](IMG_4821.jpg)
`,
    )
    await writeFile(
      path.join(root, siblingRel),
      `---
when: 2026-06-14
attachments:
  - file: IMG_4821.jpg
---

# Summary
`,
    )
    await writeFile(path.join(dayFilesDir, 'IMG_4821.jpg'), await sampleJpeg(180, 90, 70))
    await writeFile(path.join(dayFilesDir, 'taken.jpg'), await sampleJpeg(40, 40, 40))

    const app = createTestHttpApp([path.join(root, 'time')], {
      userDataDir,
      media: {
        skyLocalDir: path.join(root, '.sky-local'),
        cacheDir: path.join(root, 'cache'),
        readPhotosConfig: () => ({
          faceRecognition: false,
          faceModel: 'buffalo_l',
          autoDescribe: true,
          firstNamesInFilenames: true,
        }),
        describeCaller: async (_jpeg, _signal, peopleFirstNames) => {
          if (peopleFirstNames?.length === 2) {
            return JSON.stringify({
              sceneSummary: `${peopleFirstNames[0]} and ${peopleFirstNames[1]} flying a red kite`,
              caption: `${peopleFirstNames[0]} and ${peopleFirstNames[1]} flying a red kite in the park.`,
            })
          }
          if (peopleFirstNames?.length === 1) {
            return JSON.stringify({
              sceneSummary: `${peopleFirstNames[0]} flying a red kite`,
              caption: `${peopleFirstNames[0]} flying a red kite over the park hill.`,
            })
          }
          return JSON.stringify({ sceneSummary: 'Red kite over park hill', caption: 'Flying the red kite.' })
        },
      },
    })

    // 1. Person-aware rename on device-default photo (uses autoDescribe scene + day date + Jane).
    const r1 = await app.request(
      `http://localhost/docs/_api/media/rename/time/2026/W24/06-14/IMG_4821.jpg?document=${encodeURIComponent(journalRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ people: ['Jane Doe'], autoSuffix: true }),
      },
    )
    const b1 = (await r1.json()) as { oldFile: string; newFile: string; updatedDocs: string[] }

    // 2. Adding a second person replaces `Jane_` with `Jane-and-Maya_`.
    const r2 = await app.request(
      `http://localhost/docs/_api/media/rename/time/2026/W24/06-14/${encodeURIComponent(b1.newFile)}?document=${encodeURIComponent(journalRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ people: ['Jane Doe', 'Maya Lin'], previousPeople: ['Jane Doe'], autoSuffix: true }),
      },
    )
    const b2 = (await r2.json()) as { newFile: string }

    // 3. Manual rename refuses collision (409) and extension change (400).
    const conflict = await app.request(
      `http://localhost/docs/_api/media/rename/time/2026/W24/06-14/${encodeURIComponent(b2.newFile)}?document=${encodeURIComponent(journalRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ newName: 'taken.jpg', autoSuffix: false }),
      },
    )
    const badExt = await app.request(
      `http://localhost/docs/_api/media/rename/time/2026/W24/06-14/${encodeURIComponent(b2.newFile)}?document=${encodeURIComponent(journalRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ newName: 'bad.pdf', autoSuffix: false }),
      },
    )

    const journalAfter = await readFile(path.join(root, journalRel), 'utf8')
    const siblingAfter = await readFile(path.join(root, siblingRel), 'utf8')

    assert({
      given:
        'a camera-default day photo renamed after identifying Jane, then Maya, plus collision & bad-ext manual checks',
      should:
        'rename on disk, update owning + sibling notes and inline links, and guard collisions and extension changes',
      actual: {
        firstRename: [r1.status, b1.oldFile, b1.newFile, b1.updatedDocs.toSorted()],
        secondRename: [r2.status, b2.newFile],
        guards: [conflict.status, badExt.status],
        diskOldExists: existsSync(path.join(dayFilesDir, 'IMG_4821.jpg')),
        diskFinalExists: existsSync(path.join(dayFilesDir, b2.newFile)),
        journalInlineUpdated: journalAfter.includes(`![Kite](${b2.newFile})`),
        journalCaptionKept: journalAfter.includes('caption: Sunset at the hill.'),
        siblingUpdated: siblingAfter.includes(`file: ${b2.newFile}`),
      },
      expected: {
        firstRename: [200, 'IMG_4821.jpg', '2026-06-14_Jane-flying-a-red-kite.jpg', [journalRel, siblingRel]],
        secondRename: [200, '2026-06-14_Jane-and-Maya-flying-a-red-kite.jpg'],
        guards: [409, 400],
        diskOldExists: false,
        diskFinalExists: true,
        journalInlineUpdated: true,
        journalCaptionKept: true,
        siblingUpdated: true,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('mediaRoutes distinguishes pulled-in message images and inline-only note images from dragged document attachments', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-media-origin-test-'))
  try {
    const msgDir = path.join(root, 'time/2026/W24/06-14/actions/messages')
    const notesDir = path.join(root, 'notes')
    const userDataDir = path.join(root, '.user-data')
    const dayFilesDir = path.join(userDataDir, 'attachments/2026/06/14/workspace-updates')
    await mkdir(msgDir, { recursive: true })
    await mkdir(notesDir, { recursive: true })
    await mkdir(dayFilesDir, { recursive: true })

    const msgRel = 'time/2026/W24/06-14/actions/messages/12-01_slack_Alex-to-eng_Workspace-Updates.md'
    const noteRel = 'notes/diagram-note.md'
    await writeFile(
      path.join(root, msgRel),
      `---
from: Alex Rivera
to: "#eng"
medium: Slack
attachments:
  - file: workspace-updates/screenshot.jpg
---

# Workspace Updates
`,
    )
    await writeFile(path.join(root, noteRel), '---\ntitle: Architecture\n---\n\n![Inline](inline-sketch.jpg)\n')
    await writeFile(path.join(dayFilesDir, 'screenshot.jpg'), await sampleJpeg(120, 120, 180))
    await writeFile(path.join(notesDir, 'inline-sketch.jpg'), await sampleJpeg(100, 150, 100))

    let faceCalls = 0
    const app = createTestHttpApp([path.join(root, 'time'), notesDir], {
      userDataDir,
      media: {
        skyLocalDir: path.join(root, '.sky-local'),
        cacheDir: path.join(root, 'cache'),
        readPhotosConfig: () => ({
          faceRecognition: true,
          faceModel: 'buffalo_l',
          autoDescribe: true,
          firstNamesInFilenames: true,
        }),
        faceEngine: () => ({
          modelId: 'buffalo_l',
          detectAndEmbed: async () => {
            faceCalls++
            return []
          },
        }),
      },
    })

    // 1. Pulled-in message image: origin='message', cannot rename (409), skips face recognition completely.
    const msgMetaRes = await app.request(
      `http://localhost/docs/_api/media/meta/time/2026/W24/06-14/actions/messages/workspace-updates/screenshot.jpg?document=${encodeURIComponent(msgRel)}`,
    )
    const msgMeta = (await msgMetaRes.json()) as {
      origin: string
      canRename: boolean
      allowAutoFaceRecognition: boolean
      firstNamesInFilenames: boolean
    }
    const msgRenameRes = await app.request(
      `http://localhost/docs/_api/media/rename/time/2026/W24/06-14/actions/messages/workspace-updates/screenshot.jpg?document=${encodeURIComponent(msgRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ newName: 'renamed.jpg' }),
      },
    )
    const msgFaceRes = await app.request(
      `http://localhost/docs/_api/media/faces/analyze/time/2026/W24/06-14/actions/messages/workspace-updates/screenshot.jpg?document=${encodeURIComponent(msgRel)}`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"recordAutoTags":true}' },
    )
    const msgFace = (await msgFaceRes.json()) as { enabled: boolean; origin: string }

    // 2. Inline-only image in a regular note: origin='inline', no auto face / no auto people-rename, manual rename ok.
    const inlineMetaRes = await app.request(
      `http://localhost/docs/_api/media/meta/notes/inline-sketch.jpg?document=${encodeURIComponent(noteRel)}`,
    )
    const inlineMeta = (await inlineMetaRes.json()) as {
      origin: string
      canRename: boolean
      allowAutoFaceRecognition: boolean
      firstNamesInFilenames: boolean
    }
    const inlineAutoRenameRes = await app.request(
      `http://localhost/docs/_api/media/rename/notes/inline-sketch.jpg?document=${encodeURIComponent(noteRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ people: ['Jane Doe'] }),
      },
    )
    const inlineAutoRename = (await inlineAutoRenameRes.json()) as { unchanged: boolean; newFile: string }

    assert({
      given: 'a pulled-in Slack message image and an inline-only note image',
      should:
        'classify message vs inline origins, block message renames and auto face detection, and skip auto-renaming inline-only images',
      actual: {
        msgMeta: [msgMeta.origin, msgMeta.canRename, msgMeta.allowAutoFaceRecognition, msgMeta.firstNamesInFilenames],
        msgRenameStatus: msgRenameRes.status,
        msgFace: [msgFace.enabled, msgFace.origin, faceCalls],
        inlineMeta: [
          inlineMeta.origin,
          inlineMeta.canRename,
          inlineMeta.allowAutoFaceRecognition,
          inlineMeta.firstNamesInFilenames,
        ],
        inlineAutoRename,
      },
      expected: {
        msgMeta: ['message', false, false, false],
        msgRenameStatus: 409,
        msgFace: [false, 'message', 0],
        inlineMeta: ['inline', true, false, false],
        inlineAutoRename: {
          ok: true,
          oldFile: 'inline-sketch.jpg',
          newFile: 'inline-sketch.jpg',
          unchanged: true,
          updatedDocs: [],
        },
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('attach and mediaRoutes auto-rename dropped photos with definitive EXIF YYYY-MM-DD_HH-MM_ prefixes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-media-exif-drop-test-'))
  try {
    const dayDirPath = path.join(root, 'time/2026/W24/06-16')
    const userDataDir = path.join(root, '.user-data')
    const dayFilesDir = path.join(userDataDir, 'attachments/2026/06/16')
    await mkdir(dayDirPath, { recursive: true })
    await mkdir(dayFilesDir, { recursive: true })

    const journalRel = 'time/2026/W24/06-16/journal_Park-Walk.md'
    await writeFile(
      path.join(root, journalRel),
      `---
when: 2026-06-16
attachments:
  - file: 2026-06-16_IMG_4822.jpeg
---

# Park Walk
`,
    )

    const exifBytes = await sampleJpeg(165, 130, 100, '2026:06:14 14:35:22')
    await writeFile(path.join(dayFilesDir, '2026-06-16_IMG_4822.jpeg'), exifBytes)

    let autoDescribe = true
    const app = createTestHttpApp([path.join(root, 'time')], {
      userDataDir,
      media: {
        skyLocalDir: path.join(root, '.sky-local'),
        cacheDir: path.join(root, 'cache'),
        readPhotosConfig: () => ({
          faceRecognition: false,
          faceModel: 'buffalo_l',
          autoDescribe,
          firstNamesInFilenames: true,
        }),
        describeCaller: async () =>
          JSON.stringify({
            sceneSummary: 'Wooden bench under oak tree',
            caption: 'A quiet wooden bench shaded by an oak tree.',
          }),
      },
    })

    // 1. PUT /docs/_api/attach/* on a camera-default photo with EXIF DateTimeOriginal -> auto-described + EXIF prefix.
    const putRes = await app.request(
      `http://localhost/docs/_api/attach/${journalRel}?name=${encodeURIComponent('2026-06-16_IMG_4829.jpeg')}`,
      { method: 'PUT', body: new Uint8Array(exifBytes) },
    )
    const putBody = (await putRes.json()) as { file: string; namingStatus?: string }

    // 2. PUT /docs/_api/attach/* with autoDescribe off on a human-named photo with EXIF -> still gets EXIF prefix.
    autoDescribe = false
    const customRes = await app.request(
      `http://localhost/docs/_api/attach/${journalRel}?name=${encodeURIComponent('Park-Bench.jpeg')}`,
      { method: 'PUT', body: new Uint8Array(exifBytes) },
    )
    const customBody = (await customRes.json()) as { file: string }

    // 3. POST /docs/_api/media/rename/* with { autoDescribe: true } (already-present drop path) renames using EXIF + scene.
    autoDescribe = true
    const alreadyRes = await app.request(
      `http://localhost/docs/_api/media/rename/time/2026/W24/06-16/2026-06-16_IMG_4822.jpeg?document=${encodeURIComponent(journalRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ autoDescribe: true, autoSuffix: true }),
      },
    )
    const alreadyBody = (await alreadyRes.json()) as { newFile: string; unchanged: boolean }

    assert({
      given: 'dropped camera-default and human-named photos carrying EXIF DateTimeOriginal 2026:06:14 14:35:22',
      should: 'apply definitive YYYY-MM-DD_HH-MM_ EXIF prefixes across upload, human-named, and already-present drops',
      actual: {
        put: [putRes.status, putBody.file, putBody.namingStatus],
        custom: [customRes.status, customBody.file],
        already: [alreadyRes.status, alreadyBody.unchanged, alreadyBody.newFile],
      },
      expected: {
        put: [200, '2026-06-14_14-35_Wooden-bench-under-oak-tree.jpeg', 'described'],
        custom: [200, '2026-06-14_14-35_Park-Bench.jpeg'],
        already: [200, false, '2026-06-14_14-35_Wooden-bench-under-oak-tree_2.jpeg'],
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('mediaRoutes collapses 4+ people into family/group names, stays stable as more members are added, and returns unchanged Suggest name cleanly', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-media-group-rename-test-'))
  try {
    const dayDirPath = path.join(root, 'time/2026/W24/06-14')
    const userDataDir = path.join(root, '.user-data')
    const dayFilesDir = path.join(userDataDir, 'attachments/2026/06/14')
    await mkdir(dayDirPath, { recursive: true })
    await mkdir(dayFilesDir, { recursive: true })

    const journalRel = 'time/2026/W24/06-14/journal_Park-Picnic.md'
    const initialFile = '2026-06-14_11-20_Pat-Alex-and-Sam-at-the-park.jpeg'
    await writeFile(
      path.join(root, journalRel),
      `---
when: 2026-06-14
attachments:
  - file: ${initialFile}
---

# Park Picnic
`,
    )
    await writeFile(path.join(dayFilesDir, initialFile), await sampleJpeg(120, 165, 110, '2026:06:14 11:20:00'))

    let modelCalls = 0
    const app = createTestHttpApp([path.join(root, 'time')], {
      userDataDir,
      media: {
        skyLocalDir: path.join(root, '.sky-local'),
        cacheDir: path.join(root, 'cache'),
        readPhotosConfig: () => ({
          faceRecognition: false,
          faceModel: 'buffalo_l',
          autoDescribe: true,
          firstNamesInFilenames: true,
        }),
        describeCaller: async () => {
          modelCalls++
          return JSON.stringify({
            sceneSummary: 'Group smiling at sunny park',
            caption: 'Everyone smiling together at the sunny park.',
          })
        },
      },
    })

    const fivePeople = ['Pat Rivera', 'Alex Rivera', 'Sam Rivera', 'Jane Doe', 'Ben Doe']
    const sixPeople = [...fivePeople, 'Alex Doe']

    // 1. Expanding from 3 Riveras to 3 Riveras + 2 Does transitions to `Rivera-and-Doe-families`.
    const r1 = await app.request(
      `http://localhost/docs/_api/media/rename/time/2026/W24/06-14/${encodeURIComponent(initialFile)}?document=${encodeURIComponent(journalRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          people: fivePeople,
          previousPeople: ['Pat Rivera', 'Alex Rivera', 'Sam Rivera'],
          autoSuffix: true,
        }),
      },
    )
    const b1 = (await r1.json()) as { newFile: string; unchanged: boolean }
    const callsAfterFirst = modelCalls

    // 2. Tagging person #6 (another Doe) stays on the same collapsed family name with zero extra vision calls.
    const r2 = await app.request(
      `http://localhost/docs/_api/media/rename/time/2026/W24/06-14/${encodeURIComponent(b1.newFile)}?document=${encodeURIComponent(journalRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ people: sixPeople, previousPeople: fivePeople, autoSuffix: true }),
      },
    )
    const b2 = (await r2.json()) as { newFile: string; unchanged: boolean }
    const callsAfterSecond = modelCalls

    // 3. Explicit Suggest name (POST /describe/*) returns the filename + unchanged: true instead of null/error.
    const descRes = await app.request(
      `http://localhost/docs/_api/media/describe/time/2026/W24/06-14/${encodeURIComponent(b1.newFile)}?document=${encodeURIComponent(journalRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ people: sixPeople }),
      },
    )
    const descBody = (await descRes.json()) as { suggestedFilename: string | null; unchanged: boolean }

    assert({
      given: 'a group photo transitioning from 3 people to 5 then 6 across two families, followed by Suggest name',
      should:
        'collapse to Rivera-and-Doe-families, avoid redundant renames/API calls on person #6, and return Suggest name cleanly even when unchanged',
      actual: {
        first: [r1.status, b1.unchanged, b1.newFile, callsAfterFirst],
        second: [r2.status, b2.unchanged, b2.newFile, callsAfterSecond],
        suggest: [descRes.status, descBody.suggestedFilename, descBody.unchanged],
      },
      expected: {
        first: [200, false, '2026-06-14_11-20_Rivera-and-Doe-families-smiling-at-sunny-park.jpeg', 1],
        second: [200, true, '2026-06-14_11-20_Rivera-and-Doe-families-smiling-at-sunny-park.jpeg', 1],
        suggest: [200, '2026-06-14_11-20_Rivera-and-Doe-families-smiling-at-sunny-park.jpeg', true],
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('attach and mediaRoutes caption short videos on drop, extract QuickTime capture date/GPS, and auto-rename when tagging people', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-media-video-test-'))
  try {
    const dayDirPath = path.join(root, 'time/2026/W24/06-16')
    const userDataDir = path.join(root, '.user-data')
    const dayFilesDir = path.join(userDataDir, 'attachments/2026/06/16')
    await mkdir(dayDirPath, { recursive: true })
    await mkdir(dayFilesDir, { recursive: true })

    const journalRel = 'time/2026/W24/06-16/journal_Park-Clip.md'
    await writeFile(
      path.join(root, journalRel),
      `---
when: 2026-06-16
attachments: []
---

# Park Clip
`,
    )

    const sampleMovPath = path.join(root, 'source.mov')
    await runFfmpeg(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=160x120:rate=10:duration=2',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        'use_metadata_tags',
        '-metadata',
        'com.apple.quicktime.creationdate=2026-06-14T15:20:00-0500',
        '-metadata',
        'com.apple.quicktime.location.ISO6709=+48.8584+002.2945+035.000/',
        sampleMovPath,
      ],
      { describe: 'generate test mov clip' },
    )
    const movBytes = new Uint8Array(await readFile(sampleMovPath))
    const plainMovPath = path.join(root, 'plain.mov')
    await runFfmpeg(
      'ffmpeg',
      ['-y', '-f', 'lavfi', '-i', 'color=c=green:s=160x120:d=2', '-pix_fmt', 'yuv420p', plainMovPath],
      { describe: 'generate plain mov clip' },
    )
    const plainMovBytes = new Uint8Array(await readFile(plainMovPath))

    let autoDescribe = true
    const app = createTestHttpApp([path.join(root, 'time')], {
      userDataDir,
      media: {
        skyLocalDir: path.join(root, '.sky-local'),
        cacheDir: path.join(root, 'cache'),
        readPhotosConfig: () => ({
          faceRecognition: false,
          faceModel: 'buffalo_l',
          autoDescribe,
          firstNamesInFilenames: true,
        }),
        reverseGeocode: async () => ({
          kind: 'city',
          name: 'Paris',
          country: 'FR',
          coordinates: { latitude: 48.8566, longitude: 2.3522 },
          googlePlaceId: 'ChIJParisVideoTest',
        }),
        describeCaller: async (_jpeg, _signal, peopleFirstNames, ctx) => {
          if (ctx?.mediaKind !== 'video' || ctx.frames.length < 2) {
            throw new Error(`Expected video multi-frame context, got ${ctx?.mediaKind}:${ctx?.frames.length}`)
          }
          if (peopleFirstNames?.length === 2) {
            return JSON.stringify({
              sceneSummary: `${peopleFirstNames[0]} and ${peopleFirstNames[1]} launching a red kite`,
              caption: `${peopleFirstNames[0]} and ${peopleFirstNames[1]} launch a red kite on the hill.`,
            })
          }
          if (peopleFirstNames?.length === 1) {
            return JSON.stringify({
              sceneSummary: `${peopleFirstNames[0]} launching a red kite`,
              caption: `${peopleFirstNames[0]} launches a red kite on the hill.`,
            })
          }
          return JSON.stringify({
            sceneSummary: 'Red kite launch on hill',
            caption: 'Launching a red kite across the grassy hill.',
          })
        },
      },
    })

    // 1. Camera-default short video drop -> QuickTime capture prefix + scene filename + caption.
    const defaultDropRes = await app.request(
      `http://localhost/docs/_api/attach/${journalRel}?name=${encodeURIComponent('IMG_4821.MOV')}`,
      { method: 'PUT', body: movBytes },
    )
    const defaultDrop = (await defaultDropRes.json()) as {
      file: string
      namingStatus?: string
      suggestedCaption?: string
    }

    // 2. Custom-named short video drop -> preserves custom filename AND still returns caption.
    const customDropRes = await app.request(
      `http://localhost/docs/_api/attach/${journalRel}?name=${encodeURIComponent('Park-Highlight.mov')}`,
      { method: 'PUT', body: plainMovBytes },
    )
    const customDrop = (await customDropRes.json()) as {
      file: string
      namingStatus?: string
      suggestedCaption?: string
    }

    // Record the dropped default video in frontmatter, then test meta, describe, and person-tagging renames.
    await writeFile(
      path.join(root, journalRel),
      `---
when: 2026-06-16
attachments:
  - file: ${defaultDrop.file}
    caption: ${defaultDrop.suggestedCaption}
  - file: IMG_9001.mov
---

# Park Clip
`,
    )
    await writeFile(path.join(dayFilesDir, 'IMG_9001.mov'), plainMovBytes)

    // 3. Video meta exposes duration, QuickTime exifDatePrefix, and QuickTime GPS location.
    const metaRes = await app.request(
      `http://localhost/docs/_api/media/meta/time/2026/W24/06-16/${encodeURIComponent(defaultDrop.file)}?document=${encodeURIComponent(journalRel)}`,
    )
    const meta = (await metaRes.json()) as {
      kind: string
      durationSeconds?: number
      exifDatePrefix?: string
      exifLocation?: { latitude: number; longitude: number }
    }

    // 4. Explicit /describe/* works on videos.
    const descRes = await app.request(
      `http://localhost/docs/_api/media/describe/time/2026/W24/06-16/${encodeURIComponent(defaultDrop.file)}?document=${encodeURIComponent(journalRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ people: ['Jane Doe'] }),
      },
    )
    const desc = (await descRes.json()) as { suggestedFilename: string; caption: string }

    // 5. Person-tagging auto-rename on video: Jane -> Jane and Maya.
    const r1 = await app.request(
      `http://localhost/docs/_api/media/rename/time/2026/W24/06-16/${encodeURIComponent(defaultDrop.file)}?document=${encodeURIComponent(journalRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ people: ['Jane Doe'], autoSuffix: true }),
      },
    )
    const b1 = (await r1.json()) as { newFile: string; suggestedCaption?: string }

    const r2 = await app.request(
      `http://localhost/docs/_api/media/rename/time/2026/W24/06-16/${encodeURIComponent(b1.newFile)}?document=${encodeURIComponent(journalRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ people: ['Jane Doe', 'Maya Lin'], previousPeople: ['Jane Doe'], autoSuffix: true }),
      },
    )
    const b2 = (await r2.json()) as { newFile: string; suggestedCaption?: string }

    // 6. With autoDescribe off, tagging Jane on IMG_9001.mov still strips the camera-default stem cleanly.
    autoDescribe = false
    const r3 = await app.request(
      `http://localhost/docs/_api/media/rename/time/2026/W24/06-16/IMG_9001.mov?document=${encodeURIComponent(journalRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ people: ['Jane Doe'], autoSuffix: true }),
      },
    )
    const b3 = (await r3.json()) as { newFile: string }

    const journalAfter = await readFile(path.join(root, journalRel), 'utf8')

    assert({
      given: 'short videos dropped with device-default and custom names, then described and tagged with people',
      should:
        'auto-caption both drops, rename camera defaults with QuickTime capture prefixes, expose video metadata, and auto-rename cleanly on person tags',
      actual: {
        defaultDrop: [defaultDropRes.status, defaultDrop.file, defaultDrop.namingStatus, defaultDrop.suggestedCaption],
        customDrop: [customDropRes.status, customDrop.file, customDrop.namingStatus, customDrop.suggestedCaption],
        meta: {
          kind: meta.kind,
          hasDuration: typeof meta.durationSeconds === 'number' && meta.durationSeconds > 1.5,
          exifDatePrefix: meta.exifDatePrefix,
          exifLocation: meta.exifLocation,
        },
        desc: [descRes.status, desc.suggestedFilename, desc.caption],
        renameJane: [r1.status, b1.newFile, b1.suggestedCaption],
        renameJaneMaya: [r2.status, b2.newFile, b2.suggestedCaption],
        renameDeterministicDefault: [r3.status, b3.newFile],
        diskUpdated: [
          existsSync(path.join(dayFilesDir, b2.newFile)),
          existsSync(path.join(dayFilesDir, b3.newFile)),
          journalAfter.includes(`file: ${b2.newFile}`),
          journalAfter.includes(`file: ${b3.newFile}`),
        ],
      },
      expected: {
        defaultDrop: [
          200,
          '2026-06-14_15-20_Red-kite-launch-on-hill.MOV',
          'described',
          'Launching a red kite across the grassy hill.',
        ],
        customDrop: [200, 'Park-Highlight.mov', undefined, 'Launching a red kite across the grassy hill.'],
        meta: {
          kind: 'video',
          hasDuration: true,
          exifDatePrefix: '2026-06-14_15-20',
          exifLocation: { latitude: 48.8584, longitude: 2.2945 },
        },
        desc: [200, '2026-06-14_15-20_Jane-launching-a-red-kite.MOV', 'Jane launches a red kite on the hill.'],
        renameJane: [200, '2026-06-14_15-20_Jane-launching-a-red-kite.MOV', 'Jane launches a red kite on the hill.'],
        renameJaneMaya: [
          200,
          '2026-06-14_15-20_Jane-and-Maya-launching-a-red-kite.MOV',
          'Jane and Maya launch a red kite on the hill.',
        ],
        renameDeterministicDefault: [200, '2026-06-16_Jane.mov'],
        diskUpdated: [true, true, true, true],
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('mediaRoutes blocks invalid-token attach-move before describe, guards symlinks/_api/bad-URI, and supports Moment subfolder Undo', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sky-media-security-test-'))
  try {
    const momentDir = path.join(root, 'time/2026/W24/06-14/actions/moments')
    const userDataDir = path.join(root, 'user-data')
    const momentAttachDir = path.join(userDataDir, 'attachments/2026/06/14/moments/Kite-Afternoon')
    const outsideDir = path.join(root, 'outside-secret')
    await Promise.all([
      mkdir(momentDir, { recursive: true }),
      mkdir(momentAttachDir, { recursive: true }),
      mkdir(outsideDir, { recursive: true }),
    ])

    const momentRel = 'time/2026/W24/06-14/actions/moments/Kite-Afternoon.md'
    await writeFile(
      path.join(root, momentRel),
      `---
summary: Kite Afternoon
when: 2026-06-14 14:30
type: Moment
attachments:
  - file: moments/Kite-Afternoon/IMG_4821.jpg
---

# Kite Afternoon
`,
    )
    const imgBytes = await sampleJpeg(140, 120, 110, '2026:06:14 14:30:00')
    await writeFile(path.join(momentAttachDir, 'IMG_4821.jpg'), imgBytes)
    const outsidePhoto = path.join(outsideDir, 'private.jpg')
    await writeFile(outsidePhoto, imgBytes)
    // Symlink pointing outside allowed roots, plus symlink pointing to a file inside notebook.
    await symlink(outsidePhoto, path.join(momentAttachDir, 'escape-link.jpg'))
    await symlink(path.join(momentAttachDir, 'IMG_4821.jpg'), path.join(momentAttachDir, 'internal-link.jpg'))

    let describeCalls = 0
    const app = createTestHttpApp([path.join(root, 'time')], {
      userDataDir,
      media: {
        skyLocalDir: path.join(root, 'local'),
        cacheDir: path.join(root, 'cache'),
        readPhotosConfig: () => ({
          faceRecognition: false,
          faceModel: 'buffalo_l',
          autoDescribe: true,
          firstNamesInFilenames: true,
        }),
        describeCaller: async () => {
          describeCalls += 1
          return JSON.stringify({ sceneSummary: 'Red kite afternoon', caption: 'A red kite in the afternoon.' })
        },
      },
    })

    // 1. Forged attach-move token must fail with 409 BEFORE calling describePhoto.
    const badMoveRes = await app.request(`http://localhost/docs/_api/attach-move/${momentRel}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'invalid-token', path: outsidePhoto, name: 'IMG_0001.jpg' }),
    })

    // 2. Symlink escaping outside roots must be blocked on /docs/_api/file/* (403); internal symlink blocked on rename (409).
    const escapeFileRes = await app.request(
      `http://localhost/docs/_api/file/time/2026/W24/06-14/actions/moments/moments/Kite-Afternoon/escape-link.jpg?document=${encodeURIComponent(momentRel)}`,
    )
    const symlinkRenameRes = await app.request(
      `http://localhost/docs/_api/media/rename/time/2026/W24/06-14/actions/moments/moments/Kite-Afternoon/internal-link.jpg?document=${encodeURIComponent(momentRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ newName: 'renamed-link.jpg' }),
      },
    )

    // 3. Moment subfolder rename + Undo (passing subfolder-prefixed newName) must succeed cleanly.
    const renameRes = await app.request(
      `http://localhost/docs/_api/media/rename/time/2026/W24/06-14/actions/moments/moments/Kite-Afternoon/IMG_4821.jpg?document=${encodeURIComponent(momentRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ newName: '2026-06-14_Jane.jpg' }),
      },
    )
    const renamedBody = (await renameRes.json()) as { oldFile: string; newFile: string }
    const undoRes = await app.request(
      `http://localhost/docs/_api/media/rename/time/2026/W24/06-14/actions/moments/${renamedBody.newFile}?document=${encodeURIComponent(momentRel)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ newName: renamedBody.oldFile }),
      },
    )
    const undoBody = (await undoRes.json()) as { newFile: string }

    // 4. Malformed URI encoding returns JSON 400 (not 500), and unknown _api routes return JSON 404 (not HTML).
    const badUriRes = await app.request('http://localhost/docs/_api/media/thumb/%E0%A4%A')
    const unknownDocsApi = await app.request('http://localhost/docs/_api/media/does-not-exist')
    const momentApi = await app.request('http://localhost/2026-06-14/moments/_api')
    const momentInvalidDate = await app.request('http://localhost/2026-99-99/moments/Kite-Afternoon')
    const momentTrailingSlash = await app.request('http://localhost/2026-06-14/moments/Kite-Afternoon/')

    assert({
      given: 'invalid attach-move token, symlinks, Moment subfolder rename+Undo, bad URI, and _api/moment SPA routes',
      should:
        'reject forged tokens before AI calls, block symlink escape/rename, undo subfolder renames, and guard _api/malformed URLs',
      actual: {
        badMove: [badMoveRes.status, describeCalls],
        escapeFileStatus: escapeFileRes.status,
        symlinkRenameStatus: symlinkRenameRes.status,
        momentRenameAndUndo: [renameRes.status, renamedBody.newFile, undoRes.status, undoBody.newFile],
        badUriStatus: badUriRes.status,
        unknownDocsApi: [unknownDocsApi.status, unknownDocsApi.headers.get('content-type')?.includes('json')],
        momentApi: [momentApi.status, momentApi.headers.get('content-type')?.includes('json')],
        momentInvalidDateStatus: momentInvalidDate.status,
        momentTrailingSlashStatus: momentTrailingSlash.status,
      },
      expected: {
        badMove: [409, 0],
        escapeFileStatus: 403,
        symlinkRenameStatus: 409,
        momentRenameAndUndo: [
          200,
          'moments/Kite-Afternoon/2026-06-14_Jane.jpg',
          200,
          'moments/Kite-Afternoon/IMG_4821.jpg',
        ],
        badUriStatus: 400,
        unknownDocsApi: [404, true],
        momentApi: [404, true],
        momentInvalidDateStatus: 404,
        momentTrailingSlashStatus: 200,
      },
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
