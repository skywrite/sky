import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import type { Locator, Page } from 'playwright'
import type { CaptureContext } from '#lib/workstreams/capture.ts'
import type { CaptureRequest, CaptureResponse } from '#lib/workstreams/captureTypes.ts'
import { syncNotebookProjects } from '#lib/workstreams/notebookProjects.ts'
import { WorkstreamStore } from '#lib/workstreams/store.ts'
import { ActivitySchema, type WorkstreamRecord, type WorkstreamReport } from '#lib/workstreams/types.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { CollectionStore } from './collections/store.ts'
import { blank } from './collections/types.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser, maybeScreenshot } from './httpWysiwygE2eTestHelpers.ts'

const INTENTION = 'Bring 12 customers into the Atlas pilot.'
const SUGGESTION = 'Launch the Atlas pilot with twelve invited customers.'
const QUESTION = 'Is the vendor approval still holding up invitations?'
const CONTEXT = 'The pilot scope is agreed. Customer invitations are the next step.'
const NOW = '2025-03-15 12:00'

/** With `underProject`, the item is in view on the map beneath the open project's dialog, so it has no hit target yet. */
async function visibleCanvasItem(page: Page, selector: string, underProject = false): Promise<void> {
  await page.waitForFunction(
    ({ target, underProject }) => {
      const canvas = document.querySelector('.sky-workstreams-canvas')
      const card = document.querySelector(target)
      if (!canvas || !card) return false
      const viewport = canvas.getBoundingClientRect()
      const rect = card.getBoundingClientRect()
      const center = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      return (
        rect.width > 0 &&
        rect.left >= viewport.left &&
        rect.right <= viewport.right &&
        rect.top >= viewport.top &&
        rect.bottom <= viewport.bottom &&
        (underProject || (!!center && card.contains(center)))
      )
    },
    { target: selector, underProject },
    { timeout: 2000 },
  )
}

interface CaptureCall {
  context?: CaptureContext
  input: CaptureRequest
  resolve: (response: CaptureResponse) => void
  reject: (error: Error) => void
}

function captureResponse(input: CaptureRequest, changes: Partial<CaptureResponse> = {}): CaptureResponse {
  return {
    title: 'Atlas pilot',
    outcome: input.intent,
    suggestedOutcome: SUGGESTION,
    understanding: CONTEXT,
    horizon: input.horizon ?? 'few-months',
    horizonLabel: input.horizon === 'few-weeks' ? 'A few weeks' : 'A few months',
    question: null,
    sources: [{ id: 'synthetic-notes', path: 'time/pilot-notes.md', label: 'Pilot notes' }],
    contextLimited: false,
    ...changes,
  }
}

const clarification: Partial<CaptureResponse> = {
  question: { field: 'situation', prompt: QUESTION, choices: [] },
}

