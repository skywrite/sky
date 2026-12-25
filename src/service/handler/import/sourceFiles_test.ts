import { mkdir, readdir, readFile, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Hono } from 'hono'
import { sha256File } from '#lib/notebook/attachments.ts'
import { exists, makeTempDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { sourceFileName } from '../attachments/keep.ts'
import { canTrashSourceFile, copiesToDayAttachments } from './copiesAttachment.ts'
import { createImportRoutes, type ImportEvent, type ImportJob, type ImportRoutesOptions } from './mod.ts'
import { readAudio, readDocument, readIMessageAudio, readSrt, readText, readTranscript, readVideo } from './readback.ts'
import { createImportSourceFilesHost, verifyFiledDocuments } from './sourceFiles.ts'

test('copiesToDayAttachments and canTrashSourceFile match every import door', () => {
  const matrix: [
    Parameters<typeof copiesToDayAttachments>[0],
    Parameters<typeof copiesToDayAttachments>[1],
    boolean,
    boolean,
  ][] = [
    ['document', 'note', true, true],
    ['document', 'meeting', false, false],
    ['video', 'video', true, true],
    ['video', 'journal', true, true],
    ['audio', 'journal', true, true],
    ['audio', 'meeting', false, true],
    ['audio', 'note', false, true],
    ['audio', 'message', false, true],
    ['audio', 'event', false, true],
    ['transcript', 'meeting', true, true],
    ['transcript', 'video', true, true],
    ['transcript', 'journal', true, true],
    ['srt', 'video', true, true],
    ['text', 'meeting', true, true],
    ['text', 'message', true, true],
    ['text', 'video', true, true],
    ['image', 'message', true, true],
    ['image', 'note', true, true],
    ['imessage-audio', 'message', false, true],
    ['imessage-audio', 'meeting', false, false],
    ['selection', 'meeting', false, false],
    ['selection', 'message', false, false],
  ]
  assert({
    given: 'every import source and kind pair',
    should: 'identify attachment-copied doors and source-trash-eligible doors accurately',
    actual: {
      copies: matrix.map(([source, kind]) => copiesToDayAttachments(source, kind)),
      canTrash: matrix.map(([source, kind]) => canTrashSourceFile(source, kind)),
    },
    expected: {
      copies: matrix.map(([, , expected]) => expected),
      canTrash: matrix.map(([, , , expected]) => expected),
    },
  })
})

test('verifyFiledDocuments requires every saved document to be a non-empty file inside the notebook', async () => {
  const root = await makeTempDir({ prefix: 'sky-import-docs-' })
  const notebook = path.join(root, 'notebook')
  const relDoc = 'time/2026/W05/01-27/actions/meetings/0930_Atlas.md'
  const emptyDoc = 'time/2026/W05/01-27/actions/meetings/0930_Empty.md'
  await mkdir(path.join(notebook, 'time/2026/W05/01-27/actions/meetings'), { recursive: true })
  await writeFile(path.join(notebook, relDoc), '---\nsummary: Atlas\n---\n\n# Atlas\n')
  await writeFile(path.join(notebook, emptyDoc), '')
  await writeFile(path.join(root, 'outside.md'), 'outside')

  assert({
    given: 'valid, empty, missing, and escaping document paths',
    should: 'return true only when every document exists inside the notebook and is non-empty',
    actual: {
      valid: await verifyFiledDocuments(notebook, [relDoc]),
      empty: await verifyFiledDocuments(notebook, [emptyDoc]),
      missing: await verifyFiledDocuments(notebook, ['time/2026/W05/01-27/actions/meetings/missing.md']),
      none: await verifyFiledDocuments(notebook, []),
      outside: await verifyFiledDocuments(notebook, ['../outside.md']),
      mixed: await verifyFiledDocuments(notebook, [relDoc, emptyDoc]),
    },
    expected: {
      valid: true,
      empty: false,
      missing: false,
      none: false,
      outside: false,
      mixed: false,
    },
  })
})

test('source files host locates by facts + sha256, verifies copied attachments, trashes, and restores', async () => {
  const root = await makeTempDir({ prefix: 'sky-import-sources-' })
  const downloads = path.join(root, 'Downloads')
  const desktop = path.join(root, 'Desktop')
  const userDataDir = path.join(root, 'user-data')
  const trashDir = path.join(root, 'trash')
  await Promise.all([
    mkdir(downloads, { recursive: true }),
    mkdir(desktop, { recursive: true }),
    mkdir(path.join(userDataDir, 'attachments/2026/01/27'), { recursive: true }),
    mkdir(path.join(root, 'time/2026/W05/01-27/actions/notes'), { recursive: true }),
  ])

  const bytes = '%PDF-1.4 Atlas quarterly plan'
  const sourcePath = path.join(downloads, 'Atlas-Plan.pdf')
  await writeFile(sourcePath, bytes)
  const mtime = Math.floor((await stat(sourcePath)).mtimeMs)
  const hash = await sha256File(sourcePath)

  // A different file with the same name, size, and mtime on Desktop must be ignored because its SHA-256 differs.
  const decoyPath = path.join(desktop, 'Atlas-Plan.pdf')
  await writeFile(decoyPath, '%PDF-1.4 Other quarterly plan')
  await utimes(decoyPath, mtime / 1000, mtime / 1000)

  const host = createImportSourceFilesHost({
    markdownBaseDir: root,
    userDataDir,
    keep: { searchDirs: [desktop, downloads], spotlight: false },
    trashDir,
  })

  const located = await host.locate({
    name: 'Atlas-Plan.pdf',
    size: Buffer.byteLength(bytes),
    lastModified: mtime,
    sha256: hash,
  })

  const relNote = 'time/2026/W05/01-27/actions/notes/Atlas-Plan.md'
  await writeFile(
    path.join(root, relNote),
    `---\nsummary: Atlas Plan\nattachments:\n  - file: Atlas-Plan.pdf\n---\n\n# Atlas Plan\n`,
  )
  const beforeCopy = await host.verifyCopiedAttachments([relNote], [hash])
  await writeFile(path.join(userDataDir, 'attachments/2026/01/27/Atlas-Plan.pdf'), bytes)
  const afterCopy = await host.verifyCopiedAttachments([relNote], [hash])

  const trashed = await host.trash({
    sourcePath: located.source!.path,
    name: 'Atlas-Plan.pdf',
    size: Buffer.byteLength(bytes),
    lastModified: mtime,
    sha256: hash,
  })
  const existsAfterTrash = await exists(sourcePath)
  const trashContents = await readdir(trashDir)

  const restored = trashed.ok ? await host.restore(sourcePath, trashed.to) : 'moved-on'
  const existsAfterRestore = await exists(sourcePath)
  const restoredBody = await readFile(sourcePath, 'utf8')

  assert({
    given: 'a source PDF in Downloads, a same-size decoy on Desktop, and a filed note with a copied attachment',
    should: 'match only the Downloads original by hash, verify attachment presence, move to Trash, and restore cleanly',
    actual: {
      locatedPath: located.source?.path,
      locatedWhere: located.source?.where,
      ambiguous: located.ambiguousSources,
      beforeCopy: [...beforeCopy],
      afterCopy: [...afterCopy],
      trashedOk: trashed.ok,
      existsAfterTrash,
      trashContents,
      restored,
      existsAfterRestore,
      restoredBody,
      decoyIntact: await exists(decoyPath),
    },
    expected: {
      locatedPath: path.resolve(sourcePath),
      locatedWhere: 'Downloads',
      ambiguous: undefined,
      beforeCopy: [],
      afterCopy: [hash],
      trashedOk: true,
      existsAfterTrash: false,
      trashContents: ['Atlas-Plan.pdf'],
      restored: 'ok',
      existsAfterRestore: true,
      restoredBody: bytes,
      decoyIntact: true,
    },
  })
})

test('source files host flags ambiguous identical copies and refuses modified or internal files', async () => {
  const root = await makeTempDir({ prefix: 'sky-import-ambiguous-' })
  const downloads = path.join(root, 'Downloads')
  const desktop = path.join(root, 'Desktop')
  const userDataDir = path.join(root, 'user-data')
  const attachDir = path.join(userDataDir, 'attachments/2026/01/27')
  const trashDir = path.join(root, 'trash')
  await Promise.all([
    mkdir(downloads, { recursive: true }),
    mkdir(desktop, { recursive: true }),
    mkdir(attachDir, { recursive: true }),
  ])

  const bytes = 'WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nJane Doe: Hello.\n'
  const a = path.join(desktop, 'sync.vtt')
  const b = path.join(downloads, 'sync.vtt')
  const internal = path.join(attachDir, 'sync.vtt')
  await Promise.all([writeFile(a, bytes), writeFile(b, bytes), writeFile(internal, bytes)])
  const mtime = Math.floor((await stat(a)).mtimeMs)
  await Promise.all([utimes(b, mtime / 1000, mtime / 1000), utimes(internal, mtime / 1000, mtime / 1000)])
  const hash = await sha256File(a)

  const host = createImportSourceFilesHost({
    markdownBaseDir: root,
    userDataDir,
    keep: { searchDirs: [desktop, downloads, attachDir], spotlight: false },
    trashDir,
  })

  const located = await host.locate({
    name: 'sync.vtt',
    size: Buffer.byteLength(bytes),
    lastModified: mtime,
    sha256: hash,
  })

  // Modify the Desktop copy before trashing: trash must refuse to touch it.
  await writeFile(a, `${bytes}edited`)
  const changed = await host.trash({
    sourcePath: a,
    name: 'sync.vtt',
    size: Buffer.byteLength(bytes),
    lastModified: mtime,
    sha256: hash,
  })
  const refusedInternal = await host.trash({
    sourcePath: internal,
    name: 'sync.vtt',
    size: Buffer.byteLength(bytes),
    lastModified: mtime,
    sha256: hash,
  })

  assert({
    given: 'identical copies on Desktop, Downloads, and inside attachments, plus a modified file',
    should:
      'exclude attachments, report both external copies as ambiguous, and refuse trashing modified or internal files',
    actual: {
      source: located.source,
      ambiguousWheres: located.ambiguousSources?.map((item) => item.where),
      changed,
      refusedInternal,
      internalStillExists: await exists(internal),
    },
    expected: {
      source: undefined,
      ambiguousWheres: ['Desktop', 'Downloads'],
      changed: { ok: false, reason: 'the file changed since it was dropped' },
      refusedInternal: { ok: false, reason: 'it is already inside Sky’s storage or Trash' },
      internalStillExists: true,
    },
  })
})

const VTT = `WEBVTT

1
00:00:01.000 --> 00:00:04.000
Jane Doe: Morning, everyone.

2
00:00:04.500 --> 00:12:30.000
Alex Chen: Let's review the Atlas timeline.
`

const SRT = `1
00:00:01,000 --> 00:00:04,000
Jane Doe: Quick walkthrough of Atlas.
`

async function readEvents(response: Response, until: (event: ImportEvent) => boolean): Promise<ImportEvent[]> {
  const seen: ImportEvent[] = []
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let cut: number
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, cut)
      buffer = buffer.slice(cut + 2)
      const data = frame
        .split('\n')
        .find((line) => line.startsWith('data:'))
        ?.slice(5)
        .trim()
      if (!data) continue
      const event = JSON.parse(data) as ImportEvent
      seen.push(event)
      if (until(event)) {
        await reader.cancel()
        return seen
      }
    }
  }
  return seen
}

