import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Hono } from 'hono'
import type { PictureSize } from '#lib/made/reference/pictures.ts'
import type { ReferenceView } from '#lib/made/reference/view.ts'
import { madeContentType } from '../mod.ts'

type Refused = { refused: string }
type Named = { id: string; title: string }

export interface ReferenceRoutesOptions {
  /** Every reference file, the one kept or used last first */
  list: () => Promise<ReferenceView[]>
  /** Keep a thing from Sky Made, or a note. `undo` takes it off again; null when it was kept already. */
  keep: (what: { made: string } | { note: string }) => Promise<{ id: string; undo: string | null } | Refused>
  /** Copy files from this computer into the media folder and keep them */
  addFiles: (files: File[]) => Promise<{ added: Named[]; already: Named[]; undo: string | null } | Refused>
  /** Put one under another subject, or under none; false when there is no such file */
  move: (id: string, subject: string) => Promise<boolean>
  /** Take one off the page. A copy Sky made of it goes to the Trash. Null when there is no such file. */
  remove: (id: string) => Promise<{ undo: string; trashed: number } | null>
  /** Take the last change back: all of it, some of it, or nothing when it is too late */
  undo: (token: string) => Promise<'ok' | 'partly' | 'nothing'>
  /** One of its files on this Mac, by its position among them */
  file: (id: string, index: number) => Promise<string | null>
  /** Show its file in the Finder; false when the file is gone */
  reveal: (id: string) => Promise<boolean>
  /** A drawn page, as a JPEG on disk; page 0 is a cover of its own */
  picture: (id: string, version: string, page: number, size: PictureSize) => Promise<string | null>
}

/** The most files taken at once: a folder dropped by mistake is not copied whole. */
const MOST_FILES = 30

/** The reference files' routes, mounted at `/made/reference-files/_api`. */
export function createReferenceRoutes(options: ReferenceRoutesOptions): Hono {
  const app = new Hono()

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    if (c.req.method !== 'POST') return next()
    const origin = c.req.header('origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('sec-fetch-site') === 'cross-site')
      return c.json({ message: 'Open Reference Files in Sky to do this.' }, 403)
    return next()
  })

  app.onError((error, c) => c.json({ message: error.message || 'Sky could not do that with Reference Files.' }, 500))

  app.get('/list', async (c) => c.json({ items: await options.list() }))

  app.post('/keep', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { made?: unknown; note?: unknown } | null
    const what =
      typeof body?.made === 'string' ? { made: body.made } : typeof body?.note === 'string' ? { note: body.note } : null
    if (!what) return c.json({ message: 'Say what to keep.' }, 400)
    const kept = await options.keep(what)
    return 'refused' in kept ? c.json({ message: kept.refused }, 409) : c.json(kept)
  })

  app.post('/files', async (c) => {
    const files = (await c.req.formData().catch(() => null))?.getAll('files').filter((each) => each instanceof File)
    if (!files?.length) return c.json({ message: 'Choose a file to add.' }, 400)
    if (files.length > MOST_FILES) return c.json({ message: `Add up to ${MOST_FILES} files at a time.` }, 400)
    const added = await options.addFiles(files)
    return 'refused' in added ? c.json({ message: added.refused }, 400) : c.json(added)
  })

  app.post('/subject/:id', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { subject?: unknown } | null
    if (typeof body?.subject !== 'string') return c.json({ message: 'Name a subject.' }, 400)
    return (await options.move(c.req.param('id'), body.subject)) ? c.json({ moved: true }) : c.json(GONE, 404)
  })

  // Removing one never destroys it: a copy goes to the Trash, and the answer's `undo` puts it back.
  app.post('/remove/:id', async (c) => {
    const removed = await options.remove(c.req.param('id'))
    return removed ? c.json(removed) : c.json(GONE, 404)
  })

  app.post('/undo/:token', async (c) => {
    const undone = await options.undo(c.req.param('token'))
    if (undone === 'nothing')
      return c.json({ message: 'It is too late to undo that here. Anything Sky moved is still in the Trash.' }, 404)
    return c.json({ restored: undone === 'ok' ? 'all' : 'some' })
  })

  app.post('/reveal/:id', async (c) =>
    (await options.reveal(c.req.param('id')))
      ? c.json({ revealed: true })
      : c.json({ message: 'That file has been moved or deleted, so there is nothing to show in the Finder.' }, 404),
  )

  app.get('/file/:id', async (c) => {
    const index = Number(c.req.query('n') ?? '0')
    const file = Number.isInteger(index) && index >= 0 ? await options.file(c.req.param('id'), index) : null
    if (!file) return c.json({ message: 'That file has been moved or deleted.' }, 404)
    const type = madeContentType(file)
    return c.body(await readFile(file), 200, {
      'content-type': type ?? 'application/octet-stream',
      // Only what a browser shows as a picture or a page opens in it. Anything else is saved.
      'content-disposition': `${type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`,
      'x-content-type-options': 'nosniff',
      ...(type === 'image/svg+xml' ? { 'content-security-policy': 'sandbox' } : {}),
    })
  })

  // A picture's address names what the file was at when it was drawn, so it never goes stale.
  app.get('/pictures/:id/:version/:name', async (c) => {
    const name = /^(cover|\d{1,3})-(small|large)\.jpg$/.exec(c.req.param('name'))
    const page = name?.[1] === 'cover' ? 0 : Number(name?.[1])
    const file =
      name && (await options.picture(c.req.param('id'), c.req.param('version'), page, name[2] as PictureSize))
    if (!file) return c.json({ message: 'Sky has no picture of this.' }, 404)
    return c.body(await readFile(file), 200, {
      'content-type': 'image/jpeg',
      'cache-control': 'private, max-age=31536000, immutable',
    })
  })

  return app
}

const GONE = { message: 'That is no longer in Reference Files.' }