async function captureFixture(mobile = false, theme: 'light' | 'dark' = 'light') {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-capture-wizard-'))
  const store = new WorkstreamStore(path.join(root, 'workstreams'), path.join(root, 'state'), root, () =>
    NOW.slice(0, 10),
  )
  const calls: CaptureCall[] = []
  const waiters = new Set<() => void>()
  const waitForCalls = (count: number) =>
    new Promise<void>((resolve, reject) => {
      if (calls.length >= count) {
        resolve()
        return
      }
      const timer = setTimeout(() => {
        waiters.delete(check)
        reject(new Error(`Timed out waiting for capture call #${count}`))
      }, 10_000)
      const check = () => {
        if (calls.length < count) return
        clearTimeout(timer)
        waiters.delete(check)
        resolve()
      }
      waiters.add(check)
    })
  const roots = ['workstreams', 'time', 'library', 'projects'].map((dir) => path.join(root, dir))
  for (const dir of roots) await mkdir(dir, { recursive: true })
  const markdownStore = await MarkdownStore.build({
    timeDirs: [roots[1]],
    peopleDirs: [],
    orgDirs: [],
    libraryDir: roots[2],
    projectsDir: roots[3],
  })
  const collections = new CollectionStore({
    base: root,
    roots,
    store: markdownStore,
    data: path.join(root, '.user-data'),
  })
  const app = createTestHttpApp(roots, {
    markdownStore,
    chat: {
      timeDir: path.join(root, 'time'),
      createSession: async () => {
        throw new Error('The capture fixture never starts a chat.')
      },
    },
    workstreams: {
      store,
      projectNotebook: {
        projectsDir: path.join(root, 'projects'),
        timeDir: path.join(root, 'time'),
        when: () => new PlainDateTime(NOW),
      },
      syncProjects: (place) =>
        syncNotebookProjects({ store, projectsDir: path.join(root, 'projects'), now: () => NOW, place }),
      now: () => NOW,
      today: () => NOW.slice(0, 10),
      setup: async () => ({}),
      automation: async () => null,
      capture: (input, _signal, context) =>
        new Promise((resolve, reject) => {
          calls.push({ input, context, resolve, reject })
          for (const notify of waiters) notify()
        }),
      draft: async () => {
        throw new Error('Capture must not request a full project draft.')
      },
      run: async () => {
        throw new Error('This fixture creates human-led work only.')
      },
      planDay: async () => {
        throw new Error('The capture fixture never changes a day.')
      },
    },
  })
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test server address')
  const browser = await launchSharedBrowser()
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    isMobile: mobile,
    hasTouch: mobile,
  })
  page.setDefaultTimeout(10_000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/settings/_api/settings', (route) => route.fulfill({ json: { theme, textSize: 'normal' } }))
  await page.goto(`http://127.0.0.1:${address.port}/projects`)
  if (theme === 'dark')
    await page.waitForFunction(() => document.documentElement.getAttribute('data-mantine-color-scheme') === 'dark')
  const dialog = page.locator('.project-builder')
  const intention = () => dialog.getByRole('textbox', { name: 'What would you like to accomplish?', exact: true })
  const submit = async (text: string) => {
    const target = calls.length + 1
    await intention().fill(text)
    if (mobile) await dialog.getByRole('button', { name: 'Send', exact: true }).click()
    else await intention().press('Enter')
    await waitForCalls(target)
  }
  const answer = async (index: number, changes: Partial<CaptureResponse> = {}) => {
    await waitForCalls(index + 1)
    calls[index]!.resolve(captureResponse(calls[index]!.input, changes))
  }
  const screenshot = async (name: string) => {
    await maybeScreenshot(page, name, { envVar: 'SKY_WORKSTREAM_CAPTURE_SCREENSHOTS', animations: 'disabled' })
  }
  return {
    root,
    store,
    page,
    dialog,
    intention,
    calls,
    errors,
    markdownStore,
    collections,
    waitForCalls,
    submit,
    answer,
    screenshot,
    cleanup: async () => {
      for (const call of calls) call.resolve(captureResponse(call.input))
      await browser.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await rm(root, { recursive: true, force: true })
    },
  }
}

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox()
  if (!box) throw new Error('Missing browser fixture control.')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function choose(page: Page, label: string, option: string): Promise<void> {
  await page.getByRole('combobox', { name: label, exact: true }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

async function clickEdge(page: Page, name: RegExp): Promise<void> {
  const point = await page.getByRole('button', { name }).evaluate((element) => {
    const edge = element as SVGPathElement
    const middle = edge.getPointAtLength(edge.getTotalLength() / 2)
    const matrix = edge.getScreenCTM()!
    return {
      x: matrix.a * middle.x + matrix.c * middle.y + matrix.e,
      y: matrix.b * middle.x + matrix.d * middle.y + matrix.f,
    }
  })
  await page.mouse.click(point.x, point.y)
}

test(
  {
    name: 'overview recovers existing work from distant saved cameras and leaves later navigation alone',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const f = await captureFixture()
    const id = 'existing-atlas-pilot'
    const card = `.sky-workstreams-card[data-workstream="${id}"]`
    try {
      await f.store.create({ id, title: 'Atlas pilot', outcome: 'Bring twelve customers into the pilot.' }, NOW)
      await writeFile(path.join(f.store.stateDir, 'layout.json'), JSON.stringify({ [id]: { x: -840, y: -480 } }))
      await f.page.evaluate(() => {
        localStorage.setItem('sky-workstreams-view', 'map')
        localStorage.setItem('sky-workstreams-camera-map', JSON.stringify({ x: -12000, y: 9000, zoom: 1 }))
        localStorage.setItem('sky-workstreams-camera-timeline', JSON.stringify({ x: 14000, y: -16000, zoom: 1 }))
      })
      await f.page.reload()
      await f.page.locator(card).waitFor()
      await visibleCanvasItem(f.page, card)
      assert({
        given:
          'an overview reload at 100% with a distant saved camera and an existing card at negative world coordinates',
        should: 'show the complete card with a real hit target without selecting it or opening details',
        actual: [
          new URL(f.page.url()).pathname,
          await f.page.locator(card).getAttribute('data-selected'),
          await f.page.locator('.sky-workstream-detail').count(),
        ],
        expected: ['/projects', 'false', 0],
      })
      await f.screenshot('overview-negative-map.png')

      const world = f.page.locator('.sky-canvas-world')
      const pan = async (x: number, y: number) => {
        const previous = await world.getAttribute('style')
        const canvas = await f.page.locator('.sky-workstreams-canvas').boundingBox()
        if (!canvas) throw new Error('Missing canvas')
        await f.page.mouse.move(canvas.x + canvas.width / 4, canvas.y + canvas.height * 0.75)
        await f.page.mouse.wheel(x, y)
        await f.page.waitForFunction(
          (before) => document.querySelector('.sky-canvas-world')?.getAttribute('style') !== before,
          previous,
        )
      }
      // The project owns the available space at narrow widths too. Scrolling it must leave the map in place.
      await f.page.setViewportSize({ width: 880, height: 1000 })
      await visibleCanvasItem(f.page, card)
      await f.page.locator(card).locator('.sky-workstreams-card-open').click()
      await f.page.locator('.sky-workstream-detail').waitFor()
      const cameraBefore = await world.getAttribute('style')
      await f.page.locator('.sky-project-page').hover()
      await f.page.mouse.wheel(0, 450)
      assert({
        given: 'a narrow project page',
        should: 'keep the canvas out of keyboard navigation and preserve its camera while scrolling',
        actual: [await f.page.locator('.sky-workstreams-canvas').isVisible(), await world.getAttribute('style')],
        expected: [false, cameraBefore],
      })
      await f.page.getByRole('button', { name: 'Back to projects', exact: true }).click()
      await visibleCanvasItem(f.page, card)
      await f.page.setViewportSize({ width: 1440, height: 1000 })
      await visibleCanvasItem(f.page, card)
      assert({
        given: 'the project closed after scrolling the brief',
        should: 'recover the unselected overview when details close',
        actual: [new URL(f.page.url()).pathname, await f.page.locator(card).getAttribute('data-selected')],
        expected: ['/projects', 'false'],
      })

      await f.page.getByText('Timeline', { exact: true }).click()
      const lane = `.sky-workstreams-lane-label[data-workstream="${id}"]`
      await visibleCanvasItem(f.page, lane)
      assert({
        given: 'switching to Timeline with its own offscreen saved camera',
        should: 'show a complete, clickable lane label without opening details',
        actual: [
          await f.page.locator(lane).getAttribute('data-selected'),
          await f.page.locator('.sky-workstream-detail').count(),
        ],
        expected: ['false', 0],
      })
      await f.screenshot('overview-recovered-timeline.png')
      await f.page.evaluate(() => {
        localStorage.setItem('sky-workstreams-camera-map', JSON.stringify({ x: 16000, y: -12000, zoom: 1 }))
      })
      await f.page.getByText('Map', { exact: true }).click()
      await visibleCanvasItem(f.page, card)

      await pan(12000, -9000)
      const panned = await world.getAttribute('style')
      await f.page.getByRole('button', { name: 'Zoom in (+)', exact: true }).click()
      await f.page.waitForFunction(
        (previous) => document.querySelector('.sky-canvas-world')?.getAttribute('style') !== previous,
        panned,
      )
      const userCamera = await world.getAttribute('style')
      const [refreshed] = await Promise.all([
        f.page.waitForResponse(
          (result) => result.url().endsWith('/workstreams/_api/status') && result.status() === 200,
        ),
        f.page.evaluate(() => window.dispatchEvent(new Event('focus'))),
      ])
      await refreshed.finished()
      await f.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert({
        given: 'manual pan away and zoom on the recovered overview followed by the polling refresh path',
        should: 'preserve the owner’s camera without repeatedly recentering or starting a capture',
        actual: [await world.getAttribute('style'), f.calls.length, f.errors],
        expected: [userCamera, 0, []],
      })
    } finally {
      await f.cleanup()
    }
  },
)

test(
  {
    name: 'a new project combines a file, a reusable collection and evidence with a verified reason',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const f = await captureFixture()
    const button = (name: string) => f.dialog.getByRole('button', { name, exact: true })
    try {
      for (const [name, body] of [
        ['Guide', 'Reviewed the draft.'],
        ['Feedback', 'Twelve customers requested a pilot.'],
      ]) {
        const file = path.join(f.root, 'library', name + '.md')
        const text = '---\ntitle: ' + name + '\n---\n\n' + body
        await writeFile(file, text)
        f.markdownStore.set(file, text)
      }
      const child = await f.collections.save({
        ...blank,
        name: 'Guides',
        description: '',
        include: ['library/Guide.md'],
      })
      await f.page.goto(new URL('/projects?new=1', f.page.url()).href)
      await f.page.waitForFunction(() => document.title.includes('New Project'))
      await button('Add documents or collections').click()
      const picker = f.page.getByRole('dialog', { name: 'Choose project documents' })
      await picker.locator('input[type=file]').setInputFiles({
        name: 'Invitation.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('Invite twelve people.'),
      })
      await picker.getByText('Selected · 1', { exact: true }).waitFor()
      await picker.getByRole('button', { name: 'Use selection' }).click()
      await button('1 document').waitFor()
      await f.screenshot('notebook.png')
      await f.submit(INTENTION)
      const sources = f.calls[0]!.context!.sources
      const candidate = sources.find((s) => s.path === 'library/Feedback.md')!
      assert({
        given: 'a local file and a relevant note',
        should: 'consult the direct selection and evaluate the note separately',
        actual: [
          sources
            .filter((s) => s.selected)
            .map((s) => s.label)
            .sort(),
          candidate.selected,
          (await f.collections.read()).collections.length,
        ],
        expected: [['Invitation'], false, 1],
      })
      const { content: _body, ...meta } = candidate
      const proposal = {
        purpose: 'Find pilot requests.',
        sources: [{ ...meta, reason: 'Customer interest', quote: 'Twelve customers requested a pilot.' }],
      }
      await f.answer(0, { ...proposal, missing: ['A guide for the pilot group'] })
      await f.dialog.locator('.project-gather').getByText('A guide for the pilot group', { exact: true }).waitFor()
      await f.dialog.getByText('Customer interest', { exact: true }).waitFor()
      await f.screenshot('gather.png')
      await button('Add documents').click()
      await picker.getByPlaceholder('Find a collection').click()
      await f.page.getByRole('option', { name: /Guides/ }).click()
      await f.page.keyboard.press('Escape')
      await picker.getByRole('button', { name: 'Use selection' }).click()
      await button('Review brief').click()
      await f.waitForCalls(2)
      const next = f.calls[1]!
      assert({
        given: 'a new collection selected during the conversation',
        should: 'read it together with the original file before finalizing the brief',
        actual: [
          next.input.finish,
          next.input.documents?.children,
          next.context?.sources
            .filter((s) => s.selected)
            .map((s) => s.label)
            .sort(),
        ],
        expected: [true, [child.id], ['Guide', 'Invitation']],
      })
      await f.answer(1, proposal)
      await f.dialog.getByText('Review 3 documents', { exact: true }).click()
      await f.dialog.getByText(/Customer interest/).waitFor()
      await f.screenshot('documents.png')
      await f.dialog.getByRole('checkbox', { name: 'Feedback', exact: true }).click()
      await f.dialog.getByText('Review 2 documents', { exact: true }).waitFor()
      await f.dialog.getByRole('checkbox', { name: 'Invitation', exact: true }).waitFor()
      await button('Start project').click()
      await f.dialog.waitFor({ state: 'hidden' })
      const state = await f.collections.read()
      const saved = state.collections.find((c) => c.projectId)!
      assert({
        given: 'an excluded match and two chosen sources',
        should: 'save one private project collection with its original rules and owner exclusion',
        actual: [
          state.collections.length,
          state.grants.length,
          saved.children,
          saved.include.length,
          saved.exclude,
          saved.purpose,
          saved.findings,
          saved.rules,
          f.errors,
        ],
        expected: [
          2,
          0,
          [child.id],
          1,
          ['library/Feedback.md'],
          'Find pilot requests.',
          [],
          [['project', (await f.store.list())[0]?.project]],
          [],
        ],
      })
    } finally {
      await f.cleanup()
    }
  },
)

test(
  {
    name: 'new projects have a stable address before typing, across navigation and when resumed from older links',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await captureFixture()
    const start = f.page.getByRole('button', { name: '＋ New project', exact: true })
    try {
      await start.click()
      await f.intention().waitFor()
      const href = f.page.url()
      const id = new URL(href).pathname.split('/').at(-1)!
      await f.page.reload()
      await f.intention().waitFor()
      assert({
        given: 'New project before any content has been entered',
        should: 'keep its own address on reload without listing a blank draft',
        actual: [
          /^\/projects\/new\/[\da-f-]{36}$/.test(new URL(href).pathname),
          f.page.url(),
          await f.page.title(),
          await (await f.page.request.get(new URL('/workstreams/_api/drafts', href).href)).json(),
        ],
        expected: [true, href, 'sky · New Project', []],
      })
      const saving = f.page.waitForResponse(
        (r) => r.url().endsWith('/workstreams/_api/drafts') && r.request().method() === 'POST',
      )
      await f.intention().fill(INTENTION)
      await f.page.goBack()
      const payload = (await saving).request().postDataJSON()
      await start.click()
      const other = f.page.url()
      await f.dialog.getByRole('button', { name: INTENTION, exact: true }).click()
      await f.intention().waitFor()
      assert({
        given: 'back navigation immediately after typing',
        should: 'save under the URL ID and resume the same address from a different new draft',
        actual: [payload.data.requestId, other !== href, f.page.url(), await f.intention().innerText(), f.calls.length],
        expected: [id, true, href, INTENTION, 0],
      })
      const changed = 'Invite the next group of readers.'
      await f.intention().fill(changed)
      await f.page.reload()
      await f.intention().waitFor()
      const reloaded = await f.intention().innerText()
      await f.page.goto(new URL('/projects?new=1&draft=' + id, href).href)
      await f.intention().waitFor()
      assert({
        given: 'a reload and a saved link in the old format',
        should: 'open the same edited draft without starting a project',
        actual: [
          f.page.url(),
          reloaded,
          await f.intention().innerText(),
          f.calls.length,
          (await f.store.list()).length,
          f.errors,
        ],
        expected: [href, changed, changed, 0, 0, []],
      })
    } finally {
      await f.cleanup()
    }
  },
)
test(
  {
    name: 'project addresses preserve a map request and a sub-project before the first edit',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await captureFixture()
    const { page } = f
    try {
      const quick = page.getByRole('textbox', { name: 'What do you want to get done?' })
      await quick.fill(INTENTION)
      await quick.press('Enter')
      await f.answer(0, clarification)
      const question = f.dialog.getByRole('heading', { name: QUESTION })
      await question.waitFor()
      const href = page.url()
      await page.goBack()
      await quick.waitFor()
      await page.goForward()
      await question.waitFor()
      assert({
        given: 'a request entered on the map and a return through browser history',
        should: 'resume the same interview without submitting it again or putting the request in the link',
        actual: [page.url(), new URL(href).search, new URL(href).pathname.startsWith('/projects/new/'), f.calls.length],
        expected: [href, '', true, 1],
      })
      const parent = await f.store.create(
        { id: '2025-03-15_13-30-42_Pilot', title: 'Pilot', outcome: 'Recruit readers.' },
        NOW,
      )
      await page.goto(new URL('/projects/' + parent.id, href).href)
      await page.getByRole('tab', { name: 'Details', exact: true }).click()
      await page.getByRole('button', { name: '＋ Sub-project' }).click()
      await f.intention().waitFor()
      const child = page.url()
      await page.reload()
      await f.intention().waitFor()
      const title = await page.title()
      await f.intention().fill('Invite the first readers')
      await f.dialog.getByRole('button', { name: '‹ Projects' }).click()
      await f.dialog.waitFor({ state: 'hidden' })
      const id = new URL(child).pathname.split('/').at(-1)!
      const { data } = await (await page.request.get(new URL('/workstreams/_api/drafts/' + id, href).href)).json()
      assert({
        given: 'a blank sub-project linked from the parent, reloaded, then edited',
        should: 'save under the address first assigned to it and retain its parent',
        actual: [
          new URL(child).pathname !== new URL(href).pathname,
          new URL(child).search,
          title,
          data.requestId,
          data.parentId,
          new URL(page.url()).pathname,
          f.errors,
        ],
        expected: [true, '?parent=Pilot', 'sky · New Sub-project', id, parent.id, '/projects/Pilot', []],
      })
    } finally {
      await f.cleanup()
    }
  },
)
test(
  {
    name: 'project links use the notebook name while activity links and requests keep their identity',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await captureFixture()
    const { page } = f
    try {
      const project = await f.store.create(
        {
          project: 'Atlas-2',
          title: 'Revised Atlas pilot',
          activities: [ActivitySchema.parse({ id: 'invite', title: 'Invite readers', state: 'ready' })],
        },
        NOW,
      )
      const overview = page.url()
      const suffix = '?activity=invite#activity-invite'
      const canonical = overview + '/Atlas-2' + suffix
      const activity = page.locator('#activity-invite [aria-expanded="true"]')
      await page.goto(overview + '/' + project.id + suffix)
      await page.waitForURL(canonical)
      await activity.waitFor()
      await page.goBack()
      await page.waitForURL(overview)
      await page.waitForFunction(() => document.title === 'sky · Projects')
      await page.goForward()
      await page.waitForURL(canonical)
      await activity.waitFor()
      const details = page.waitForResponse('**/workstreams/_api/' + project.id)
      await page.reload()
      await activity.waitFor()
      assert({
        given: 'a bookmarked project ID, Back and Forward, and a direct reload of the shorter URL',
        should: 'keep the activity, title and folder name while loading details by the permanent ID',
        actual: [page.url(), await page.title(), (await details).status(), f.errors],
        expected: [canonical, 'sky · Revised Atlas pilot', 200, []],
      })
    } finally {
      await f.cleanup()
    }
  },
)
test(
  {
    name: 'discard a project draft from the list or builder without a late autosave restoring it',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await captureFixture()
    const { page } = f
    const start = page.getByRole('button', { name: '＋ New project', exact: true })
    const button = (name: string) => f.dialog.getByRole('button', { name, exact: true })
    const confirm = page.getByRole('dialog', { name: /^Discard/ })
    const held = Promise.withResolvers<void>()
    try {
      await start.click()
      await f.intention().fill(INTENTION)
      await button('Draft options').click()
      await page.getByRole('menuitem', { name: 'Save and exit' }).click()
      await start.click()
      const other = 'Plan the next workshop'
      await f.intention().fill(other)
      await button('‹ Projects').click()
      await start.click()
      const remove = button(`Discard draft “${other}”`)
      await remove.waitFor()
      await f.screenshot('draft-list.png')
      await remove.click()
      await confirm.getByText(`Discard “${other}”?`).waitFor()
      await confirm.getByRole('button', { name: 'Cancel' }).click()
      await remove.click()
      await confirm.getByRole('button', { name: 'Discard draft' }).click()
      await remove.waitFor({ state: 'hidden' })
      await page.reload()
      await button(INTENTION).waitFor()
      assert({
        given: 'a discard canceled once and then confirmed from the draft list',
        should: 'leave the other draft ready to resume without starting an interview',
        actual: [await remove.count(), f.calls.length, await page.title()],
        expected: [0, 0, 'sky · New Project'],
      })
      await button(INTENTION).click()
      await f.intention().waitFor()
      const discardedLink = page.url()
      await page.route(
        '**/workstreams/_api/drafts',
        async (route) => {
          await held.promise
          await route.continue()
        },
        { times: 1 },
      )
      const saving = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/drafts'))
      const edited = 'Invite six pilot readers'
      await f.intention().fill(edited)
      await saving
      await button('Draft options').click()
      await page.getByRole('menuitem', { name: 'Discard draft…' }).click()
      await confirm.getByText(`Discard “${edited}”?`).waitFor()
      await f.screenshot('discard-draft.png')
      await confirm.getByRole('button', { name: 'Discard draft' }).click()
      held.resolve()
      await page.waitForFunction(() => document.title === 'sky · Projects')
      await page.goBack()
      await f.intention().waitFor()
      await page.goForward()
      await page.waitForFunction(() => document.title === 'sky · Projects')
      await start.click()
      await f.intention().waitFor()
      assert({
        given: 'a discard while the latest edit was still saving, followed by navigation',
        should: 'leave no resumable drafts or projects',
        actual: [
          await (await page.request.get(new URL('/workstreams/_api/drafts', page.url()).href)).json(),
          await page.title(),
          (await f.store.list()).length,
          f.errors,
        ],
        expected: [[], 'sky · New Project', 0, []],
      })
      await page.goto(discardedLink)
      await f.dialog.getByRole('alert').filter({ hasText: 'discarded' }).waitFor()
      assert({
        given: 'a bookmark for a discarded draft',
        should: 'explain what happened without bringing the draft back',
        actual: [await f.intention().count(), await page.title()],
        expected: [0, 'sky · New Project'],
      })
    } finally {
      held.resolve()
      await f.cleanup()
    }
  },
)
test(
  {
    name: 'discard a project draft on a phone during research and recover from a failed discard',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await captureFixture(true, 'dark')
    const { page } = f
    try {
      await page.getByRole('button', { name: '＋ New project', exact: true }).click()
      await f.submit(INTENTION)
      await f.answer(0, clarification)
      const reply = f.dialog.getByRole('textbox', { name: 'Your answer' })
      const open = async () => {
        await f.dialog.getByRole('button', { name: 'Draft options' }).click()
        await page.getByRole('menuitem', { name: 'Discard draft…' }).click()
      }
      const confirm = page.getByRole('dialog', { name: 'Discard “Atlas pilot”?' })
      await reply.fill('The invitations went out.')
      await open()
      await confirm.waitFor()
      await f.screenshot('discard-mobile.png')
      await page.keyboard.press('Escape')
      await confirm.waitFor({ state: 'hidden' })
      await f.dialog.getByRole('button', { name: 'Send', exact: true }).click()
      await f.waitForCalls(2)
      await open()
      await page.route(
        '**/drafts/*/discard',
        (route) => route.fulfill({ status: 503, json: { message: 'Could not move this draft to Trash.' } }),
        { times: 1 },
      )
      const discard = confirm.getByRole('button', { name: 'Discard draft' })
      await discard.click()
      await confirm.getByRole('alert').waitFor()
      assert({
        given: 'an interrupted interview and a failed discard',
        should: 'identify the draft, preserve the answer and allow a retry',
        actual: [await confirm.getByRole('alert').innerText(), await reply.innerText(), await page.title()],
        expected: [
          'Could not move this draft to Trash.',
          'The invitations went out.',
          'sky · Atlas pilot · New Project',
        ],
      })
      await discard.click()
      await page.waitForFunction(() => document.title === 'sky · Projects')
      await f.answer(1)
      assert({
        given: 'a late response after confirming the retry',
        should: 'keep the discarded interview out of the draft list',
        actual: [await (await page.request.get(new URL('/workstreams/_api/drafts', page.url()).href)).json(), f.errors],
        expected: [[], []],
      })
    } finally {
      await f.cleanup()
    }
  },
)
test(
  {
    name: 'project interview resumes a conversation, reviews a brief and retries ambiguous saves',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const f = await captureFixture()
    const btn = (name: string) => f.dialog.getByRole('button', { name, exact: true })
    const ready = btn('Start project')
    const start = f.page.getByRole('button', { name: '＋ New project', exact: true })
    try {
      await start.click()
      await f.intention().waitFor()
      const creationLink = f.page.url()
      await f.screenshot('intro.png')
      await f.intention().fill(INTENTION)
      await f.screenshot('typed.png')
      assert({
        given: 'a request before Sky has prepared anything',
        should: 'offer send and an in-composer attachment without extra paths or a manual save action',
        actual: [
          await btn('Send').isEnabled(),
          await f.dialog.locator('.sky-composer').getByRole('button', { name: 'Add documents or collections' }).count(),
          await f.dialog
            .getByText(
              /Review now|Review brief|Save & exit|Continue without Sky|Start with a blank project|From my notebook/,
            )
            .count(),
        ],
        expected: [true, 1, 0],
      })
      await f.submit(INTENTION)
      await f.answer(0, clarification)
      await f.dialog.getByRole('heading', { name: QUESTION }).waitFor()
      const box = f.dialog.getByRole('textbox', { name: 'Your answer' })
      await box.fill('Approved yesterday.')
      await f.screenshot('conversation.png')
      await btn('‹ Projects').click()
      await start.click()
      await btn('Atlas pilot').click()
      await box.waitFor()
      assert({
        given: 'a saved setup before a follow-up was sent',
        should: 'resume the conversation without duplicating a model call or creating a project',
        actual: [await box.innerText(), f.calls.length, (await f.store.list()).length],
        expected: ['Approved yesterday.', 1, 0],
      })
      await btn('Review brief').click()
      await f.answer(1, {
        goals: ['Invite twelve customers'],
        actions: ['Send invitations'],
        decisions: ['Where should we launch?'],
        purpose: 'Find pilot notes, invitations and launch decisions.',
      })
      await ready.waitFor()
      await f.screenshot('review-top.png')
      await f.dialog.getByLabel('Timing', { exact: true }).selectOption('this-week')
      await f.dialog.getByRole('checkbox', { name: 'Let Sky check in and prepare next steps', exact: true }).uncheck()
      assert({
        given: 'Review brief with a pending answer and a short timeline',
        should: 'use that answer and keep the project brief',
        actual: [
          f.calls[1]?.input.answers.at(-1)?.answer,
          f.calls[1]?.input.finish,
          await ready.isVisible(),
          await f.dialog.getByText(SUGGESTION, { exact: true }).isVisible(),
        ],
        expected: ['Approved yesterday.', true, true, true],
      })
      await f.screenshot('review.png')
      await btn('Edit purpose').click()
      const purpose = 'Find pilot invitations. Skip scheduling chatter.'
      await f.dialog.getByLabel('What should Sky look for?').fill(purpose)
      await btn('Done').click()
      await btn('‹ Back to interview').click()
      await btn('Change answer 1').click()
      await box.fill('Approval is still pending.')
      await btn('Send').click()
      await f.answer(2, { purpose: 'Old instructions.', actions: ['Request approval'] })
      await btn('Review brief').click()
      await ready.waitFor()
      assert({
        given: 'a corrected answer after editing the search instructions',
        should: 'replace the old answer and preserve the explicit edits',
        actual: [
          f.calls[2]?.input.answers.map((a) => a.answer),
          f.calls[2]?.input.documents?.purpose,
          await f.dialog.getByText(purpose).isVisible(),
          await f.dialog.getByLabel('Timing', { exact: true }).inputValue(),
        ],
        expected: [['Approval is still pending.'], purpose, true, 'this-week'],
      })
      // Lose the save response after the real server persists the project: retry must stay idempotent.
      const payloads: unknown[] = []
      await f.page.route('**/workstreams/_api/create', async (route) => {
        payloads.push(route.request().postDataJSON())
        const saved = await route.fetch()
        if (payloads.length === 1)
          await route.fulfill({ status: 503, json: { message: 'Synthetic response lost after saving.' } })
        else await route.fulfill({ response: saved })
      })
      await ready.click()
      const retrySave = f.dialog.getByRole('button', { name: 'Retry saving', exact: true })
      await retrySave.waitFor()
      assert({
        given: 'a save completed on the server but its response was lost',
        should: 'freeze the pending branch and offer an explicit retry',
        actual: [
          (await f.store.list()).length,
          await btn('‹ Back to interview').isDisabled(),
          await btn('Edit brief').isDisabled(),
        ],
        expected: [1, true, true],
      })
      await retrySave.click()
      await f.dialog.waitFor({ state: 'hidden' })
      const items = await f.store.list()
      assert({
        given: 'retrying the ambiguous save after revisiting and editing steps',
        should: 'send the identical payload and request ID and retain exactly one project with the accepted wording',
        actual: [payloads.length, payloads[1], items.length, items[0]?.outcome, items[0]?.sky.mode, f.errors],
        expected: [2, payloads[0], 1, SUGGESTION, 'off', []],
      })
      const project = items[0]!
      const projectPath = '/projects/' + project.project
      const overview = await readFile(
        path.join(f.store.notebookRoot, project.projectFolder!, '_project', 'overview.md'),
        'utf8',
      )
      const day = await readFile(path.join(f.store.notebookRoot, 'time', dayFile(NOW.slice(0, 10))), 'utf8')
      assert({
        given: 'a save retried from the web builder',
        should: 'log creation once, retain one collection and retire the draft',
        actual: [
          new URL(f.page.url()).pathname,
          overview.includes(SUGGESTION),
          day.split(`projects/${project.project} -> Created`).length - 1,
          (await f.collections.read()).collections.map((c) => [c.projectId, c.purpose]),
          await (await f.page.request.get(new URL('/workstreams/_api/drafts', f.page.url()).href)).json(),
        ],
        expected: [projectPath, true, 1, [[project.id, purpose]], []],
      })
      await f.page.goto(creationLink)
      await f.page.waitForURL('**' + projectPath)
      await f.page.waitForFunction((title) => document.title === 'sky · ' + title, project.title)
      assert({
        given: 'the link copied before the first message',
        should: 'refer to the project that came from that draft, even after a creation retry',
        actual: [project.creationOperationId, (await f.store.list()).length, f.calls.length],
        expected: ['capture:' + new URL(creationLink).pathname.split('/').at(-1), 1, 3],
      })
    } finally {
      await f.cleanup()
    }
  },
)

test(
  {
    name: 'mobile project builder keeps the brief editable and fits the keyboard viewport',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await captureFixture(true, 'dark')
    try {
      await f.page.getByRole('button', { name: '＋ New project', exact: true }).click()
      await f.intention().waitFor()
      await f.screenshot('intro-mobile.png')
      await f.intention().fill(INTENTION)
      await f.screenshot('typed-mobile.png')
      await f.submit(INTENTION)
      await f.answer(0)
      const review = f.dialog.getByRole('button', { name: 'Review brief', exact: true })
      await review.waitFor()
      await f.screenshot('gather-mobile.png')
      await review.click()
      await f.dialog.getByRole('button', { name: 'Edit brief' }).click()
      const outcome = f.dialog.getByRole('textbox', { name: 'Outcome', exact: true })
      await outcome.fill('Ten readers finish the trail.')
      await f.page.setViewportSize({ width: 390, height: 430 })
      await outcome.scrollIntoViewIfNeeded()
      await f.screenshot('edit-mobile.png')
      await f.page.setViewportSize({ width: 390, height: 844 })
      await f.dialog.getByRole('button', { name: 'Preview brief' }).click()
      const ready = f.dialog.getByRole('button', { name: 'Start project', exact: true })
      await ready.scrollIntoViewIfNeeded()
      await f.screenshot('review-mobile.png')
      assert({
        given: 'a mobile brief edited with the keyboard open',
        should: 'preserve edits and keep start reachable with no horizontal scroll or unsolicited save',
        actual: [
          await f.dialog.getByText('Ten readers finish the trail.').isVisible(),
          await ready.isVisible(),
          await f.page.evaluate(() => document.documentElement.scrollWidth),
          (await f.store.list()).length,
          f.errors,
        ],
        expected: [true, true, 390, 0, []],
      })
    } finally {
      await f.cleanup()
    }
  },
)

test(
  {
    name: 'new work joins a manually arranged group and clears filters from a zoomed-out canvas',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const f = await captureFixture()
    const arranged = {
      'pilot-scope': { x: 4480, y: -1440, order: 0, color: 'mint' },
      'pilot-launch': { x: 4480, y: -1261, order: 1, color: 'violet' },
      'pilot-followup': { x: 4480, y: -1082, order: 2, color: 'blue' },
    }
    const status = async (): Promise<WorkstreamReport> =>
      (await f.page.request.get(new URL('/workstreams/_api/status', f.page.url()).href)).json()
    try {
      for (const [id, position] of Object.entries(arranged)) {
        await f.store.create(
          {
            id,
            title: id.replaceAll('-', ' '),
            outcome: 'Advance the Atlas pilot.',
            ...(id === 'pilot-scope'
              ? { stakeholders: [{ id: 'jane-doe', name: 'Jane Doe', role: 'Owner', contact: '' }] }
              : {}),
          },
          NOW,
        )
        const moved = await f.page.request.put(new URL('/workstreams/_api/layout', f.page.url()).href, {
          data: { id, ...position },
        })
        if (!moved.ok()) throw new Error('Could not arrange the synthetic project group.')
      }
      const before = await status()
      await f.page.evaluate(() => {
        localStorage.setItem('sky-workstreams-view', 'map')
        localStorage.setItem('sky-workstreams-camera-map', JSON.stringify({ x: -4000, y: 1700, zoom: 1 }))
      })
      await f.page.reload()
      await f.page.getByRole('button', { name: '＋ New project', exact: true }).click()
      await f.intention().fill('Prepare the Atlas customer workshop over the next few weeks.')
      await f.dialog.getByRole('button', { name: 'Send', exact: true }).click()
      await f.answer(0, { horizon: 'few-weeks', horizonLabel: 'A few weeks' })
      await f.dialog.getByRole('button', { name: 'Review brief', exact: true }).click()
      await f.dialog.getByRole('checkbox', { name: 'Let Sky check in and prepare next steps', exact: true }).uncheck()
      const creation = f.page.waitForResponse(
        (value) => value.url().endsWith('/workstreams/_api/create') && value.request().method() === 'POST',
      )
      await f.dialog.getByRole('button', { name: 'Start project', exact: true }).click()
      const created = (await (await creation).json()) as WorkstreamRecord & {
        position?: WorkstreamReport['layout'][string]
      }
      await f.dialog.waitFor({ state: 'hidden' })
      const card = `.sky-workstreams-card[data-workstream="${created.id}"]`
      await visibleCanvasItem(f.page, card, true)
      const initial = await status()
      const position = initial.layout[created.id]
      assert({
        given: 'three projects manually stacked far from the default canvas origin',
        should: 'persist the new placement before revealing the created card and return that exact placement',
        actual: [Boolean(position), created.position, f.calls.length],
        expected: [true, position, 1],
      })
      if (!position) throw new Error('The newly created project has no saved canvas position.')
      const dimensions = await f.page.locator(card).evaluate((element) => ({
        width: (element as HTMLElement).offsetWidth,
        height: (element as HTMLElement).offsetHeight,
      }))
      const gaps = Object.values(arranged).map((old) => {
        const horizontal = Math.max(old.x - position.x - dimensions.width, position.x - old.x - dimensions.width, 0)
        const vertical = Math.max(old.y - position.y - dimensions.height, position.y - old.y - dimensions.height, 0)
        return Math.hypot(horizontal, vertical)
      })
      assert({
        given: 'the real card dimensions and the group’s saved positions',
        should: 'place new work adjacent to the group with separation from every existing card',
        actual: [Math.min(...gaps) <= 100, gaps.every((gap) => gap >= 40)],
        expected: [true, true],
      })
      assert({
        given: 'creation beside an existing arrangement',
        should: 'retain every prior coordinate, color, order, and canonical work revision',
        actual: [
          Object.fromEntries(Object.keys(arranged).map((id) => [id, initial.layout[id]])),
          initial.items.filter((item) => item.id in arranged).map((item) => [item.id, item.revision]),
        ],
        expected: [arranged, before.items.map((item) => [item.id, item.revision])],
      })
      const renderedPosition = await f.page.locator(card).evaluate((element) => ({
        x: Number.parseFloat((element as HTMLElement).style.left),
        y: Number.parseFloat((element as HTMLElement).style.top),
      }))
      const mapColor = await f.page.locator(card).evaluate((element) => getComputedStyle(element).backgroundColor)
      assert({
        given: 'the first render after creation',
        should: 'use the saved group placement immediately and inherit the default blue surface',
        actual: [renderedPosition, await f.page.locator(card).getAttribute('data-color')],
        expected: [{ x: position.x, y: position.y }, 'blue'],
      })

      await f.page.reload()
      await visibleCanvasItem(f.page, card, true)
      assert({
        given: 'a reload while the new project remains selected',
        should: 'restore the identical arrangement instead of recomputing a default grid position',
        actual: (await status()).layout,
        expected: initial.layout,
      })
      await f.page.getByRole('button', { name: 'Back to projects', exact: true }).click()
      await f.page.getByRole('button', { name: 'Fit', exact: true }).click()
      for (const id of [...Object.keys(arranged), created.id])
        await visibleCanvasItem(f.page, `.sky-workstreams-card[data-workstream="${id}"]`)
      await f.screenshot('created-near-arranged-group.png')

      await f.page.getByText('Timeline', { exact: true }).click()
      const lane = `.sky-workstreams-lane-label[data-workstream="${created.id}"]`
      await f.page.getByRole('button', { name: 'Fit', exact: true }).click()
      await visibleCanvasItem(f.page, lane)
      assert({
        given: 'the same new project in Timeline',
        should: 'retain the Map card’s default blue background',
        actual: await f.page.locator(lane).evaluate((element) => getComputedStyle(element).backgroundColor),
        expected: mapColor,
      })
      await f.page.getByText('Map', { exact: true }).click()
      await visibleCanvasItem(f.page, card)

      // Creating from a filtered, zoomed-out canvas clears filters and brings the new card into view.
      await f.page.evaluate(() => {
        localStorage.setItem('sky-workstreams-camera-map', JSON.stringify({ x: 18000, y: -12000, zoom: 0.1 }))
      })
      await f.page.reload()
      const search = f.page.getByLabel('Find a project', { exact: true })
      const person = f.page.getByRole('combobox', { name: 'Filter by stakeholder', exact: true })
      await search.fill('pilot scope')
      await person.click()
      await f.page.getByRole('option', { name: 'Jane Doe', exact: true }).click()
      await f.page.getByRole('button', { name: '＋ New project', exact: true }).click()
      await f.intention().fill('Ship a new Atlas milestone over the next few weeks.')
      await f.dialog.getByRole('button', { name: 'Send', exact: true }).click()
      await f.answer(1)
      await f.dialog.getByRole('button', { name: 'Review brief', exact: true }).click()
      await f.dialog.getByRole('checkbox', { name: 'Let Sky check in and prepare next steps', exact: true }).uncheck()
      const filteredCreation = f.page.waitForResponse(
        (value) => value.url().endsWith('/workstreams/_api/create') && value.request().method() === 'POST',
      )
      await f.dialog.getByRole('button', { name: 'Start project', exact: true }).click()
      const revealed = (await (await filteredCreation).json()) as WorkstreamRecord
      await f.dialog.waitFor({ state: 'hidden' })
      await f.page.locator('.sky-workstream-detail').waitFor()
      await f.page.waitForFunction(
        (id) => {
          const canvas = document.querySelector('.sky-workstreams-canvas')
          const el = document.querySelector(`.sky-workstreams-card[data-workstream="${id}"]`)
          if (!canvas || !el) return false
          const viewport = canvas.getBoundingClientRect()
          const rect = el.getBoundingClientRect()
          return (
            rect.width >= Math.min(240, viewport.width * 0.7) &&
            rect.left >= viewport.left &&
            rect.right <= viewport.right &&
            rect.top >= viewport.top &&
            rect.bottom <= viewport.bottom
          )
        },
        revealed.id,
        { timeout: 2000 },
      )
      const selected = await f.page
        .locator(`.sky-workstreams-card[data-workstream="${revealed.id}"]`)
        .getAttribute('data-selected')
      const opened = await f.page.locator('.sky-workstream-detail').isVisible()
      await f.screenshot('project-brief.png')
      await f.page.getByRole('button', { name: 'Map', exact: true }).click()
      await visibleCanvasItem(f.page, `.sky-workstreams-card[data-workstream="${revealed.id}"]`)
      await f.screenshot('created-card-low-zoom-filters.png')
      assert({
        given: 'a new project created through restrictive filters with a far-away, 10% saved camera',
        should: 'clear the filters, bring the complete selected card into view on the map and raise no browser errors',
        actual: [await search.inputValue(), await person.inputValue(), selected, opened, f.errors],
        expected: ['', '', 'true', true, []],
      })
    } finally {
      await f.cleanup()
    }
  },
)

test(
  {
    name: 'project relationships connect real work through canvas gestures, exact required results, and reviewed Sky proposals',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-workstreams-relationships-e2e-'))
    const store = new WorkstreamStore(path.join(root, 'workstreams'), path.join(root, 'state'), root, () =>
      NOW.slice(0, 10),
    )
    const umbrella = await store.create(
      { id: 'program', title: 'Research program', outcome: 'Learn what makes the pilot useful.' },
      NOW,
    )
    const provider = await store.create(
      {
        id: 'widget',
        title: 'Widget research',
        outcome: 'Produce an agreed pilot brief.',
        activities: [
          ActivitySchema.parse({ id: 'brief', title: 'Agree the pilot brief', state: 'ready', start: '2025-03-15' }),
        ],
      },
      NOW,
    )
    const source = await store.create(
      {
        id: 'atlas',
        title: 'Atlas pilot',
        outcome: 'Launch a useful pilot.',
        activities: [
          ActivitySchema.parse({ id: 'launch', title: 'Start the pilot', state: 'ready', start: '2025-03-18' }),
        ],
        proposals: [
          {
            id: 'required-brief',
            kind: 'relation',
            title: 'Clarify the brief the pilot needs',
            reason: 'The pilot needs an agreed scope before it can start.',
            relationKind: 'prerequisite',
            targetId: provider.id,
            activityId: 'launch',
            requiredActivityId: 'brief',
          },
        ],
      },
      NOW,
    )
    const unavailable = async (): Promise<never> => {
      throw new Error('The browser fixture has no external executor.')
    }
    const app = createTestHttpApp([path.join(root, 'workstreams'), path.join(root, 'time')], {
      chat: { createSession: unavailable, timeDir: path.join(root, 'time') },
      workstreams: {
        store,
        now: () => NOW,
        today: () => NOW.slice(0, 10),
        setup: unavailable,
        automation: async () => null,
        draft: unavailable,
        run: unavailable,
        planDay: unavailable,
      },
    })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing fixture server address.')
    const origin = `http://127.0.0.1:${address.port}`
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1900, height: 1100 } })
      page.setDefaultTimeout(10000)
      const errors: string[] = []
      let layoutWrites = 0
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('request', (request) => {
        if (request.method() === 'PUT' && request.url().endsWith('/layout')) layoutWrites++
      })
      await page.goto(`${origin}/projects`)
      const card = (id: string) => page.locator(`.sky-workstreams-card[data-workstream="${id}"]`)
      await card(source.id).waitFor()
      const originalCamera = await page.locator('.sky-canvas-world').getAttribute('style')
      await page.getByRole('button', { name: 'Fit', exact: true }).click()
      await page.waitForFunction(
        (before) => document.querySelector('.sky-canvas-world')?.getAttribute('style') !== before,
        originalCamera,
      )
      const camera = () => page.locator('.sky-canvas-world').getAttribute('style')
      const beforeCamera = await camera()
      await card(source.id).hover()
      const from = await center(
        page.getByRole('button', { name: 'Relate Atlas pilot to another project', exact: true }),
      )
      const to = await center(card(provider.id))
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 8 })
      await page.mouse.up()
      await page.getByRole('dialog', { name: 'Relate projects', exact: true }).waitFor()
      assert({
        given: 'a connector dragged between projects',
        should: 'open a relationship editor without moving, selecting, or mutating the work',
        actual: [layoutWrites, await camera(), page.url(), (await store.get(source.id))!.revision],
        expected: [0, beforeCamera, `${origin}/projects`, source.revision],
      })
      await choose(page, 'Relationship', 'Contributes to')
      await page
        .getByRole('textbox', { name: 'Why this matters', exact: true })
        .fill('The pilot validates the research findings.')
      await page.getByRole('button', { name: 'Add relationship', exact: true }).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      assert({
        given: 'saving a contribution',
        should: 'preserve its direction and explanation',
        actual: (await store.get(source.id))!.relations,
        expected: [
          { targetId: provider.id, kind: 'contributes', reason: 'The pilot validates the research findings.' },
        ],
      })
      await clickEdge(page, /Inspect relationship: Atlas pilot contributes to Widget research/)
      await page.getByRole('dialog', { name: 'Relationship', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Remove relationship', exact: true }).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      assert({
        given: 'removing an inspected line',
        should: 'remove only that relationship',
        actual: [(await store.get(source.id))!.relations, (await store.get(provider.id))!.revision],
        expected: [[], provider.revision],
      })

      await card(source.id).click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Relate to…', exact: true }).click()
      await choose(page, 'Relationship', 'Needs a result from')
      await choose(page, 'Other project', provider.title)
      await choose(page, 'Which activity is waiting?', 'Start the pilot')
      await choose(page, 'Which activity provides the result?', 'Agree the pilot brief')
      await page
        .getByRole('textbox', { name: 'What result is needed?', exact: true })
        .fill('A brief accepted by the pilot team.')
      await page.getByRole('button', { name: 'Add relationship', exact: true }).click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      assert({
        given: 'an activity needing a specific result from other work',
        should: 'save an exact activity prerequisite without adding a generic relationship',
        actual: [(await store.get(source.id))!.activities[0]!.requires, (await store.get(source.id))!.relations],
        expected: [
          [{ workstreamId: provider.id, activityId: 'brief', result: 'A brief accepted by the pilot team.' }],
          [],
        ],
      })

      const phone = await browser.newPage({ viewport: { width: 430, height: 900 }, isMobile: true, hasTouch: true })
      phone.setDefaultTimeout(10000)
      phone.on('pageerror', (error) => errors.push(error.message))
      await phone.goto(`${origin}/projects`)
      await phone.locator(`.sky-workstreams-card[data-workstream="${source.id}"]`).waitFor()
      await phone.getByRole('button', { name: `Project menu for ${source.title}`, exact: true }).click()
      await phone.getByRole('button', { name: 'Relate to…', exact: true }).click()
      await phone.getByRole('dialog', { name: 'Relate projects', exact: true }).waitFor()
      assert({
        given: 'touching the project menu on a phone',
        should: 'open the relationship editor as a bottom sheet',
        actual: await phone.locator('.mantine-Drawer-content').count(),
        expected: 1,
      })
      await choose(phone, 'Relationship', 'Part of')
      await choose(phone, 'Other project', umbrella.title)
      await phone.getByRole('button', { name: 'Add relationship', exact: true }).click()
      await phone.getByRole('dialog').waitFor({ state: 'hidden' })
      assert({
        given: 'choosing a larger project on mobile',
        should: 'save the parent without losing the exact prerequisite',
        actual: [(await store.get(source.id))!.parentId, (await store.get(source.id))!.activities[0]!.requires.length],
        expected: [umbrella.id, 1],
      })
      await phone.close()

      // The canvas remains mounted behind the project while its proposal is reviewed.
      await page.goto(`${origin}/projects/${source.id}`)
      await page.locator('.sky-workstream-detail').waitFor()
      const suggestedLine = page.getByRole('button', {
        name: /Review Sky suggestion: Atlas pilot needs a result from Widget research/,
        includeHidden: true,
      })
      await suggestedLine.waitFor({ state: 'attached' })
      await page.getByRole('button', { name: 'Review relationship', exact: true }).click()
      const review = page.getByRole('dialog', { name: 'Review relationship', exact: true })
      await review.waitFor()
      assert({
        given: 'a typed Sky suggestion, drawn on the map under its open project and reviewed from the project',
        should: 'retain its exact activities while requiring an explicit missing result before Apply',
        actual: [
          await suggestedLine.count(),
          await page.getByRole('combobox', { name: 'Relationship', exact: true }).inputValue(),
          await page.getByRole('combobox', { name: 'Which activity is waiting?', exact: true }).inputValue(),
          await page.getByRole('combobox', { name: 'Which activity provides the result?', exact: true }).inputValue(),
          await page.getByRole('textbox', { name: 'What result is needed?', exact: true }).inputValue(),
          await page.getByRole('button', { name: 'Apply relationship', exact: true }).isDisabled(),
        ],
        expected: [1, 'Needs a result from', 'Start the pilot', 'Agree the pilot brief', '', true],
      })
      await page
        .getByRole('textbox', { name: 'What result is needed?', exact: true })
        .fill('A brief accepted by the pilot team and research lead.')
      await page.getByRole('button', { name: 'Apply relationship', exact: true }).click()
      await review.waitFor({ state: 'hidden' })
      const accepted = (await store.get(source.id))!
      assert({
        given: 'applying an edited Sky relationship proposal',
        should: 'atomically save the reviewed relationship and remove its proposal, retaining other work',
        actual: [
          accepted.relations,
          accepted.proposals,
          accepted.parentId,
          accepted.activities[0]!.requires,
          layoutWrites,
          errors,
        ],
        expected: [
          [],
          [],
          umbrella.id,
          [
            {
              workstreamId: provider.id,
              activityId: 'brief',
              result: 'A brief accepted by the pilot team and research lead.',
            },
          ],
          0,
          [],
        ],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'a project chat combines suggestions and multiline replies without losing edits',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await captureFixture()
    const button = (name: string) => f.dialog.getByRole('button', { name, exact: true })
    const answer = f.dialog.getByRole('textbox', { name: 'Your answer' })
    try {
      await f.page.getByRole('button', { name: '＋ New project', exact: true }).click()
      await f.submit(INTENTION)
      await f.answer(0, {
        question: {
          field: 'situation',
          prompt: QUESTION,
          choices: [
            { label: 'Approval is in', value: 'Approval is in' },
            { label: 'Still waiting', value: 'Still waiting' },
            { label: 'No approval needed', value: 'No approval needed' },
          ],
        },
        goals: ['Invite the first group', 'Get feedback from readers'],
        decisions: ['Which trail should we use?'],
        actions: ['Review the route with the guide.'],
      })
      await answer.waitFor()
      const height = () => answer.evaluate((el) => el.getBoundingClientRect().height)
      const before = await height()
      await answer.click()
      const focused = await height()
      await answer.pressSequentially('For the pilot only.')
      await button('Approval is in').click()
      await f.screenshot('choice.png')
      await answer.press('End')
      await answer.press('Shift+Enter')
      await f.page.keyboard.type('Check again on Friday.')
      const grown = await height()
      await button('Expand editor').click()
      await answer.press('Enter')
      await f.page.keyboard.type('Keep the group small.')
      await f.screenshot('expanded.png')
      await button('Collapse editor').click()
      await button('Edit outcome').click()
      await f.dialog.getByLabel('Outcome', { exact: true }).fill('Invite six people.')
      await button('Done editing outcome').click()
      assert({
        given: 'focus, a typed answer, a suggestion, a line break, and the expanded editor',
        should: 'start at one line, grow with content and wait for Send',
        actual: [
          before === focused,
          focused < 36,
          grown > focused,
          await button('Approval is in').getAttribute('aria-pressed'),
          f.calls.length,
        ],
        expected: [true, true, true, 'true', 1],
      })
      await answer.press('Enter')
      await f.answer(1, {
        question: {
          field: 'outcome',
          prompt: 'Which groups?',
          multiple: true,
          choices: [
            { label: 'Readers', value: 'Readers' },
            { label: 'Guides', value: 'Guides' },
          ],
        },
      })
      await button('Readers').click()
      await button('Guides').click()
      await button('Send').click()
      await f.answer(2)
      await button('Add documents').waitFor()
      await answer.fill('Change the route to the north trail.')
      await button('Review brief').click()
      await f.answer(3)
      await button('Start project').waitFor()
      const first = f.calls[1]!.input
      assert({
        given: 'a combined reply, two selections, and a correction after the final question',
        should: 'carry corrections and paragraphs into later turns and preserve explicit edits in review',
        actual: [
          first.answers[0]?.answer.split(/\n+/),
          first.corrections?.outcome,
          f.calls[2]!.input.answers[1]?.answer.split(/\n+/),
          f.calls[3]!.input.answers[2]?.answer,
          await f.dialog.getByText('Invite six people.', { exact: true }).isVisible(),
          (await f.store.list()).length,
          f.errors,
        ],
        expected: [
          ['Approval is in', 'For the pilot only.', 'Check again on Friday.', 'Keep the group small.'],
          'Invite six people.',
          ['Readers', 'Guides'],
          'Change the route to the north trail.',
          true,
          0,
          [],
        ],
      })
    } finally {
      await f.cleanup()
    }
  },
)

