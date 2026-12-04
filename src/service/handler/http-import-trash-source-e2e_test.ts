import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { notesFromDocument } from '#commands/all/notes/lib/fromDocument.ts'
import { exists } from '#shared/fs/mod.ts'
import dayAttachmentsDir from '#shared/nbfs/dayAttachmentsDir.ts'
import dayFile from '#shared/nbfs/dayFile.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { dispatchFileDrop, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'
import { readAudio, readDocument, readTranscript } from './import/readback.ts'
import { startArgs } from './import/startArgs.ts'

const DAY = new PlainDate('2026-01-27')
const DAY_MARKDOWN = `---
created: 2026-01-27 07:00
---
# **2026-01-27**

## Professional Complete
`

const VTT = `WEBVTT

1
00:00:01.000 --> 00:00:04.000
Jane Doe: Morning, everyone.

2
00:00:04.500 --> 00:12:30.000
Alex Chen: Ready to review the Atlas plan.
`

test(
  {
    name: 'import dialog defaults Trash on for copied sources, hides it for non-copied kinds, respects opt-out, and puts back',
    timeout: 60000,
  },
  async (t) => {
    let root = ''
    let userData = ''
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: DAY_MARKDOWN,
        tempPrefix: 'sky-import-trash-web-',
        file: path.join('time', dayFile(DAY)),
        day: true,
        now: new ZonedDateTime('2026-01-27 10:00', 'America/Chicago'),
        imports: {
          openJournals: async () => {},
          read: async ({ path: filePath, name, size }) => {
            if (name.endsWith('.pdf')) return readDocument(name)
            if (name.endsWith('.m4a')) return readAudio(size, 95)
            if (name.endsWith('.vtt')) return readTranscript(await readFile(filePath, 'utf8'), name)
            return readDocument(name)
          },
          suggestWhen: () => '2026-01-27 10:00',
          captureWhen: () => '2026-01-27 10:00',
          listen: async () => ({
            kind: 'meeting',
            opening: 'Quick update from this morning…',
            guess: 'Sounds like a meeting recap.',
          }),
          run: async function* (job, files, signal) {
            const attachDir = path.join(userData, 'attachments', dayAttachmentsDir(DAY))
            await mkdir(attachDir, { recursive: true })
            if (job.readback.source === 'document') {
              const start = startArgs({ ...job, source: job.readback.source }, job.fields!, files)
              const result = await notesFromDocument({
                source: String(start.args.fromFile),
                summary: String(start.args.summary),
                body: String(start.args.body),
                tags: start.args.tags as string | undefined,
                when: String(start.args.workWhen),
                category: String(start.args.category),
                run: job.id,
                signal,
                config: {
                  DIR_BASE: root,
                  DIR_TIME: path.join(root, 'time'),
                  DIR_ATTACHMENTS: path.join(userData, 'attachments'),
                  DIR_USER_DATA: userData,
                  DIR_STATE: path.join(root, 'state'),
                },
                stage: () => {},
                summarize: async () => '# Summary\n\nKey highlights from Atlas brief.',
                enrich: async () => ({}),
              })
              const file = result.data ? path.relative(root, result.data.filePath) : null
              return result.ok ? { ok: true, file } : { ok: false, file, message: result.message! }
            }
            if (job.fields?.kind === 'journal') {
              const rel = 'time/2026/W05/01-27/journal/Reflection_Morning.md'
              const docPath = path.join(root, rel)
              await mkdir(path.dirname(docPath), { recursive: true })
              await writeFile(path.join(attachDir, '2026-01-27_Morning.m4a'), await readFile(files[0]))
              await writeFile(
                docPath,
                '---\nsummary: Morning\nattachments:\n  - file: 2026-01-27_Morning.m4a\n---\n\n# Morning\n',
              )
              return { ok: true, file: rel, files: [rel] }
            }
            const rel = 'time/2026/W05/01-27/actions/meetings/1000_Zoom_Atlas.md'
            const docPath = path.join(root, rel)
            await mkdir(path.dirname(docPath), { recursive: true })
            await writeFile(path.join(attachDir, '2026-01-27_Zoom_Atlas.vtt'), await readFile(files[0]))
            await writeFile(
              docPath,
              '---\nsummary: Atlas\nattachments:\n  - file: 2026-01-27_Zoom_Atlas.vtt\n---\n\n# Atlas\n',
            )
            return { ok: true, file: rel }
          },
        },
      },
      async ({ page, origin, userDataDir, downloads, trash, errors }) => {
        userData = userDataDir
        root = path.dirname(userDataDir)
        await page.route('**/day/*/schedule', (route) =>
          route.fulfill({ json: { read: false, errors: [], meetings: [] } }),
        )
        await page.route('**/docs/_api/complete?kind=tags&**', (route) => route.fulfill({ json: { items: [] } }))
        page.on('response', async (response) => {
          if (response.status() >= 500) errors.push(`${new URL(response.url()).pathname}: ${await response.text()}`)
        })

        // Seed synthetic source files in the isolated Downloads folder.
        const pdfText = '%PDF-1.4 Atlas brief document'
        const pdfPath = path.join(downloads, 'Atlas-brief.pdf')
        await writeFile(pdfPath, pdfText)
        const pdfMtime = Math.floor((await stat(pdfPath)).mtimeMs)

        const audioText = 'synthetic voice memo bytes'
        const audioPath = path.join(downloads, 'morning-memo.m4a')
        await writeFile(audioPath, audioText)
        const audioMtime = Math.floor((await stat(audioPath)).mtimeMs)

        const vttPath = path.join(downloads, 'atlas-sync.vtt')
        await writeFile(vttPath, VTT)
        const vttMtime = Math.floor((await stat(vttPath)).mtimeMs)

        await page.setViewportSize({ width: 1400, height: 1000 })
        await page.goto(`${origin}/${DAY}`)
        await page.waitForSelector('.sky-day .sky-col')

        // 1. PDF dropped from Downloads: checkbox appears checked by default, trashes after copying, Put back restores.
        await dispatchFileDrop(page, '.sky-day .sky-col', {
          name: 'Atlas-brief.pdf',
          type: 'application/pdf',
          text: pdfText,
          lastModified: pdfMtime,
        })
        const dialog = page.locator('.sky-confirm')
        await dialog.getByText('Capture document', { exact: true }).waitFor()
        const pdfCheckbox = dialog.getByRole('checkbox', { name: /Move original file to Trash after copying/ })
        await pdfCheckbox.waitFor()
        const pdfDefaultChecked = await pdfCheckbox.isChecked()
        const pdfMentionsDownloads = await dialog.getByText(/From Downloads/).isVisible()

        await dialog.getByRole('button', { name: 'Add to day', exact: true }).click()
        await dialog.getByText('Summary ready', { exact: true }).waitFor()
        await dialog.getByText('Moved “Atlas-brief.pdf” from Downloads to Trash.').waitFor()
        const pdfGoneAfterImport = !(await exists(pdfPath))
        const pdfInTrash = (await readdir(trash)).includes('Atlas-brief.pdf')

        await dialog.getByRole('button', { name: 'Put back', exact: true }).click()
        await dialog.getByText('Put “Atlas-brief.pdf” back in Downloads.').waitFor()
        const pdfRestored = await exists(pdfPath)
        await dialog.getByRole('button', { name: 'Close', exact: true }).click()
        await dialog.waitFor({ state: 'detached' })

        // 2. Voice memo dropped from Downloads: hidden on Meeting, appears checked on Journal, and trashes on Start.
        await dispatchFileDrop(page, '.sky-day .sky-col', {
          name: 'morning-memo.m4a',
          type: 'audio/mp4',
          text: audioText,
          lastModified: audioMtime,
        })
        await dialog.getByText('New meeting from a voice memo', { exact: true }).waitFor()
        const checkboxOnMeeting = await dialog
          .getByRole('checkbox', { name: /Move original file to Trash after copying/ })
          .count()
        await dialog.getByRole('button', { name: 'Journal', exact: true }).click()
        const journalCheckbox = dialog.getByRole('checkbox', { name: /Move original file to Trash after copying/ })
        await journalCheckbox.waitFor()
        const checkedOnJournal = await journalCheckbox.isChecked()
        // Uncheck, toggle to Meeting and back to Journal: manual choice persists.
        await journalCheckbox.uncheck()
        await dialog.getByRole('button', { name: 'Meeting', exact: true }).click()
        await dialog.getByRole('button', { name: 'Journal', exact: true }).click()
        const stayedUnchecked = !(await journalCheckbox.isChecked())
        await journalCheckbox.check()
        await dialog.getByRole('button', { name: 'Start', exact: true }).click()
        await dialog.waitFor({ state: 'detached' })
        // Start opens the import page; verify SourceTrashNotice appears there once the journal finishes.
        await page.getByText('Moved “morning-memo.m4a” from Downloads to Trash.').waitFor({ timeout: 10000 })
        const journalPutBackVisible = await page.getByRole('button', { name: 'Put back', exact: true }).isVisible()
        const audioGoneAfterJournal = !(await exists(audioPath))
        const audioInTrash = (await readdir(trash)).includes('morning-memo.m4a')

        // 3. Meeting transcript dropped from Downloads: user unchecks Trash -> original stays in Downloads.
        await page.goto(`${origin}/${DAY}`)
        await page.waitForSelector('.sky-day .sky-col')
        await dispatchFileDrop(page, '.sky-day .sky-col', {
          name: 'atlas-sync.vtt',
          type: 'text/vtt',
          text: VTT,
          lastModified: vttMtime,
        })
        await dialog.getByText('New meeting from a transcript', { exact: true }).waitFor()
        const vttCheckbox = dialog.getByRole('checkbox', { name: /Move original file to Trash after copying/ })
        await vttCheckbox.waitFor()
        const vttDefaultChecked = await vttCheckbox.isChecked()
        await vttCheckbox.uncheck()
        await dialog.getByRole('button', { name: 'Start', exact: true }).click()
        await dialog.waitFor({ state: 'detached' })
        await page.waitForFunction(
          async () => {
            const response = await fetch('/import')
            const body = (await response.json()) as { imports: Array<{ file: { name: string }; state: string }> }
            return body.imports.some((item) => item.file.name === 'atlas-sync.vtt' && item.state === 'done')
          },
          undefined,
          { timeout: 10000 },
        )
        const vttKeptInDownloads = await exists(vttPath)

        // 4. "Create note" on an existing attachment from the day's Files page never offers to trash Downloads.
        const keptText = '%PDF-1.4 already kept attachment'
        await writeFile(path.join(downloads, 'kept-brief.pdf'), keptText)
        const kept = await page.request.put(`${origin}/day/${DAY}/files?name=kept-brief.pdf`, {
          data: keptText,
          headers: { 'Content-Type': 'application/pdf' },
        })
        assert({ given: 'a kept PDF', should: 'save it to the day', actual: kept.ok(), expected: true })
        await page.goto(`${origin}/${DAY}/files`)
        await page.getByText('kept-brief.pdf', { exact: true }).waitFor()
        await page.getByRole('button', { name: 'Create note', exact: true }).click()
        await dialog.getByText('Capture document', { exact: true }).waitFor()
        const checkboxOnExistingAttachment = await dialog
          .getByRole('checkbox', { name: /Move original file to Trash after copying/ })
          .count()
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()

        assert({
          given: 'a PDF, voice memo, meeting transcript, and existing day attachment imported through the web dialog',
          should:
            'default Trash on only when copied from disk, restore on Put back, honor opt-out, and skip existing attachments',
          actual: {
            pdfDefaultChecked,
            pdfMentionsDownloads,
            pdfGoneAfterImport,
            pdfInTrash,
            pdfRestored,
            checkboxOnMeeting,
            checkedOnJournal,
            stayedUnchecked,
            journalPutBackVisible,
            audioGoneAfterJournal,
            audioInTrash,
            vttDefaultChecked,
            vttKeptInDownloads,
            checkboxOnExistingAttachment,
            errors,
          },
          expected: {
            pdfDefaultChecked: true,
            pdfMentionsDownloads: true,
            pdfGoneAfterImport: true,
            pdfInTrash: true,
            pdfRestored: true,
            checkboxOnMeeting: 0,
            checkedOnJournal: true,
            stayedUnchecked: true,
            journalPutBackVisible: true,
            audioGoneAfterJournal: true,
            audioInTrash: true,
            vttDefaultChecked: true,
            vttKeptInDownloads: true,
            checkboxOnExistingAttachment: 0,
            errors: [],
          },
        })
      },
    )
  },
)
