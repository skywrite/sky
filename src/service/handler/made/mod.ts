import { readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import type { MadeReportView } from '#lib/made/report.ts'

export interface MadeRoutesOptions {
  /** What Sky has made, newest first, with what it is making now and what stopped */
  report: () => Promise<MadeReportView>
  /** A made thing's file on this Mac, by its position among the thing's files; null when there is none to show */
  file: (id: string, index: number) => Promise<string | null>
  /** The made thing a tool call recorded, by its id; null when Sky has no record of one */
  ofCall: (call: string) => Promise<string | null>
  /** A picture of a made PDF's first page, as a PNG on disk; null when there is none */
  preview: (id: string) => Promise<string | null>
  /** Show a made thing's file in the Finder; false when the file is gone */
  reveal: (id: string) => Promise<boolean>
  /** Take a stopped make off the list; false when it was not there */
  dismiss: (id: string) => boolean
  /** Put a copy of a made thing's files on the Desktop; the names the copies carry, or null when no file is left */
  copy: (id: string) => Promise<string[] | null>
  /**
   * Take a made thing off the list and move its files on this Mac to the Trash. `undo` puts it
   * back for a while. Null when the list has no such thing.
   */
  remove: (id: string) => Promise<{ undo: string; trashed: number } | null>
  /** Put back what a delete took: all of it, some of it, or nothing when it is too late */
  undo: (token: string) => Promise<'ok' | 'partly' | 'nothing'>
}

/** What the page shows or plays in place: pictures, PDFs and sound. Anything else a tool saved is opened from the Finder. */
const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
}

export function madeContentType(file: string): string | undefined {
  return CONTENT_TYPES[path.extname(file).toLowerCase()]
}

/**
 * Sky Made's routes, mounted at `/made/_api`. The page reads the list, shows a made thing's file,
 * and asks the Mac to reveal it; the files themselves are never moved or changed from here.
 */
export function createMadeRoutes(options: MadeRoutesOptions): Hono {
  const app = new Hono()

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    if (c.req.method !== 'POST') return next()
    const origin = c.req.header('origin')
    if ((origin && origin !== new URL(c.req.url).origin) || c.req.header('sec-fetch-site') === 'cross-site')
      return c.json({ message: 'Open Sky Made in Sky to do this.' }, 403)
    return next()
  })

  app.onError((error, c) => c.json({ message: `Sky could not read what it has made: ${error.message}` }, 500))

  app.get('/list', async (c) => c.json(await options.report()))

  // The rows that lead to the page ask only how much it holds, and how much of that is new to this browser.
  app.get('/count', async (c) => {
    const since = c.req.query('since') ?? ''
    const { items } = await options.report()
    return c.json({ total: items.length, fresh: since ? items.filter((item) => item.created > since).length : 0 })
  })

  app.get('/file/:id', async (c) => {
    const index = Number(c.req.query('n') ?? '0')
    if (!Number.isInteger(index) || index < 0) return c.json({ message: 'That is not one of its files.' }, 400)
    const file = await options.file(c.req.param('id'), index)
    const type = file ? madeContentType(file) : undefined
    if (!file || !type) return c.json({ message: 'Sky has no file to show for this.' }, 404)
    try {
      if (!(await stat(file)).isFile()) return c.json({ message: 'That file is no longer where Sky saved it.' }, 404)
      if (type.startsWith('audio/')) {
        // Sound goes out in the byte ranges a player asks for: that is how it jumps to a part, and
        // Safari plays nothing it cannot ask for that way.
        const ranged = await serveStatic({ path: file })(c, async () => {})
        if (ranged) {
          ranged.headers.set('Content-Type', type)
          ranged.headers.set(
            'Content-Disposition',
            `inline; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`,
          )
          ranged.headers.set('Accept-Ranges', 'bytes')
          ranged.headers.set('Cache-Control', 'no-cache')
          return ranged
        }
      }
      return c.body(await readFile(file), 200, {
        'content-type': type,
        'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`,
        // A drawing is shown as a picture: nothing inside it runs.
        ...(type === 'image/svg+xml' ? { 'content-security-policy': 'sandbox' } : {}),
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return c.json({ message: 'That file is no longer where Sky saved it.' }, 404)
      throw error
    }
  })

  // A chat knows what it made only by the tool call that made it: this leads from the call to the thing's file.
  app.get('/call/:call', async (c) => {
    const id = await options.ofCall(c.req.param('call'))
    if (!id) return c.json({ message: 'Sky has no record of what that made.' }, 404)
    return c.redirect(`/made/_api/file/${encodeURIComponent(id)}`, 302)
  })

  // A PDF is looked at as a picture of its first page: every browser shows a picture the same way.
  app.get('/preview/:id', async (c) => {
    const picture = await options.preview(c.req.param('id'))
    if (!picture) return c.json({ message: 'Sky has no picture of this.' }, 404)
    return c.body(await readFile(picture), 200, { 'content-type': 'image/png' })
  })

  app.post('/reveal/:id', async (c) =>
    (await options.reveal(c.req.param('id')))
      ? c.json({ revealed: true })
      : c.json(
          { message: 'That file is no longer where Sky saved it, so there is nothing to show in the Finder.' },
          404,
        ),
  )

  app.post('/dismiss/:id', (c) => c.json({ dismissed: options.dismiss(c.req.param('id')) }))

  app.post('/copy/:id', async (c) => {
    const copied = await options.copy(c.req.param('id'))
    return copied
      ? c.json({ copied })
      : c.json({ message: 'That file is no longer where Sky saved it, so there is nothing to copy.' }, 404)
  })

  // Deleting a made thing never destroys it: its files go to the Trash and the answer's `undo` puts it back.
  app.post('/delete/:id', async (c) => {
    try {
      const removed = await options.remove(c.req.param('id'))
      return removed
        ? c.json(removed)
        : c.json({ message: 'Sky Made no longer lists that, so there is nothing to delete.' }, 404)
    } catch (error) {
      return c.json({ message: (error as Error).message }, 500)
    }
  })

  app.post('/undo/:token', async (c) => {
    const undone = await options.undo(c.req.param('token'))
    if (undone === 'nothing')
      return c.json({ message: 'It is too late to undo that here. Anything Sky moved is still in the Trash.' }, 404)
    return c.json({ restored: undone === 'ok' ? 'all' : 'some' })
  })

  return app
}
