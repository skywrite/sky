import { mkdir, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Hono } from 'hono'
import { sha256File } from '#lib/notebook/attachments.ts'
import { exists, makeTempDir } from '#shared/fs/mod.ts'
import { assert, test } from '#test'
import { copiesToDayAttachments } from './copiesAttachment.ts'
import { createImportRoutes, type ImportEvent, type ImportJob, type ImportRoutesOptions } from './mod.ts'
import { readAudio, readDocument, readSrt, readTranscript, readVideo } from './readback.ts'
import { createImportSourceFilesHost } from './sourceFiles.ts'

test('copiesToDayAttachments matches every import door that retains a copy in day attachments', () => {
  const matrix: [
    Parameters<typeof copiesToDayAttachments>[0],
    Parameters<typeof copiesToDayAttachments>[1],
    boolean,
  ][] = [
    ['document', 'note', true],
    ['video', 'video', true],
    ['video', 'journal', true],
    ['audio', 'journal', true],
    ['audio', 'meeting', false],
    ['audio', 'note', false],
    ['audio', 'message', false],
    ['audio', 'event', false],
    ['transcript', 'meeting', true],
    ['transcript', 'video', true],
    ['transcript', 'journal', true],
    ['srt', 'video', true],
    ['text', 'meeting', true],
    ['text', 'message', true],
    ['text', 'video', true],
    ['image', 'message', true],
    ['image', 'note', true],
    ['imessage-audio', 'message', false],
    ['selection', 'meeting', false],
    ['selection', 'message', false],
  ]
  assert({
    given: 'every import source and kind pair',
    should: 'return true only when the command copies the file into day attachments',
    actual: matrix.map(([source, kind]) => copiesToDayAttachments(source, kind)),
    expected: matrix.map(([, , expected]) => expected),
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
    mkdir(path.join(root, 'time/2026/W05/01-27/actions/notes'), { recursive: true }),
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
          if (name.endsWith('.srt')) return readSrt(await readFile(filePath, 'utf8'), name)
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

test('import route never trashes non-copied kinds, unverified copies, opt-outs, failures, or existing attachments', async () => {
  const f = await createRouteFixture()
  const audio = await f.makeFile(f.downloads, 'memo.m4a', 'synthetic voice memo audio')
  const transcript = await f.makeFile(f.downloads, 'unverified.vtt', VTT)
  const optOut = await f.makeFile(f.downloads, 'keep-me.vtt', VTT)
  const failing = await f.makeFile(f.downloads, 'fail-first.vtt', VTT)
  const attachDir = path.join(f.userDataDir, 'attachments/2026/01/27')
  await mkdir(attachDir, { recursive: true })

  let failAttempts = 0
  const app = f.buildApp(async function* (job, files) {
    if (job.file.name === 'memo.m4a') {
      const rel = 'time/2026/W05/01-27/actions/meetings/0930_Memo.md'
      await writeFile(path.join(f.root, rel), '---\nsummary: Memo\n---\n\n# Memo\n')
      return { ok: true, file: rel }
    }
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

  // 1. Voice memo as meeting (does NOT copy to attachments): ignore trashSource: true.
  const memoJob = (
    (await (await app.request('/import', { method: 'POST', body: uploadForm([audio]) })).json()) as {
      job: ImportJob
    }
  ).job
  await postJson(app, `/import/${memoJob.id}/start`, {
    kind: 'meeting',
    when: '2026-01-27 09:30',
    trashSource: true,
  })
  await readEvents(
    await app.request(`/import/${memoJob.id}/events`),
    (event) => event.type === 'state' && event.state === 'done',
  )

  // 2. Unverified copy: import succeeds, original is untouched, failure is reported clearly.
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

  // 3. Explicit opt-out (`trashSource: false`): original stays in Downloads.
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

  // 4. Failed run before filing leaves original untouched; retry then trashes it.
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

  // 5. Existing attachment flag (`existing: '1'`) never locates Downloads copies.
  const existingJob = (
    (await (
      await app.request('/import', { method: 'POST', body: uploadForm([optOut], { existing: '1' }) })
    ).json()) as { job: ImportJob }
  ).job

  assert({
    given:
      'audio-as-meeting, unverified attachment copy, trashSource:false, failure-then-retry, and existing attachment',
    should: 'leave originals untouched unless copied and opted in, then trash cleanly after retry succeeds',
    actual: {
      audioStillExists: await exists(audio.path),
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
      audioStillExists: true,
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
