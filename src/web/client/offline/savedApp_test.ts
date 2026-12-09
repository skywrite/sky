import { assert, test } from '#test'
import {
  createSavedApp,
  OPEN_DAY,
  type Reach,
  SAVED,
  SAVED_COPY,
  savedDay,
  SHELL,
  SIGN_OF_LIFE,
  standInFor,
  WORD_MS,
} from './savedApp.ts'

const ORIGIN = 'https://mac.example.ts.net'
const SCRIPT = '/_assets/main.js'
const DAY = '/day/2030-04-08'
const never = new Promise<Response>(() => {})
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5))

/** A Mac whose every answer the test scripts, the copies kept so far, and a clock the test moves. */
function scripted(answers: (path: string) => Promise<Response>, kept: Record<string, string> = {}) {
  const copies = new Map(Object.entries(kept).map(([path, body]) => [path, new Response(body)]))
  const asked: string[] = []
  const silence: Array<() => void> = []
  const clock = { now: 0 }
  const reach: Reach = {
    fetch(request) {
      const path = typeof request === 'string' ? request : new URL(request.url).pathname
      asked.push(path)
      return answers(path)
    },
    saved: async (path) => copies.get(path)?.clone(),
    save: async (path, response) => void copies.set(path, response),
    wait: () => new Promise<void>((resolve) => silence.push(resolve)),
    now: () => clock.now,
  }
  const app = createSavedApp(reach)
  const lasting: Promise<unknown>[] = []
  return {
    asked,
    clock,
    lasting,
    saveAll: app.saveAll,
    /** The silence limit passes for every request waiting on it */
    stayedSilent: () => silence.splice(0).forEach((resolve) => resolve()),
    copy: async (path: string) => copies.get(path)?.clone().text(),
    ask: (path: string, navigate = false) => {
      const request = new Request(ORIGIN + path)
      const standIn = standInFor({ method: 'GET', url: request.url, mode: navigate ? 'navigate' : 'cors' }, ORIGIN)!
      return app.answer(request, standIn, (work) => lasting.push(work)).then((response) => response.text())
    },
  }
}

test('the worker answers only for pages and the files it keeps', () => {
  const standIn = (path: string, mode: RequestMode = 'cors', method = 'GET') =>
    standInFor({ method, url: path.startsWith('http') ? path : ORIGIN + path, mode }, ORIGIN)

  assert({
    given: 'the shell, the script and the stylesheet',
    should: 'stand in for each with its own copy, whatever the query',
    actual: [standIn('/', 'navigate'), standIn('/?view=record', 'navigate'), standIn(SCRIPT), standIn(SAVED[2]!)],
    expected: [
      { path: SHELL, own: true },
      { path: SHELL, own: true },
      { path: SCRIPT, own: true },
      { path: SAVED[2]!, own: true },
    ],
  })

  assert({
    given: 'any other page of the app',
    should: 'stand in with the shell every page shares, without making it that page’s copy',
    actual: [standIn('/2030-04-08', 'navigate'), standIn('/people/jane-doe', 'navigate')],
    expected: [
      { path: SHELL, own: false },
      { path: SHELL, own: false },
    ],
  })

  assert({
    given: 'the day as a page reads it: the open day, and a dated one',
    should: 'stand in for each with its own saved copy',
    actual: [standIn('/day'), standIn(DAY)],
    expected: [
      { path: '/day', own: true },
      { path: DAY, own: true },
    ],
  })

  assert({
    given: 'what else a running page reads, what it writes, and another site’s files',
    should: 'leave each request alone',
    actual: [
      standIn(`${DAY}/schedule`),
      standIn('/chat'),
      standIn(`${DAY}/item`, 'cors', 'POST'),
      standIn('/day', 'cors', 'POST'),
      standIn('/', 'navigate', 'POST'),
      standIn('/_assets/other.js'),
      standIn('https://example.com/', 'navigate'),
    ],
    expected: [null, null, null, null, null, null, null],
  })
})

test('the Mac’s answer is used and becomes the saved copy', async () => {
  const mac = scripted(async (path) => new Response(`fresh ${path}`), { [SCRIPT]: 'old script' })
  const body = await mac.ask(SCRIPT)
  await Promise.all(mac.lasting)

  assert({
    given: 'a Mac that answers',
    should: 'hand back its answer and keep it as the new copy',
    actual: [body, await mac.copy(SCRIPT)],
    expected: [`fresh ${SCRIPT}`, `fresh ${SCRIPT}`],
  })
})

test('with no connection the saved copy opens at once', async () => {
  const mac = scripted(() => Promise.reject(new TypeError('Failed to fetch')), {
    [SHELL]: 'saved shell',
    [SCRIPT]: 'saved script',
  })

  assert({
    given: 'requests that fail outright, for the start page, another page and the script',
    should: 'answer each from the saved copy without waiting out any silence',
    actual: [await mac.ask('/', true), await mac.ask('/2030-04-08', true), await mac.ask(SCRIPT)],
    expected: ['saved shell', 'saved shell', 'saved script'],
  })
})

