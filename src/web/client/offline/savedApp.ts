/**
 * The app and the day, kept for when the Mac is out of reach.
 *
 * A phone opens Sky from the Mac that runs it. On a plane, or with the Mac asleep, nothing answers,
 * and without a saved copy the app does not open at all. The worker (worker.ts) keeps the last page
 * shell, script and stylesheet the Mac served, and each day as a page last read it, and hands them
 * back when the Mac does not answer.
 *
 * The Mac's own answer wins whenever it comes. The script has one fixed address and is rebuilt when
 * the client's source changes, so a copy handed out first would be an older app; a day handed out
 * first would be an older day. A slow answer is still an answer: the copy stands in only when a
 * request fails, or when the Mac stays silent to a small request sent beside it. A plain time limit
 * on the request itself could not tell a sleeping Mac from one that is rebuilding the script or
 * writing a long document.
 *
 * A saved day is marked as one, and the day page shows it read-only with the time the Mac gave it.
 * Everything else a page reads, and every change it makes, still goes to the Mac untouched.
 */

/** The page every screen shares. */
export const SHELL = '/'

/** The app as kept: the shell and the two files it loads (renderAppHtml names the same two). */
export const SAVED: readonly string[] = [SHELL, '/_assets/main.js', '/_assets/main.css']

/** The open day, as Today reads it. */
export const OPEN_DAY = '/day'

/** What a page reads to show a day: the open day, or a dated one at /day/2030-04-08. */
const DAY_READ = /^\/day(\/\d{4}-\d{2}-\d{2})?$/

/** Whether an address is a day as a page reads it; each is kept as the last good answer to it. */
export function isDayRead(path: string): boolean {
  return DAY_READ.test(path)
}

/** The header that marks an answer as a saved copy handed back in the Mac's place. */
export const SAVED_COPY = 'x-sky-saved'

/** A saved day as the worker hands it back: the answer the Mac gave, marked as a copy. */
export function savedDay(text: string): Response {
  return new Response(text, { headers: { 'content-type': 'application/json', [SAVED_COPY]: '1' } })
}

/** A small address, asked only to hear whether the Mac answers at all. */
export const SIGN_OF_LIFE = '/manifest.webmanifest'

/** How long the Mac may stay silent before a saved copy stands in. */
export const SILENT_MS = 3000

/** How long that word is trusted, so the requests of one page load ask once. */
export const WORD_MS = 5000

/** The worker's reach: the Mac, its saved copies, and a clock. Tests script all of it. */
export interface Reach {
  fetch(request: Request | string, init?: RequestInit): Promise<Response>
  saved(path: string): Promise<Response | undefined>
  save(path: string, response: Response): Promise<void>
  wait(ms: number): Promise<void>
  /** A steady clock, in milliseconds */
  now(): number
}

/** The saved copy that can stand in for a request, and whether the request is that copy's own address. */
export interface StandIn {
  path: string
  /** A fresh answer to the copy's own address replaces the copy */
  own: boolean
}

/**
 * The copy that stands in for a request: its own when the request is for a kept address, the shell
 * for any other page (every screen starts from the same shell). Null leaves the request alone:
 * another site's, a write, or anything else a page reads once it is running.
 */
export function standInFor(request: Pick<Request, 'method' | 'url' | 'mode'>, origin: string): StandIn | null {
  if (request.method !== 'GET') return null
  const url = new URL(request.url)
  if (url.origin !== origin) return null
  if (SAVED.includes(url.pathname) || isDayRead(url.pathname)) return { path: url.pathname, own: true }
  return request.mode === 'navigate' ? { path: SHELL, own: false } : null
}

export function createSavedApp(reach: Reach) {
  /** The last word on whether the Mac answers */
  let word: { answers: boolean; until: number } | null = null
  let asking: Promise<boolean> | null = null

  const hear = (answers: boolean): void => {
    word = { answers, until: reach.now() + WORD_MS }
  }

  /**
   * Whether the Mac answers: the recent word, else a small request of its own. A request that fails
   * outright says no without being remembered: with no connection the next one fails as fast, and a
   * Mac that is back is heard at once. Silence is remembered, so a page load waits it out once.
   */
  const macAnswers = (): Promise<boolean> => {
    if (word && reach.now() < word.until) return Promise.resolve(word.answers)
    asking ??= Promise.race([
      reach.fetch(SIGN_OF_LIFE, { cache: 'no-store' }).then(
        () => 'yes' as const,
        () => 'no' as const,
      ),
      reach.wait(SILENT_MS).then(() => 'silent' as const),
    ]).then((sign) => {
      asking = null
      if (sign !== 'no') hear(sign === 'yes')
      return sign === 'yes'
    })
    return asking
  }

  /**
   * The Mac's answer, or the saved copy when the Mac does not answer. `lasting` keeps the worker
   * running until a fresh answer is saved; it is called before anything is awaited, as a worker's
   * event requires.
   */
  function answer(request: Request, standIn: StandIn, lasting: (work: Promise<unknown>) => void): Promise<Response> {
    const copy = reach.saved(standIn.path)
    const fresh = reach.fetch(request)
    lasting(
      fresh
        .then((response) => {
          hear(true)
          // Only a good answer replaces the copy: an error page must not become the app or the day.
          return standIn.own && response.ok ? reach.save(standIn.path, response.clone()) : undefined
        })
        // A copy that could not be kept costs nothing now; the next good answer tries again.
        .catch(() => undefined),
    )
    const freshOrCopy = fresh.catch(async (error) => {
      const kept = await copy
      if (kept) return kept
      throw error
    })
    return copy.then((kept) => {
      // With nothing saved there is only the Mac to wait for.
      if (!kept) return freshOrCopy
      return Promise.race([freshOrCopy, macAnswers().then((answers) => (answers ? freshOrCopy : kept))])
    })
  }

  /**
   * Saves the app's own files afresh; the worker starts only with all of them in hand. The open day
   * is read once here too: the page that starts the worker read its day before the worker could keep
   * it, and would otherwise have nothing saved until its next read. A day that cannot be read does
   * not hold the worker back.
   */
  async function saveAll(): Promise<void> {
    await Promise.all(
      SAVED.map(async (path) => {
        // Past the browser's own cache: the copy must be what the Mac serves now.
        const response = await reach.fetch(path, { cache: 'reload' })
        if (!response.ok) throw new Error(`Could not save ${path} (${response.status}).`)
        await reach.save(path, response)
      }),
    )
    await reach
      .fetch(OPEN_DAY, { cache: 'no-store' })
      .then((response) => (response.ok ? reach.save(OPEN_DAY, response) : undefined))
      .catch(() => undefined)
  }

  return { answer, saveAll }
}