test(
  {
    name: 'a project conversation uses the mobile keyboard for new lines and an editable draft drawer',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await captureFixture(true, 'dark')
    try {
      await f.page.getByRole('button', { name: '＋ New project', exact: true }).click()
      await f.submit(INTENTION)
      await f.answer(0, clarification)
      const reply = f.dialog.getByRole('textbox', { name: 'Your answer' })
      await reply.fill('Approval is in.')
      await reply.press('End')
      await reply.press('Enter')
      await f.page.keyboard.type('The pilot can start.')
      await f.screenshot('answer-mobile.png')
      await f.dialog.getByRole('button', { name: 'Show project draft' }).click()
      const drawer = f.page.getByRole('dialog', { name: 'Project Draft' })
      await drawer.getByRole('button', { name: 'Edit outcome' }).click()
      await drawer.getByLabel('Outcome', { exact: true }).fill('Ready for ten new readers.')
      await f.page.keyboard.press('Escape')
      await drawer.waitFor({ state: 'hidden' })
      await f.dialog.getByRole('button', { name: 'Send', exact: true }).click()
      await f.waitForCalls(2)
      assert({
        given: 'a phone Return and an outcome edit in the drawer',
        should: 'send one answer only after tapping send',
        actual: [f.calls[1]!.input.answers[0]?.answer.split(/\n+/), f.calls[1]!.input.corrections?.outcome, f.errors],
        expected: [['Approval is in.', 'The pilot can start.'], 'Ready for ten new readers.', []],
      })
    } finally {
      await f.cleanup()
    }
  },
)

