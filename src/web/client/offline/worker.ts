/**
 * The service worker: the browser runs this file beside Sky's pages and lets it answer their
 * requests. It keeps the app and the day for when the Mac is out of reach; savedApp.ts holds the rule.
 *
 * Built as its own script beside the page's (web/bundle.ts) and served at /sw.js: a worker may
 * answer only for pages at or below its own address, so it lives at the root. It must stay a plain
 * script with nothing exported, which is how browsers load a worker by default.
 */

import { createSavedApp, isDayRead, savedDay, standInFor } from './savedApp.ts'

/** The few worker events used here; the page's type library does not describe a worker. */
interface LastingEvent {
  waitUntil(work: Promise<unknown>): void
}
interface RequestEvent extends LastingEvent {
  request: Request
  respondWith(answer: Promise<Response>): void
}
interface WorkerScope {
  location: { origin: string }
  clients: { claim(): Promise<void> }
  skipWaiting(): Promise<void>
  addEventListener(type: 'install' | 'activate', listener: (event: LastingEvent) => void): void
  addEventListener(type: 'fetch', listener: (event: RequestEvent) => void): void
}

const worker = self as unknown as WorkerScope

/** The app's own files stay in the browser's store for a site's pages and scripts. */
const SAVED_APP = 'sky-saved-app'

/**
 * What comes from the notebook is kept as files in the browser's private file system for this site:
 * the Mac's last answer to an address, one file each. /day/2030-04-08 is answers/day_2030-04-08.json.
 */
const ANSWERS = 'answers'
const answerFile = async (path: string, create = false): Promise<FileSystemFileHandle> => {
  const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(ANSWERS, { create })
  return folder.getFileHandle(`${path.slice(1).replaceAll('/', '_')}.json`, { create })
}

const app = createSavedApp({
  fetch: (request, init) => fetch(request, init),
  saved: async (path) => {
    // The script and stylesheet are served by what the browser accepts; a copy answers any of them.
    if (!isDayRead(path)) return (await caches.open(SAVED_APP)).match(path, { ignoreVary: true })
    try {
      const file = await (await answerFile(path)).getFile()
      return savedDay(await file.text())
    } catch {
      // No answer has been kept for this address yet.
      return undefined
    }
  },
  save: async (path, response) => {
    if (!isDayRead(path)) return (await caches.open(SAVED_APP)).put(path, response)
    const writable = await (await answerFile(path, true)).createWritable()
    await writable.write(await response.text())
    await writable.close()
  },
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => performance.now(),
})

// A new worker takes over at once: it holds no page state, and the Mac's answer wins either way.
worker.addEventListener('install', (event) => event.waitUntil(app.saveAll().then(() => worker.skipWaiting())))
worker.addEventListener('activate', (event) => event.waitUntil(worker.clients.claim()))

worker.addEventListener('fetch', (event) => {
  const standIn = standInFor(event.request, worker.location.origin)
  // Anything without a saved copy goes to the Mac as if this worker were not here.
  if (standIn) event.respondWith(app.answer(event.request, standIn, (work) => event.waitUntil(work)))
})
