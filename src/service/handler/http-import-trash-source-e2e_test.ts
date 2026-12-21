import { mkdir, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { Locator } from 'playwright'
import { notesFromDocument } from '#commands/all/notes/lib/fromDocument.ts'
import { loadSkyConfig } from '#shared/config/loader.ts'
import { setConfigValue } from '#shared/config/write.ts'
import { exists } from '#shared/fs/mod.ts'
import dayAttachmentsDir from '#shared/nbfs/dayAttachmentsDir.ts'
import dayFile from '#shared/nbfs/dayFile.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { dispatchFileDrop, runWysiwygE2e, type WysiwygE2eFixture } from './httpWysiwygE2eTestHelpers.ts'
import { readAudio, readDocument, readIMessageAudio, readText, readTranscript } from './import/readback.ts'
import { createImportSourceFilesHost, type ImportSourceFilesHost } from './import/sourceFiles.ts'
import { startArgs } from './import/startArgs.ts'
import type { SettingsRoutesOptions } from './settings/mod.ts'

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

const FILES = {
  'Atlas-brief.pdf': { type: 'application/pdf', text: '%PDF-1.4 Atlas brief document' },
  'meeting-memo.m4a': { type: 'audio/mp4', text: 'synthetic voice memo bytes' },
  'voice-reply.caf': { type: 'audio/x-caf', text: 'caff\u0000\u0001\u0000\u0000synthetic caf clip bytes' },
  'atlas-sync.vtt': { type: 'text/vtt', text: VTT },
  'atlas-review.vtt': { type: 'text/vtt', text: VTT.replace('Morning, everyone.', 'Afternoon, everyone.') },
  // Finder's slash is a colon on disk.
  '2026-01-27_Jane:Alex.txt': {
    type: 'text/plain',
    text: '00:00:01 Jane Doe: Morning.\n00:03:20 Alex Chen: Let us review Atlas.\n',
  },
} as const
type FileName = keyof typeof FILES

interface World extends WysiwygE2eFixture {
  dialog: Locator
  /** The question about originals, asked once */
  card: Locator
  /** The answer in the config file, undefined until one is saved */
  saved: () => boolean | undefined
  /** Save the answer as another day's import would have */
  save: (enabled: boolean) => void
  /** Put a file in a folder and drop it on a day opened afresh */
  drop: (name: FileName, folders?: string[]) => Promise<string[]>
  /** Wait for a started import to finish */
  filed: (name: FileName) => Promise<void>
}

/** A day page whose imports file real notes, with real originals to find in Downloads and on the Desktop. */
async function importWorld(t: Parameters<typeof runWysiwygE2e>[0], run: (world: World) => Promise<void>) {
  let root = ''
  let userData = ''
  let config = ''
  let originals: ImportSourceFilesHost
  const write = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true })
    await writeFile(path.join(root, rel), text)
    return rel
  }
  await runWysiwygE2e(
    t,
    {
      initialMarkdown: DAY_MARKDOWN,
      tempPrefix: 'sky-import-trash-web-',
      file: path.join('time', dayFile(DAY)),
      day: true,
      now: new ZonedDateTime('2026-01-27 10:00', 'America/Chicago'),
      // The import dialog and Settings answer to one config file, as they do in the app.
      settings: (dir) => {
        config = path.join(dir, 'config.jsonc')
        return {
          load: () => ({ config: loadSkyConfig(config), home: dir, path: config, file: null, env: {} }),
          write: async (key, value) => setConfigValue([key], value === 'true', config),
          models: () => [],
          builtinProfiles: () => [],
          providers: () => [],
          voices: () => ({ current: 'marin', groups: { male: [], female: ['marin'] } }),
          editors: async () => [],
          about: async () => ({ version: null, date: null }),
          memoryNotes: async () => 0,
          writeProfile: async () => {},
          deleteProfile: async () => {},
          writeTaskAssignment: async () => {},
          writeToolAssignment: async () => {},
          writeAccountCategory: async () => {},
          reveal: async () => {},
        } satisfies SettingsRoutesOptions
      },
      imports: {
        trashOriginals: {
          read: () => loadSkyConfig(config).trashImportedOriginals,
          write: (enabled) => setConfigValue(['trashImportedOriginals'], enabled, config),
        },
        sourceFiles: {
          locate: (file) => originals.locate(file),
          verifyCopiedAttachments: (docs, hashes) => originals.verifyCopiedAttachments(docs, hashes),
          verifyFiledDocuments: (docs) => originals.verifyFiledDocuments(docs),
          trash: (file) => originals.trash(file),
          restore: (from, to) => originals.restore(from, to),
        },
        audioConversations: {
          list: async () => [],
          get: async () => {
            throw new Error('not used')
          },
        },
        read: async ({ path: filePath, name, size }) => {
          if (name.endsWith('.caf')) return readIMessageAudio(size, 32)
          if (name.endsWith('.m4a')) return readAudio(size, 95)
          if (name.endsWith('.vtt')) return readTranscript(await readFile(filePath, 'utf8'), name)
          if (name.endsWith('.txt')) return readText(await readFile(filePath, 'utf8'), name)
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
                DIR_DAY_ATTACHMENTS: path.join(userData, 'attachments'),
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
          const { name } = job.file
          // A recording filed as a meeting or a message keeps no copy of its audio.
          if (job.readback.source === 'audio' || job.readback.source === 'imessage-audio') {
            const rel = `time/2026/W05/01-27/actions/messages/1000_${name}.md`
            return { ok: true, file: await write(rel, '---\nsummary: Quick voice note\n---\n\nHello.\n') }
          }
          const attached = path.join(userData, 'attachments', dayAttachmentsDir(DAY))
          await mkdir(attached, { recursive: true })
          await writeFile(path.join(attached, name), await readFile(files[0]))
          const rel = `time/2026/W05/01-27/actions/meetings/1000_${name}.md`
          return {
            ok: true,
            file: await write(rel, `---\nsummary: Atlas\nattachments:\n  - file: ${name}\n---\n\n# Atlas\n`),
          }
        },
      },
    },
    async (fixture) => {
      const { page, origin, userDataDir, downloads, trash, errors } = fixture
      userData = userDataDir
      root = path.dirname(userDataDir)
      const desktop = path.join(root, 'Desktop')
      await mkdir(desktop)
      originals = createImportSourceFilesHost({
        markdownBaseDir: root,
        userDataDir,
        keep: { searchDirs: [downloads, desktop], spotlight: false },
        trashDir: trash,
      })
      await page.route('**/day/*/schedule', (route) =>
        route.fulfill({ json: { read: false, errors: [], meetings: [] } }),
      )
      await page.route('**/docs/_api/complete?**', (route) => route.fulfill({ json: { items: [] } }))
      page.on('response', async (response) => {
        if (response.status() >= 500) errors.push(`${new URL(response.url()).pathname}: ${await response.text()}`)
      })
      page.setDefaultTimeout(10000)
      await page.setViewportSize({ width: 1400, height: 1000 })
      const dialog = page.locator('.sky-confirm')
      await run({
        ...fixture,
        dialog,
        card: dialog.getByRole('switch', { name: 'Move imported originals to Trash' }),
        saved: () => loadSkyConfig(config).trashImportedOriginals,
        save: (enabled) => setConfigValue(['trashImportedOriginals'], enabled, config),
        drop: async (name, folders = ['Downloads']) => {
          const { type, text } = FILES[name]
          const lastModified = 1769520000000
          const paths = folders.map((folder) => path.join(root, folder, name))
          for (const file of paths) {
            await writeFile(file, text)
            await utimes(file, lastModified / 1000, lastModified / 1000)
          }
          await page.goto(`${origin}/${DAY}`)
          await page.waitForSelector('.sky-day .sky-col')
          await dispatchFileDrop(page, '.sky-day .sky-col', { name, type, text, lastModified })
          await dialog.getByRole('button', { name: 'Cancel', exact: true }).waitFor()
          await dialog.getByText(/^Uploading/).waitFor({ state: 'detached' })
          return paths
        },
        filed: async (name) => {
          await page.waitForFunction(async (name) => {
            const response = await fetch('/import')
            const { imports } = (await response.json()) as {
              imports: Array<{ file: { name: string; originalName?: string }; state: string }>
            }
            return imports.some((item) => (item.file.originalName ?? item.file.name) === name && item.state === 'done')
          }, name)
        },
      })
    },
  )
}