test(
  {
    name: 'project composer keeps pasted paragraphs and confirms files before copying them',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await captureFixture()
    try {
      await f.page.getByRole('button', { name: '＋ New project', exact: true }).click()
      const input = f.intention()
      await input.click()
      let copied = 0
      f.page.on('request', (req) => {
        if (req.url().endsWith('/collections/_api/project/file')) copied++
      })
      await input.evaluate((el) => {
        const clipboardData = new DataTransfer()
        clipboardData.setData('text/plain', 'Launch the guide.\n\nReach twelve readers.')
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
      })
      await input.evaluate((el) => {
        const clipboardData = new DataTransfer()
        clipboardData.items.add(new File(['Trail details.'], 'Guide.md', { type: 'text/markdown' }))
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
      })
      const copy = f.dialog.getByRole('button', { name: 'Copy and attach' })
      await copy.waitFor()
      const send = f.dialog.getByRole('button', { name: 'Send', exact: true })
      assert({
        given: 'a pasted document',
        should: 'wait for a choice before saving a copy',
        actual: [copied, await send.isDisabled()],
        expected: [0, true],
      })
      await copy.click()
      await f.dialog.getByRole('button', { name: '1 document' }).waitFor()
      await send.click()
      await f.waitForCalls(1)
      assert({
        given: 'the owner accepts the file and sends the text',
        should: 'include the clip and preserve the paragraphs as one request',
        actual: [copied, f.calls[0]?.input.intent.split(/\n+/), f.calls[0]?.input.documents?.include.length, f.errors],
        expected: [1, ['Launch the guide.', 'Reach twelve readers.'], 1, []],
      })
    } finally {
      await f.cleanup()
    }
  },
)