async function createRouteFixture() {
  const root = await makeTempDir({ prefix: 'sky-import-route-trash-' })
  const downloads = path.join(root, 'Downloads')
  const desktop = path.join(root, 'Desktop')
  const userDataDir = path.join(root, 'user-data')
  const trashDir = path.join(root, 'trash')
  await Promise.all([
    mkdir(downloads, { recursive: true }),
    mkdir(desktop, { recursive: true }),
    mkdir(path.join(userDataDir, 'imports'), { recursive: true }),
    mkdir(path.join(root, 'time/2026/W05/01-27/actions/meetings'), { recursive: true }),
    mkdir(path.join(root, 'time/2026/W05/01-27/actions/messages'), { recursive: true }),
    mkdir(path.join(root, 'time/2026/W05/01-27/actions/notes'), { recursive: true }),
    mkdir(path.join(root, 'time/2026/W05/01-27/actions/events'), { recursive: true }),
    mkdir(path.join(root, 'time/2026/W05/01-27/actions/videos'), { recursive: true }),
    mkdir(path.join(root, 'time/2026/W05/01-27/journal'), { recursive: true }),
  ])

  const makeFile = async (dir: string, name: string, content: string, mtime?: number) => {
    const full = path.join(dir, name)
    await writeFile(full, content)
    if (mtime !== undefined) await utimes(full, mtime / 1000, mtime / 1000)
    const info = await stat(full)
    return { path: full, name, content, lastModified: Math.floor(info.mtimeMs) }
  }

  const sourceFiles = createImportSourceFilesHost({
    markdownBaseDir: root,
    userDataDir,
    keep: { searchDirs: [desktop, downloads], spotlight: false },
    trashDir,
  })

  const buildApp = (run: ImportRoutesOptions['run']) =>
    new Hono().route(
      '/import',
      createImportRoutes({
        dir: path.join(userDataDir, 'imports'),
        journalTypes: ['Reflection'],
        sourceFiles,
        read: async ({ path: filePath, name, size }) => {
          if (name.endsWith('.vtt')) return readTranscript(await readFile(filePath, 'utf8'), name)
          if (name.endsWith('.txt')) return readText(await readFile(filePath, 'utf8'), name)
          if (name.endsWith('.srt')) return readSrt(await readFile(filePath, 'utf8'), name)
          if (name.endsWith('.caf')) return readIMessageAudio(size, 45)
          if (name.endsWith('.m4a')) return readAudio(size, 120)
          if (name.endsWith('.mp4')) return readVideo(120)
          return readDocument(name)
        },
        suggestWhen: () => '2026-01-27 09:30',
        captureWhen: () => '2026-01-27 09:30',
        run,
      }),
    )

  return { root, downloads, desktop, userDataDir, trashDir, makeFile, buildApp }
}