test(
  {
    name: 'the first import asks whether originals go to Trash, and a cancelled one leaves it unasked',
    timeout: 45000,
  },
  async (t) => {
    await importWorld(t, async ({ page, origin, downloads, errors, dialog, card, saved, drop }) => {
      const copied = dialog.getByText(/^Sky moves the Downloads copy to Trash after it’s saved in your notebook/)
      const notCopied = dialog.getByText(/after importing \(audio isn’t kept in attachments/)
      const cancel = async () => {
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
        await dialog.waitFor({ state: 'detached' })
      }

      const [pdf] = await drop('Atlas-brief.pdf')
      await copied.waitFor()
      const forDocument = await card.isChecked()
      await cancel()

      const [memo] = await drop('meeting-memo.m4a')
      await dialog.getByText('Import meeting', { exact: true }).first().waitFor()
      await notCopied.waitFor()
      const forMeeting = await card.isChecked()
      await dialog.getByRole('button', { name: 'Journal', exact: true }).click()
      await copied.waitFor()
      await card.click()
      await dialog.getByRole('button', { name: 'Meeting', exact: true }).click()
      await notCopied.waitFor()
      const afterSwitchingBack = await card.isChecked()
      await cancel()

      const [clip] = await drop('voice-reply.caf')
      await notCopied.waitFor()
      const forClip = await card.isChecked()
      await cancel()

      // A file already kept in the day has no original to move, though the same bytes sit in Downloads.
      await writeFile(path.join(downloads, 'kept-brief.pdf'), '%PDF-1.4 already kept attachment')
      await page.request.put(`${origin}/day/${DAY}/files?name=kept-brief.pdf`, {
        data: '%PDF-1.4 already kept attachment',
        headers: { 'Content-Type': 'application/pdf' },
      })
      await page.goto(`${origin}/${DAY}/files`)
      await page.getByRole('button', { name: 'Create note', exact: true }).click()
      await dialog.getByText('Capture document', { exact: true }).waitFor()
      const forKeptFile = await card.count()
      await cancel()

      assert({
        given: 'a document, a voice memo as a meeting and as a journal, an audio clip and a file already in the day',
        should: 'ask with the switch on, say what happens to that kind of file, and keep a hand-made choice',
        actual: { forDocument, forMeeting, afterSwitchingBack, forClip, forKeptFile },
        expected: { forDocument: true, forMeeting: true, afterSwitchingBack: false, forClip: true, forKeptFile: 0 },
      })
      assert({
        given: 'every one of them cancelled',
        should: 'save no answer and leave the originals where they were',
        actual: [saved(), await Promise.all([pdf, memo, clip].map((file) => exists(file))), errors],
        expected: [undefined, [true, true, true], []],
      })
    })
  },
)

test(
  { name: 'a yes is saved with the first import and holds for the next ones, until Settings says no', timeout: 45000 },
  async (t) => {
    await importWorld(t, async ({ page, origin, trash, errors, dialog, card, saved, drop, filed }) => {
      const [pdf] = await drop('Atlas-brief.pdf')
      await card.waitFor()
      await dialog.getByRole('button', { name: 'Add to day', exact: true }).click()
      await dialog.getByText('Moved “Atlas-brief.pdf” from Downloads to Trash.').waitFor()
      const first = [await exists(pdf), (await readdir(trash)).includes('Atlas-brief.pdf'), saved()]
      await dialog.getByRole('button', { name: 'Put back', exact: true }).click()
      await dialog.getByText('Put “Atlas-brief.pdf” back in Downloads.').waitFor()
      assert({
        given: 'a document imported with the switch left on',
        should: 'move the original to Trash, save the yes, and put the file back when asked',
        actual: [...first, await exists(pdf)],
        expected: [false, true, true, true],
      })

      const later: Array<{ name: FileName; button: string; ready?: () => Promise<void> }> = [
        { name: 'meeting-memo.m4a', button: 'Import meeting' },
        {
          name: 'voice-reply.caf',
          button: 'Import conversation',
          ready: async () => {
            await dialog.getByRole('combobox', { name: "Who's speaking in voice-reply.caf?" }).fill('Jane Doe')
            await dialog.getByRole('combobox', { name: 'Who is it to?', exact: true }).fill('Alex Chen')
          },
        },
        { name: '2026-01-27_Jane:Alex.txt', button: 'Import meeting' },
      ]
      for (const { name, button, ready } of later) {
        const [original] = await drop(name)
        await dialog.getByRole('button', { name: button, exact: true }).waitFor()
        const asked = await card.count()
        await ready?.()
        await dialog.getByRole('button', { name: button, exact: true }).click()
        await dialog.waitFor({ state: 'detached' })
        await page.getByText(`Moved “${name}” from Downloads to Trash.`).waitFor()
        const gone = [await exists(original), (await readdir(trash)).includes(name)]
        await page.getByRole('button', { name: 'Put back', exact: true }).click()
        await page.getByText(`Put “${name}” back in Downloads.`).waitFor()
        assert({
          given: `${name} after the yes`,
          should: 'ask nothing, still move the original to Trash, and still offer to put it back',
          actual: [asked, ...gone, await exists(original)],
          expected: [0, false, true, true],
        })
      }

      await page.goto(`${origin}/settings/notebook/files-folders`)
      const setting = page.getByRole('radiogroup', { name: 'Move imported originals to Trash' })
      const shown = await setting.getByRole('radio', { name: 'On', exact: true }).isChecked()
      await Promise.all([
        page.waitForResponse((response) => response.url().endsWith('/settings/_api/set') && response.ok()),
        setting.getByText('Off', { exact: true }).click(),
      ])
      const [kept] = await drop('atlas-sync.vtt')
      await dialog.getByRole('button', { name: 'Import meeting', exact: true }).waitFor()
      const askedAfterOff = await card.count()
      await dialog.getByRole('button', { name: 'Import meeting', exact: true }).click()
      await filed('atlas-sync.vtt')
      assert({
        given: 'the setting, turned off after that',
        should: 'show the saved yes, then leave originals alone without asking',
        actual: [shown, saved(), askedAfterOff, await exists(kept), errors],
        expected: [true, false, 0, true, []],
      })
    })
  },
)

test({ name: 'a no on the first import keeps its original and every one after it', timeout: 45000 }, async (t) => {
  await importWorld(t, async ({ dialog, card, errors, saved, drop, filed }) => {
    const [first] = await drop('atlas-sync.vtt')
    await card.click()
    await dialog.getByRole('button', { name: 'Import meeting', exact: true }).click()
    await filed('atlas-sync.vtt')
    const answer = saved()
    const [second] = await drop('meeting-memo.m4a')
    await dialog.getByRole('button', { name: 'Import meeting', exact: true }).waitFor()
    const asked = await card.count()
    await dialog.getByRole('button', { name: 'Import meeting', exact: true }).click()
    await filed('meeting-memo.m4a')
    assert({
      given: 'the switch turned off for the first import',
      should: 'save the no, ask nothing the next time, and leave both originals in Downloads',
      actual: [answer, asked, await exists(first), await exists(second), errors],
      expected: [false, 0, true, true, []],
    })
  })
})

test({ name: 'identical copies ask which one goes to Trash, and only that one goes', timeout: 45000 }, async (t) => {
  await importWorld(t, async ({ page, dialog, card, errors, saved, save, drop, filed }) => {
    const both = ['Downloads', 'Desktop']
    const chooser = dialog.getByRole('group', { name: 'Duplicate original copies' })
    const start = dialog.getByRole('button', { name: 'Import meeting', exact: true })

    const picked = await drop('atlas-sync.vtt', both)
    await chooser.waitFor()
    const askedTwice = await card.count()
    await start.click()
    const refused = await dialog.getByRole('alert').innerText()
    await chooser.getByRole('button', { name: /^Trash Desktop copy/ }).click()
    const refusalLeft = await dialog.getByRole('alert').count()
    await start.click()
    await page.getByText('Moved “atlas-sync.vtt” from Desktop to Trash.').waitFor()
    assert({
      given: 'the same file in Downloads and on the Desktop, before anyone was asked about originals',
      should: 'ask only which copy goes, wait for the answer, and move that one, without taking it for a lasting yes',
      actual: [askedTwice, refused, refusalLeft, await Promise.all(picked.map((file) => exists(file))), saved()],
      expected: [0, 'Choose which original copy to move to Trash, or keep all copies.', 0, [true, false], undefined],
    })

    save(true)
    const keptBoth = await drop('atlas-review.vtt', both)
    await chooser.getByRole('button', { name: /^Keep all copies/ }).click()
    await start.click()
    await filed('atlas-review.vtt')
    save(false)
    await drop('meeting-memo.m4a', both)
    await start.waitFor()
    assert({
      given: 'a saved yes with all copies kept, then a saved no',
      should: 'still ask under the yes and leave both copies, and ask nothing under the no',
      actual: [await Promise.all(keptBoth.map((file) => exists(file))), await chooser.count(), errors],
      expected: [[true, true], 0, []],
    })
  })
})
