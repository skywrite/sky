import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { missing } from '#lib/jobs/files.ts'
import { imageCreationStamp } from '#lib/notebook/imageName.ts'
import { slugify } from '#lib/string/mod.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { defaultTrashDir, trashFile } from '../attachments/keep.ts'
import { CollectionError } from './catalog.ts'
import { supported } from './extraction.ts'
import { must, type Setup } from './store.ts'

// This is an explicit Library import. Never look for or move the original on the owner's computer.
export async function copyProjectFile(options: Setup, file: File) {
  const library = path.resolve(options.base, 'library')
  const store = must(options.store, 'Connect your notebook before importing documents.')
  must(
    options.roots.some((root) => path.resolve(root) === library),
    'Library is unavailable. Choose a document from your notebook instead.',
  )
  must(
    supported.test(file.name) && !/\.(vtt|srt)$/i.test(file.name) && file.size > 0 && file.size <= 16 * 1024 * 1024,
    'Choose a nonempty PDF, Word, Excel, CSV, Markdown or text file up to 16 MB.',
  )
  const suffix = path.extname(file.name).toLowerCase()
  const title =
    path
      .basename(file.name, path.extname(file.name))
      .replace(/[\r\n]/g, ' ')
      .trim()
      .slice(0, 150) || 'Project document'
  const stamp = imageCreationStamp()
  const stem = stamp + '_' + (slugify(title, { preserveCase: true }).slice(0, 54) || 'Document')
  const files = path.resolve(options.data, 'files', 'library')
  await mkdir(library, { recursive: true })
  must(
    (await realpath(library)) === path.join(await realpath(options.base), 'library'),
    'Library must be a regular notebook folder.',
  )
  const text = /^\.(md|txt)$/i.test(suffix)
  const bytes = Buffer.from(await file.arrayBuffer())
  let body = ''
  if (text) {
    try {
      body = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw new CollectionError('Could not read “' + title + '”. Save it as UTF-8 and retry.')
    }
  }
  if (!text) {
    await mkdir(files, { recursive: true })
    must(
      (await realpath(files)) === path.join(await realpath(options.data), 'files', 'library'),
      'Use a regular Library attachments folder.',
    )
  }
  for (let n = 1; n <= 1000; n++) {
    const key = stem + (n === 1 ? '' : '-' + n)
    const original = key + suffix
    const record = path.join(library, key + '.md')
    const attachment = path.join(files, original)
    // A Markdown file and a PDF with the same title can share a creation second.
    if (
      !text &&
      (await lstat(record).catch((e) => {
        if (!missing(e)) throw e
      }))
    )
      continue
    const note = new Document(
      { title, created: stamp.slice(0, 10), ...(!text && { attachments: [{ file: original }] }) },
      body,
    ).toMarkdown()
    let copied = false
    try {
      if (!text) {
        await writeFile(attachment, bytes, { flag: 'wx', mode: 0o600 })
        copied = true
      }
      await writeFile(record, note, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (copied) await trashFile(attachment, options.trashDir ?? defaultTrashDir(options.data))
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw new CollectionError('Could not copy “' + title + '”. Check Library and retry. The original is unchanged.')
    }
    store.set(record, note)
    return { id: 'library/' + key + '.md', title }
  }
  throw new CollectionError('Choose a different filename and retry.')
}