function uploadForm(
  entries: Array<{ name: string; content: string; lastModified?: number }>,
  extra: Record<string, string> = {},
): FormData {
  const form = new FormData()
  for (const entry of entries) {
    form.append('file', new File([entry.content], entry.name))
    if (entry.lastModified !== undefined) form.append('lastModified', String(entry.lastModified))
  }
  for (const [key, value] of Object.entries(extra)) form.append(key, value)
  return form
}

async function postJson(
  app: Hono,
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return app.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

test('import route trashes source only after verified copy to attachments and supports Put back', async () => {
  const f = await createRouteFixture()
  const source = await f.makeFile(f.downloads, 'atlas-sync.vtt', VTT)
  const relMeeting = 'time/2026/W05/01-27/actions/meetings/0930_Zoom_Atlas.md'
  const attachDir = path.join(f.userDataDir, 'attachments/2026/01/27')

  const app = f.buildApp(async function* (_job, files) {
    await mkdir(attachDir, { recursive: true })
    await writeFile(path.join(attachDir, '2026-01-27_Zoom_Atlas.vtt'), await readFile(files[0]))
    await writeFile(
      path.join(f.root, relMeeting),
      `---\nsummary: Atlas\nattachments:\n  - file: 2026-01-27_Zoom_Atlas.vtt\n---\n\n# Atlas\n`,
    )
    return { ok: true, file: relMeeting }
  })

  const uploaded = await app.request('/import', { method: 'POST', body: uploadForm([source]) })
  const { job } = (await uploaded.json()) as { job: ImportJob }
  await postJson(app, `/import/${job.id}/start`, {
    kind: 'meeting',
    when: '2026-01-27 09:30',
    trashSource: true,
  })
  const streamed = await readEvents(
    await app.request(`/import/${job.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )
  const doneEvent = streamed.at(-1)
  const inDownloadsAfterTrash = await exists(source.path)
  const trashFiles = await readdir(f.trashDir)

  const crossSite = await postJson(app, `/import/${job.id}/restore-source`, {}, { 'Sec-Fetch-Site': 'cross-site' })
  const restoredRes = await postJson(app, `/import/${job.id}/restore-source`, {})
  const restoredBody = (await restoredRes.json()) as { job: ImportJob }
  const restoreAgain = await postJson(app, `/import/${job.id}/restore-source`, {})

  assert({
    given: 'a Zoom transcript imported from Downloads with trashSource enabled',
    should:
      'locate it, trash it after verifying the copied attachment, block cross-site restores, and put it back once',
    actual: {
      locatedWhere: job.file.source?.where,
      doneTrashed:
        doneEvent?.type === 'state' ? doneEvent.sourceTrash?.trashed.map((item) => [item.name, item.where]) : null,
      inDownloadsAfterTrash,
      trashFiles,
      crossSiteStatus: crossSite.status,
      restoredStatus: restoredRes.status,
      restoredFlag: restoredBody.job.sourceTrash?.restored,
      inDownloadsAfterRestore: await exists(source.path),
      trashAfterRestore: await readdir(f.trashDir),
      restoreAgainStatus: restoreAgain.status,
    },
    expected: {
      locatedWhere: 'Downloads',
      doneTrashed: [['atlas-sync.vtt', 'Downloads']],
      inDownloadsAfterTrash: false,
      trashFiles: ['atlas-sync.vtt'],
      crossSiteStatus: 403,
      restoredStatus: 200,
      restoredFlag: true,
      inDownloadsAfterRestore: true,
      trashAfterRestore: [],
      restoreAgainStatus: 409,
    },
  })
})

test('import route trashes voice memos and iMessage Audio after verifying saved docs, never on failure or missing doc', async () => {
  const f = await createRouteFixture()
  const meetingMemo = await f.makeFile(f.desktop, 'meeting-memo.m4a', 'synthetic meeting voice memo')
  const noteMemo = await f.makeFile(f.downloads, 'note-memo.m4a', 'synthetic note voice memo')
  const eventMemo = await f.makeFile(f.downloads, 'event-memo.m4a', 'synthetic event voice memo')
  const failedMemo = await f.makeFile(f.desktop, 'failed-memo.m4a', 'synthetic failing voice memo')
  const missingDocMemo = await f.makeFile(f.desktop, 'missing-doc.m4a', 'synthetic missing-doc memo')
  const clipA = await f.makeFile(f.desktop, 'turn-1.caf', 'caff\u0000\u0001\u0000\u0000turn one')
  const clipB = await f.makeFile(f.desktop, 'turn-2.caf', 'caff\u0000\u0001\u0000\u0000turn two')

  const app = f.buildApp(async function* (job) {
    if (job.file.name === 'meeting-memo.m4a') {
      const rel = 'time/2026/W05/01-27/actions/meetings/0930_Atlas.md'
      await writeFile(path.join(f.root, rel), '---\nsummary: Atlas\n---\n\n# Atlas\n')
      return { ok: true, file: rel }
    }
    if (job.file.name === 'note-memo.m4a') {
      const rel = 'time/2026/W05/01-27/actions/notes/Atlas-Note.md'
      await writeFile(path.join(f.root, rel), '---\nsummary: Atlas Note\n---\n\n# Atlas Note\n')
      return { ok: true, file: rel }
    }
    if (job.file.name === 'event-memo.m4a') {
      const rel = 'time/2026/W05/01-27/actions/events/Atlas-Launch.md'
      await writeFile(path.join(f.root, rel), '---\nwhat: Atlas Launch\n---\n\n# Atlas Launch\n')
      return { ok: true, file: rel }
    }
    if (job.file.name === 'failed-memo.m4a') {
      // Even if a partial doc path is returned on failure, non-copied audio must NOT be trashed.
      const rel = 'time/2026/W05/01-27/actions/meetings/0930_Partial.md'
      await writeFile(path.join(f.root, rel), '---\nsummary: Partial\n---\n\n# Partial\n')
      return { ok: false, file: rel, message: 'Action item review failed' }
    }
    if (job.file.name === 'missing-doc.m4a') {
      // Returned doc path does not exist on disk: trashing must be refused safely.
      return { ok: true, file: 'time/2026/W05/01-27/actions/meetings/0930_Missing.md' }
    }
    const rel = 'time/2026/W05/01-27/actions/messages/0930_iMessage-Audio_Jane-Doe.md'
    await writeFile(path.join(f.root, rel), '---\nsummary: Audio chat\n---\n\n**Jane Doe:** Hello.\n')
    return { ok: true, file: rel }
  })

  const runMemo = async (file: typeof meetingMemo, kind: string) => {
    const { job } = (await (await app.request('/import', { method: 'POST', body: uploadForm([file]) })).json()) as {
      job: ImportJob
    }
    await postJson(app, `/import/${job.id}/start`, {
      kind,
      when: '2026-01-27 09:30',
      trashSource: true,
    })
    await readEvents(
      await app.request(`/import/${job.id}/events`),
      (event) => event.type === 'state' && (event.state === 'done' || event.state === 'failed'),
    )
    return ((await (await app.request(`/import/${job.id}`)).json()) as { job: ImportJob }).job
  }

  const meetingDone = await runMemo(meetingMemo, 'meeting')
  const noteDone = await runMemo(noteMemo, 'note')
  const eventDone = await runMemo(eventMemo, 'event')
  const failedDone = await runMemo(failedMemo, 'meeting')
  const missingDone = await runMemo(missingDocMemo, 'meeting')

  // Multi-clip iMessage Audio conversation (reordered via fileOrder) trashes every located clip and restores all.
  const cafJob = (
    (await (await app.request('/import', { method: 'POST', body: uploadForm([clipA, clipB]) })).json()) as {
      job: ImportJob
    }
  ).job
  await postJson(app, `/import/${cafJob.id}/start`, {
    kind: 'message',
    when: '2026-01-27 09:30',
    fileOrder: ['turn-2.caf', 'turn-1.caf'],
    audioSpeakers: { 'turn-1.caf': 'Jane Doe', 'turn-2.caf': 'Alex Chen' },
    trashSource: true,
  })
  await readEvents(
    await app.request(`/import/${cafJob.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )
  const cafDone = ((await (await app.request(`/import/${cafJob.id}`)).json()) as { job: ImportJob }).job
  const clipsGoneBeforeRestore = !(await exists(clipA.path)) && !(await exists(clipB.path))
  const restoreMeeting = await postJson(app, `/import/${meetingDone.id}/restore-source`, {})
  const restoreCaf = await postJson(app, `/import/${cafDone.id}/restore-source`, {})

  assert({
    given: 'voice memos (meeting, note, event, failed, missing doc) and multi-clip iMessage Audio',
    should:
      'trash originals after verifying saved documents, support Put back, and keep originals on failure or missing doc',
    actual: {
      meetingTrashed: meetingDone.sourceTrash?.trashed.map((item) => [item.name, item.where]),
      noteTrashed: noteDone.sourceTrash?.trashed.map((item) => [item.name, item.where]),
      eventTrashed: eventDone.sourceTrash?.trashed.map((item) => [item.name, item.where]),
      failedSourceTrash: failedDone.sourceTrash,
      failedStillExists: await exists(failedMemo.path),
      missingState: missingDone.state,
      missingReason: missingDone.sourceTrash?.failed[0]?.reason,
      missingStillExists: await exists(missingDocMemo.path),
      cafTrashedNames: cafDone.sourceTrash?.trashed.map((item) => item.name).sort(),
      clipsGoneBeforeRestore,
      restoreMeetingStatus: restoreMeeting.status,
      meetingRestored: await exists(meetingMemo.path),
      restoreCafStatus: restoreCaf.status,
      clipsRestored: (await exists(clipA.path)) && (await exists(clipB.path)),
      noteGone: !(await exists(noteMemo.path)),
      eventGone: !(await exists(eventMemo.path)),
    },
    expected: {
      meetingTrashed: [['meeting-memo.m4a', 'Desktop']],
      noteTrashed: [['note-memo.m4a', 'Downloads']],
      eventTrashed: [['event-memo.m4a', 'Downloads']],
      failedSourceTrash: undefined,
      failedStillExists: true,
      missingState: 'done',
      missingReason: 'the saved document could not be verified on disk',
      missingStillExists: true,
      cafTrashedNames: ['turn-1.caf', 'turn-2.caf'],
      clipsGoneBeforeRestore: true,
      restoreMeetingStatus: 200,
      meetingRestored: true,
      restoreCafStatus: 200,
      clipsRestored: true,
      noteGone: true,
      eventGone: true,
    },
  })
})

test('import route never trashes unverified copies, opt-outs, failures, or existing attachments', async () => {
  const f = await createRouteFixture()
  const transcript = await f.makeFile(f.downloads, 'unverified.vtt', VTT)
  const optOut = await f.makeFile(f.downloads, 'keep-me.vtt', VTT)
  const failing = await f.makeFile(f.downloads, 'fail-first.vtt', VTT)
  const attachDir = path.join(f.userDataDir, 'attachments/2026/01/27')
  await mkdir(attachDir, { recursive: true })

  let failAttempts = 0
  const app = f.buildApp(async function* (job, files) {
    if (job.file.name === 'unverified.vtt') {
      // Filed doc has NO copied attachment on disk: trashing must be refused safely.
      const rel = 'time/2026/W05/01-27/actions/meetings/0930_Unverified.md'
      await writeFile(path.join(f.root, rel), '---\nsummary: Unverified\n---\n\n# Unverified\n')
      return { ok: true, file: rel }
    }
    if (job.file.name === 'fail-first.vtt' && ++failAttempts === 1) {
      return { ok: false, message: 'Synthetic failure before filing' }
    }
    const rel = `time/2026/W05/01-27/actions/meetings/0930_${job.file.name}.md`
    await writeFile(path.join(attachDir, job.file.name), await readFile(files[0]))
    await writeFile(
      path.join(f.root, rel),
      `---\nsummary: Filed\nattachments:\n  - file: ${job.file.name}\n---\n\n# Filed\n`,
    )
    return { ok: true, file: rel }
  })

  // 1. Unverified copy: import succeeds, original is untouched, failure is reported clearly.
  const unverifiedJob = (
    (await (await app.request('/import', { method: 'POST', body: uploadForm([transcript]) })).json()) as {
      job: ImportJob
    }
  ).job
  await postJson(app, `/import/${unverifiedJob.id}/start`, {
    kind: 'meeting',
    when: '2026-01-27 09:30',
    trashSource: true,
  })
  await readEvents(
    await app.request(`/import/${unverifiedJob.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )
  const unverifiedDone = ((await (await app.request(`/import/${unverifiedJob.id}`)).json()) as { job: ImportJob }).job

  // 2. Explicit opt-out (`trashSource: false`): original stays in Downloads.
  const optOutJob = (
    (await (await app.request('/import', { method: 'POST', body: uploadForm([optOut]) })).json()) as {
      job: ImportJob
    }
  ).job
  await postJson(app, `/import/${optOutJob.id}/start`, {
    kind: 'meeting',
    when: '2026-01-27 09:30',
    trashSource: false,
  })
  await readEvents(
    await app.request(`/import/${optOutJob.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )

  // 3. Failed run before filing leaves original untouched; retry then trashes it.
  const failJob = (
    (await (await app.request('/import', { method: 'POST', body: uploadForm([failing]) })).json()) as {
      job: ImportJob
    }
  ).job
  await postJson(app, `/import/${failJob.id}/start`, {
    kind: 'meeting',
    when: '2026-01-27 09:30',
    trashSource: true,
  })
  await readEvents(
    await app.request(`/import/${failJob.id}/events`),
    (event) => event.type === 'state' && event.state === 'failed',
  )
  const existsAfterFailure = await exists(failing.path)
  await postJson(app, `/import/${failJob.id}/start`, {
    kind: 'meeting',
    when: '2026-01-27 09:30',
    trashSource: true,
  })
  await readEvents(
    await app.request(`/import/${failJob.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )
  const existsAfterRetry = await exists(failing.path)

  // 4. Existing attachment flag (`existing: '1'`) never locates Downloads copies.
  const existingJob = (
    (await (
      await app.request('/import', { method: 'POST', body: uploadForm([optOut], { existing: '1' }) })
    ).json()) as { job: ImportJob }
  ).job

  assert({
    given: 'unverified attachment copy, trashSource:false, failure-then-retry, and existing attachment',
    should: 'leave originals untouched unless verified and opted in, then trash cleanly after retry succeeds',
    actual: {
      unverifiedStillExists: await exists(transcript.path),
      unverifiedState: unverifiedDone.state,
      unverifiedFailedReason: unverifiedDone.sourceTrash?.failed[0]?.reason,
      optOutStillExists: await exists(optOut.path),
      existsAfterFailure,
      existsAfterRetry,
      existingLocatedSource: existingJob.file.source,
      trashFiles: await readdir(f.trashDir),
    },
    expected: {
      unverifiedStillExists: true,
      unverifiedState: 'done',
      unverifiedFailedReason: 'no matching copy was found in the day’s attachments',
      optOutStillExists: true,
      existsAfterFailure: true,
      existsAfterRetry: false,
      existingLocatedSource: undefined,
      trashFiles: ['fail-first.vtt'],
    },
  })
})

test('import route handles ambiguous copies, paired video+transcript trashing, and save-first document retries', async () => {
  const f = await createRouteFixture()
  const attachDir = path.join(f.userDataDir, 'attachments/2026/01/27')
  await mkdir(attachDir, { recursive: true })

  // Identical copies on Desktop and Downloads.
  const desktopCopy = await f.makeFile(f.desktop, 'dup.vtt', VTT)
  const downloadsCopy = await f.makeFile(f.downloads, 'dup.vtt', VTT, desktopCopy.lastModified)

  // Paired video + SRT in Downloads.
  const video = await f.makeFile(f.downloads, 'Atlas.mp4', 'synthetic video bytes')
  const srt = await f.makeFile(f.downloads, 'Atlas.srt', SRT)

  // Save-first document note that fails summary first, then succeeds on retry.
  const pdf = await f.makeFile(f.downloads, 'Brief.pdf', '%PDF-1.4 brief')
  let pdfAttempts = 0

  const app = f.buildApp(async function* (job, files) {
    if (job.file.name === 'dup.vtt') {
      const rel = 'time/2026/W05/01-27/actions/meetings/0930_Dup.md'
      await writeFile(path.join(attachDir, '2026-01-27_Dup.vtt'), await readFile(files[0]))
      await writeFile(
        path.join(f.root, rel),
        '---\nsummary: Dup\nattachments:\n  - file: 2026-01-27_Dup.vtt\n---\n\n# Dup\n',
      )
      return { ok: true, file: rel }
    }
    if (job.readback.source === 'srt') {
      const rel = 'time/2026/W05/01-27/actions/videos/Atlas.md'
      await writeFile(path.join(attachDir, '2026-01-27_Atlas.srt'), await readFile(files[0]))
      await writeFile(path.join(attachDir, '2026-01-27_Atlas.mp4'), await readFile(files[1]))
      await writeFile(
        path.join(f.root, rel),
        '---\nsummary: Atlas\nattachments:\n  - file: 2026-01-27_Atlas.mp4\n  - file: 2026-01-27_Atlas.srt\n---\n\n# Atlas\n',
      )
      return { ok: true, file: rel }
    }
    const rel = 'time/2026/W05/01-27/actions/notes/Brief.md'
    if (++pdfAttempts === 1) {
      await writeFile(path.join(attachDir, 'Brief.pdf'), await readFile(files[0]))
      await writeFile(
        path.join(f.root, rel),
        '---\nsummary: Brief\nattachments:\n  - file: Brief.pdf\n---\n\n# Brief\n',
      )
      return { ok: false, file: rel, message: 'Summary timed out.' }
    }
    return { ok: true, file: rel }
  })

  // 1. Ambiguous file requires an explicit located path choice and rejects unlocated paths.
  const dupJob = (
    (await (await app.request('/import', { method: 'POST', body: uploadForm([downloadsCopy]) })).json()) as {
      job: ImportJob
    }
  ).job
  const missingChoice = await postJson(app, `/import/${dupJob.id}/start`, {
    kind: 'meeting',
    when: '2026-01-27 09:30',
    trashSource: true,
  })
  const forgedPath = await postJson(app, `/import/${dupJob.id}/start`, {
    kind: 'meeting',
    when: '2026-01-27 09:30',
    trashSource: true,
    trashSourcePaths: { 'dup.vtt': '/tmp/not-located.vtt' },
  })
  const chosenOk = await postJson(app, `/import/${dupJob.id}/start`, {
    kind: 'meeting',
    when: '2026-01-27 09:30',
    trashSource: true,
    trashSourcePaths: { 'dup.vtt': downloadsCopy.path },
  })
  await readEvents(
    await app.request(`/import/${dupJob.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )

  // 2. Paired video + SRT trashes both originals after copying both.
  const pairJob = (
    (await (await app.request('/import', { method: 'POST', body: uploadForm([video, srt]) })).json()) as {
      job: ImportJob
    }
  ).job
  await postJson(app, `/import/${pairJob.id}/start`, {
    kind: 'video',
    when: '2026-01-27 09:30',
    trashSource: true,
  })
  await readEvents(
    await app.request(`/import/${pairJob.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )

  // 3. Save-first PDF trashes once the attachment is saved, and retry does not fail or re-trash.
  const pdfJob = (
    (await (await app.request('/import', { method: 'POST', body: uploadForm([pdf]) })).json()) as {
      job: ImportJob
    }
  ).job
  const pdfFields = { kind: 'note', when: '2026-01-27 09:30', summary: 'Brief', body: '', trashSource: true }
  await postJson(app, `/import/${pdfJob.id}/start`, pdfFields)
  await readEvents(
    await app.request(`/import/${pdfJob.id}/events`),
    (event) => event.type === 'state' && event.state === 'failed',
  )
  const pdfInDownloadsAfterFirstSave = await exists(pdf.path)
  const pdfRetry = await postJson(app, `/import/${pdfJob.id}/start`, pdfFields)
  await readEvents(
    await app.request(`/import/${pdfJob.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )
  const pdfDone = ((await (await app.request(`/import/${pdfJob.id}`)).json()) as { job: ImportJob }).job

  assert({
    given: 'ambiguous copies, a video+SRT pair, and a save-first document note that retries summary',
    should:
      'require explicit ambiguous selection, trash both paired files, and trash the PDF once without breaking retry',
    actual: {
      missingChoice: missingChoice.status,
      forgedPath: forgedPath.status,
      chosenOk: chosenOk.status,
      desktopCopyIntact: await exists(desktopCopy.path),
      downloadsCopyGone: !(await exists(downloadsCopy.path)),
      pairBothGone: !(await exists(video.path)) && !(await exists(srt.path)),
      pdfInDownloadsAfterFirstSave,
      pdfRetryStatus: pdfRetry.status,
      pdfDoneState: pdfDone.state,
      pdfTrashedCount: pdfDone.sourceTrash?.trashed.length,
      trashFiles: (await readdir(f.trashDir)).sort(),
    },
    expected: {
      missingChoice: 400,
      forgedPath: 400,
      chosenOk: 200,
      desktopCopyIntact: true,
      downloadsCopyGone: true,
      pairBothGone: true,
      pdfInDownloadsAfterFirstSave: false,
      pdfRetryStatus: 200,
      pdfDoneState: 'done',
      pdfTrashedCount: 1,
      trashFiles: ['Atlas.mp4', 'Atlas.srt', 'Brief.pdf', 'dup.vtt'],
    },
  })
})

test('sourceFileName allows macOS POSIX colons and rejects path traversal or control chars', () => {
  assert({
    given: 'valid POSIX basenames (including colons) and unsafe names',
    should: 'preserve real basenames while rejecting traversal, slashes, and control characters',
    actual: {
      colon: sourceFileName('2026-01-27_Jane:Alex.txt'),
      comma: sourceFileName('2026-01-27_Jane, Alex.txt'),
      spaced: sourceFileName(' notes.txt'),
      slash: sourceFileName('2026-01-27_Jane/Alex.txt'),
      backslash: sourceFileName('dir\\notes.txt'),
      dotdot: sourceFileName('..'),
      nul: sourceFileName('bad\u0000.txt'),
      newline: sourceFileName('bad\n.txt'),
      empty: sourceFileName(''),
    },
    expected: {
      colon: '2026-01-27_Jane:Alex.txt',
      comma: '2026-01-27_Jane, Alex.txt',
      spaced: ' notes.txt',
      slash: null,
      backslash: null,
      dotdot: null,
      nul: null,
      newline: null,
      empty: null,
    },
  })
})

test('import route locates, trashes, and restores Desktop transcripts with colons and falls back when a browser mangles the name', async () => {
  const f = await createRouteFixture()
  const attachDir = path.join(f.userDataDir, 'attachments/2026/01/27')
  await mkdir(attachDir, { recursive: true })

  const transcriptText = '00:00:01 Jane Doe: Welcome to the Atlas sync.\n00:05:12 Alex Chen: Reviewing Q1 plans.\n'
  const colonFile = await f.makeFile(f.desktop, '2026-01-27_Jane:Alex.txt', transcriptText)
  // A same-size, same-mtime decoy with different bytes must never match the fallback scan.
  const decoyText = '00:00:01 Jane Doe: Welcome to the Other sync.\n00:05:12 Alex Chen: Reviewing Q2 plans.\n'
  const decoy = await f.makeFile(f.desktop, '2026-01-27_Other.txt', decoyText, colonFile.lastModified)

  const app = f.buildApp(async function* (_job, files) {
    const rel = 'time/2026/W05/01-27/actions/meetings/0930_Zoom_Jane-Alex.md'
    await writeFile(path.join(attachDir, '2026-01-27_Zoom_Jane-Alex.txt'), await readFile(files[0]))
    await writeFile(
      path.join(f.root, rel),
      '---\nsummary: Atlas sync\nattachments:\n  - file: 2026-01-27_Zoom_Jane-Alex.txt\n---\n\n# Atlas sync\n',
    )
    return { ok: true, file: rel }
  })

  // 1. Direct upload carrying the real macOS POSIX colon filename.
  const colonJob = (
    (await (await app.request('/import', { method: 'POST', body: uploadForm([colonFile]) })).json()) as {
      job: ImportJob
    }
  ).job
  await postJson(app, `/import/${colonJob.id}/start`, {
    kind: 'meeting',
    when: '2026-01-27 09:30',
    trashSource: true,
  })
  await readEvents(
    await app.request(`/import/${colonJob.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )
  const colonDone = ((await (await app.request(`/import/${colonJob.id}`)).json()) as { job: ImportJob }).job
  const goneAfterTrash = !(await exists(colonFile.path))
  const trashNames = await readdir(f.trashDir)

  const restoredRes = await postJson(app, `/import/${colonJob.id}/restore-source`, {})
  const backOnDesktop = await exists(colonFile.path)

  // 2. Fallback scan: browser sends a mangled filename (e.g. Finder slash) while disk holds the colon filename.
  const mangledUpload = { ...colonFile, name: '2026-01-27_Jane/Alex.txt' }
  const mangledJob = (
    (await (await app.request('/import', { method: 'POST', body: uploadForm([mangledUpload]) })).json()) as {
      job: ImportJob
    }
  ).job
  await postJson(app, `/import/${mangledJob.id}/start`, {
    kind: 'meeting',
    when: '2026-01-27 09:30',
    trashSource: true,
  })
  await readEvents(
    await app.request(`/import/${mangledJob.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )
  const mangledDone = ((await (await app.request(`/import/${mangledJob.id}`)).json()) as { job: ImportJob }).job

  assert({
    given: 'a Desktop .txt transcript with a colon in its filename, uploaded directly and with a mangled browser name',
    should: 'locate by exact POSIX name or size+mtime+SHA-256 fallback, trash to OS Trash, restore, and spare decoys',
    actual: {
      colonOriginalName: colonJob.file.originalName,
      colonLocatedPath: colonJob.file.source?.path,
      colonTrashed: colonDone.sourceTrash?.trashed.map((item) => [item.name, item.where]),
      goneAfterTrash,
      trashNames,
      restoredStatus: restoredRes.status,
      backOnDesktop,
      mangledLocatedPath: mangledJob.file.source?.path,
      mangledTrashed: mangledDone.sourceTrash?.trashed.map((item) => [item.name, item.where]),
      goneAfterMangled: !(await exists(colonFile.path)),
      decoyIntact: await exists(decoy.path),
    },
    expected: {
      colonOriginalName: '2026-01-27_Jane:Alex.txt',
      colonLocatedPath: path.resolve(colonFile.path),
      colonTrashed: [['2026-01-27_Jane:Alex.txt', 'Desktop']],
      goneAfterTrash: true,
      trashNames: ['2026-01-27_Jane:Alex.txt'],
      restoredStatus: 200,
      backOnDesktop: true,
      mangledLocatedPath: path.resolve(colonFile.path),
      mangledTrashed: [['2026-01-27_Jane:Alex.txt', 'Desktop']],
      goneAfterMangled: true,
      decoyIntact: true,
    },
  })
})

test('source files host excludes notebook DIR_BASE from trashing and refuses broken-symlink or outside-trash restores', async () => {
  const root = await makeTempDir({ prefix: 'sky-import-notebook-guard-' })
  const notebookDir = path.join(root, 'notebook')
  const userDataDir = path.join(root, 'user-data')
  const trashDir = path.join(root, 'trash')
  const outsideDir = path.join(root, 'outside')
  await Promise.all([
    mkdir(path.join(notebookDir, 'library'), { recursive: true }),
    mkdir(userDataDir, { recursive: true }),
    mkdir(trashDir, { recursive: true }),
    mkdir(outsideDir, { recursive: true }),
  ])

  const libraryDir = path.join(notebookDir, 'library')
  const nbFile = path.join(libraryDir, 'reference.jpg')
  await writeFile(nbFile, 'notebook-photo-bytes')
  const nbHash = await sha256File(nbFile)
  const nbInfo = await stat(nbFile)

  const host = createImportSourceFilesHost({
    markdownBaseDir: notebookDir,
    markdownDirs: [libraryDir],
    userDataDir,
    keep: { searchDirs: [libraryDir], spotlight: false },
    trashDir,
  })

  const locatedInNotebook = await host.locate({
    name: 'reference.jpg',
    size: nbInfo.size,
    lastModified: Math.floor(nbInfo.mtimeMs),
    sha256: nbHash,
  })
  const trashNotebookAttempt = await host.trash({
    sourcePath: nbFile,
    name: 'reference.jpg',
    size: nbInfo.size,
    lastModified: Math.floor(nbInfo.mtimeMs),
    sha256: nbHash,
  })

  // Restore must reject a broken symlink at `from` AND reject `to` outside `trashDir`.
  const trashedFile = path.join(trashDir, 'sample.jpg')
  await writeFile(trashedFile, 'trashed-bytes')
  const brokenSymlinkOrigin = path.join(outsideDir, 'broken-origin.jpg')
  await symlink(path.join(outsideDir, 'does-not-exist.jpg'), brokenSymlinkOrigin)
  const outsideFile = path.join(outsideDir, 'not-in-trash.jpg')
  await writeFile(outsideFile, 'outside-bytes')

  const restoreOverBrokenSymlink = await host.restore(brokenSymlinkOrigin, trashedFile)
  const restoreOutsideTrash = await host.restore(path.join(outsideDir, 'dest.jpg'), outsideFile)

  assert({
    given: 'a file inside DIR_BASE (notebook), a broken symlink at restore origin, and a source outside trashDir',
    should: 'never locate or trash notebook files and refuse unsafe restores with moved-on',
    actual: {
      locatedInNotebook: locatedInNotebook.source ?? null,
      trashNotebookOk: trashNotebookAttempt.ok,
      notebookFileIntact: await exists(nbFile),
      restoreOverBrokenSymlink,
      restoreOutsideTrash,
    },
    expected: {
      locatedInNotebook: null,
      trashNotebookOk: false,
      notebookFileIntact: true,
      restoreOverBrokenSymlink: 'moved-on',
      restoreOutsideTrash: 'moved-on',
    },
  })
})