test('a silent Mac is waited out once per page load', async () => {
  const mac = scripted(() => never, { [SHELL]: 'saved shell', [SCRIPT]: 'saved script' })
  const page = mac.ask('/', true)
  let opened = false
  void page.then(() => (opened = true))
  await settle()

  assert({
    given: 'a Mac that has not answered yet, inside the silence limit',
    should: 'still be waiting for it',
    actual: opened,
    expected: false,
  })

  mac.stayedSilent()
  assert({
    given: 'the silence limit passing with no answer to the page or the small request beside it',
    should: 'open the saved shell',
    actual: await page,
    expected: 'saved shell',
  })

  const asksBefore = mac.asked.filter((path) => path === SIGN_OF_LIFE).length
  assert({
    given: 'the script requested a moment later by that same page',
    should: 'come from its copy at once, without asking for a sign of life again',
    actual: [await mac.ask(SCRIPT), mac.asked.filter((path) => path === SIGN_OF_LIFE).length - asksBefore],
    expected: ['saved script', 0],
  })

  mac.clock.now += WORD_MS + 1
  const later = mac.ask(SCRIPT)
  await settle()
  assert({
    given: 'a request after that word has grown old',
    should: 'ask the Mac for a sign of life again',
    actual: mac.asked.filter((path) => path === SIGN_OF_LIFE).length - asksBefore,
    expected: 1,
  })
  mac.stayedSilent()
  await later
})

test('a slow Mac is waited for, however long it takes', async () => {
  const script = Promise.withResolvers<Response>()
  const mac = scripted((path) => (path === SIGN_OF_LIFE ? Promise.resolve(new Response('{}')) : script.promise), {
    [SCRIPT]: 'old script',
  })
  const asked = mac.ask(SCRIPT)
  let answered = false
  void asked.then(() => (answered = true))
  await settle()
  mac.stayedSilent()
  await settle()

  assert({
    given: 'a Mac that answers the small request while the script is still being built, past the silence limit',
    should: 'keep waiting for the script rather than hand out the old copy',
    actual: answered,
    expected: false,
  })

  script.resolve(new Response('rebuilt script'))
  assert({
    given: 'the rebuilt script arriving',
    should: 'be what the page gets',
    actual: await asked,
    expected: 'rebuilt script',
  })
})

test('an error answer is passed on and never becomes the app', async () => {
  const mac = scripted(async () => new Response('Bundle failed', { status: 500 }), { [SCRIPT]: 'good script' })
  const body = await mac.ask(SCRIPT)
  await Promise.all(mac.lasting)

  assert({
    given: 'a Mac that answers the script’s address with an error',
    should: 'show that error and leave the good copy in place',
    actual: [body, await mac.copy(SCRIPT)],
    expected: ['Bundle failed', 'good script'],
  })
})

test('a day is kept as a page last read it, and handed back when the Mac is out of reach', async () => {
  const mac = scripted(async () => new Response('{"day":"as the Mac has it"}'))
  const body = await mac.ask(DAY)
  await Promise.all(mac.lasting)

  assert({
    given: 'a page reading a day from a Mac that answers',
    should: 'get the Mac’s answer and keep it as that day’s copy',
    actual: [body, await mac.copy(DAY), await mac.copy('/day')],
    expected: ['{"day":"as the Mac has it"}', '{"day":"as the Mac has it"}', undefined],
  })

  const away = scripted(() => Promise.reject(new TypeError('Failed to fetch')), { [DAY]: '{"day":"as last saved"}' })
  assert({
    given: 'the same read with no connection',
    should: 'get the day as last saved',
    actual: await away.ask(DAY),
    expected: '{"day":"as last saved"}',
  })

  const copy = savedDay('{"day":"as last saved"}')
  assert({
    given: 'a saved day as the worker hands it back',
    should: 'be the answer the Mac gave, marked as a copy so the page can say so',
    actual: [await copy.text(), copy.headers.get('content-type'), copy.headers.get(SAVED_COPY)],
    expected: ['{"day":"as last saved"}', 'application/json', '1'],
  })
})

test('another page’s answer does not replace the shell', async () => {
  const mac = scripted(async (path) => new Response(`fresh ${path}`), { [SHELL]: 'saved shell' })
  const body = await mac.ask('/made/report.pdf', true)
  await Promise.all(mac.lasting)

  assert({
    given: 'a Mac that answers a page other than the start page',
    should: 'hand back that answer and keep the shell as it was',
    actual: [body, await mac.copy(SHELL)],
    expected: ['fresh /made/report.pdf', 'saved shell'],
  })
})

test('with nothing saved, a failure stays the browser’s own', async () => {
  const mac = scripted(() => Promise.reject(new TypeError('Failed to fetch')))

  assert({
    given: 'a failed request with no copy to stand in',
    should: 'fail as it would without the worker',
    actual: await mac.ask('/', true).catch((error: Error) => error.message),
    expected: 'Failed to fetch',
  })
})

test('the worker starts only with the whole app saved, and keeps the open day from the start', async () => {
  const mac = scripted(async (path) => new Response(`fresh ${path}`))
  await mac.saveAll()

  assert({
    given: 'a Mac that serves the shell, the script, the stylesheet and the open day',
    should: 'save the three files and the day the starting page had already read',
    actual: await Promise.all([...SAVED, OPEN_DAY].map((path) => mac.copy(path))),
    expected: [...SAVED, OPEN_DAY].map((path) => `fresh ${path}`),
  })

  const noDay = scripted(async (path) => new Response(`fresh ${path}`, { status: path === OPEN_DAY ? 404 : 200 }))
  assert({
    given: 'a Mac whose open day cannot be read',
    should: 'start all the same, with the app saved and no day',
    actual: [await noDay.saveAll().then(() => 'started'), await noDay.copy(SHELL), await noDay.copy(OPEN_DAY)],
    expected: ['started', `fresh ${SHELL}`, undefined],
  })

  const broken = scripted(async (path) => new Response('Bundle failed', { status: path === SCRIPT ? 500 : 200 }))
  assert({
    given: 'a script that fails to build',
    should: 'refuse to start, naming the file, so the next visit tries again',
    actual: await broken.saveAll().then(
      () => 'started',
      (error: Error) => error.message,
    ),
    expected: `Could not save ${SCRIPT} (500).`,
  })
})
