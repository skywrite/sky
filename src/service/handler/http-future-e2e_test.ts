// Run with SKY_BROWSER_TESTS=1 bun test service/handler/http-future-e2e_test.ts.
import { mkdir, readdir, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { type Browser, chromium, type Page } from 'playwright'
import { TRACKING_TODAY } from '#lib/tracking/testHelpers.ts'
import { dayActionDir, dayFile, readDay } from '#shared/nbfs/mod.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { PlainDateTime, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { ownQuestion } from './future/guidance.ts'
import { futureFixture } from './future/testHelpers.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'

type Fixture = Awaited<ReturnType<typeof futureFixture>>

/** Serve a test notebook's app and open a browser on it. */
async function open(f: Fixture, withReview = false) {
  const unavailable = async () => {
    throw new Error('This fixture never starts a chat.')
  }
  const app = createTestHttpApp(
    [path.join(f.root, 'time'), path.join(f.root, 'goals'), path.join(f.root, 'decisions')],
    {
      now: () => new ZonedDateTime(new PlainDateTime('08:15', TRACKING_TODAY), 'America/Chicago'),
      userDataDir: path.join(f.root, '.state'),
      dayReview: withReview
        ? {
            status: async () => ({ pending: null, supported: true }),
            acknowledge: async () => {},
            recaps: async () => [],
            recap: unavailable,
            summarize: unavailable,
          }
        : undefined,
      future: { store: f.store, wizard: f.wizard, review: f.review },
      tracking: { store: f.tracking.store },
      chat: { timeDir: path.join(f.root, 'time'), createSession: unavailable },
    },
  )
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing browser test server address.')
  let browser: Browser | undefined
  const close = async () => {
    await browser?.close()
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    await f.dispose()
  }
  try {
    browser = await chromium.launch({ headless: true, executablePath: env.get('SKY_BROWSER_EXECUTABLE') || undefined })
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } })
    context.setDefaultTimeout(10000)
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const shots = env.get('SKY_FUTURE_SCREENSHOTS')
    if (shots) await mkdir(shots, { recursive: true })
    const shot = async (name: string) => {
      if (shots)
        await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true, animations: 'disabled' })
    }
    const waitForTitle = (title: string) => page.waitForFunction((expected) => document.title === expected, title)
    return { page, origin: `http://127.0.0.1:${address.port}`, errors, shot, waitForTitle, close }
  } catch (error) {
    await close()
    throw error
  }
}

/** The wizard's controls, as a person finds them: a choice by its title, a chip by its words, a step by its question. */
function wizardControls(page: Page) {
  const step = (name: string) => page.getByRole('heading', { level: 2, name, exact: true })
  return {
    step,
    choice: (title: string) => page.locator('.sky-wizard-opt').filter({ hasText: title }).first(),
    chip: (name: string) => page.getByRole('radio', { name, exact: true }),
    ticked: () => page.locator('.sky-wizard-opt[aria-checked="true"] .sky-wizard-opt-title').allInnerTexts(),
    typed: () => page.locator('.sky-wizard-own textarea'),
    use: () => page.getByRole('button', { name: 'Use this', exact: true }).click(),
    go: () => page.getByRole('button', { name: 'Continue', exact: true }).click(),
    /** Continue, and wait for the next step's question. */
    on: async (name: string) => {
      await page.getByRole('button', { name: 'Continue', exact: true }).click()
      await step(name).waitFor()
    },
  }
}
const flat = (text: string) => text.replace(/\s+/g, ' ').trim()

test(
  {
    name: 'Day Review links to a proposed call and removes the link after confirmation in the other tab',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const day = '2030-06-17'
    const quote = 'I registered for the park race.'
    const f = await futureFixture({
      assess: async () => ({
        calls: [
          { name: 'Which-Race', decision: 'Run the park race.', when: day, why: '', sources: [{ source: 0, quote }] },
        ],
      }),
    })
    await f.tracking.put(
      path.join('time', dayFile(day)),
      '---\nstarted: 08:00\ntz: America/Chicago\n---\n\n## Professional Todos\n\n- Order snacks\n',
    )
    await f.tracking.put(path.join('time', dayActionDir('message', day), 'Sign-Up.md'), quote)
    const { page, origin, errors, shot, close } = await open(f, true)
    try {
      await page.goto(`${origin}/${day}?review=${day}`)
      const dialog = page.getByRole('dialog', { name: `Review ${day}` })
      const link = dialog.getByRole('link', { name: /Review 1 decision/ })
      await link.waitFor()
      await shot('34-review')
      const [other] = await Promise.all([page.context().waitForEvent('page'), link.click()])
      await other.getByRole('button', { name: 'Confirm decision' }).click()
      await other.locator('.sky-record-notice').waitFor()
      await other.close()
      await link.waitFor({ state: 'detached' })
      const detail = (await f.store.decision('Which-Race')).decision
      assert({
        given: 'a suggestion during Day Review, confirmed in Decisions',
        should: 'record the call on its date and leave the review open in the original tab',
        actual: [detail.state, detail.since, await dialog.isVisible(), errors],
        expected: ['decided', day, true, []],
      })
    } finally {
      await close()
    }
  },
)

test(
  {
    name: 'Decisions lets the person review evidence or record a call directly without the wizard',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const quote = 'I signed up for the city race.'
    const f = await futureFixture({
      assess: async () => ({
        calls: [
          {
            name: 'Which-Race',
            decision: 'Enter the city race.',
            when: '2030-06-17',
            why: 'The course is flat.',
            sources: [{ source: 0, quote }],
          },
        ],
      }),
    })
    await f.tracking.put(path.join('time', dayActionDir('meeting', '2030-06-17'), 'Running.md'), quote)
    await f.tracking.put(
      path.join('time', dayFile('2030-03-02')),
      '# 2030-03-02\n\n## Personal Complete\n\n- 09:00 > decisions/Which-Race -> Identified | Choose a race\n',
    )
    const { page, origin, errors, shot, waitForTitle, close } = await open(f)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    try {
      await page.goto(`${origin}/future/decisions`)
      await waitForTitle('sky · Decisions')
      await button('Check recent notes').click()
      const proposal = page.locator('.sky-record-proposal')
      await proposal.waitFor()
      await shot('30-proposal')
      await proposal.getByRole('button', { name: 'Edit' }).click()
      await waitForTitle('sky · Mark as decided · Which race to enter')
      const dialog = page.getByRole('dialog', { name: 'Mark as decided' })
      const what = dialog.getByLabel('What did you decide?')
      const when = dialog.getByLabel('When did you decide?')
      await shot('31-edit-proposal')
      assert({
        given: 'recent meeting notes with a possible call',
        should: 'show an editable suggestion with a link to the quoted source, and leave the choice open',
        actual: [
          await what.inputValue(),
          await when.inputValue(),
          await dialog.getByLabel('Why? (optional)').inputValue(),
          (await dialog.locator('a').getAttribute('href'))?.includes('Running.md'),
          (await dialog.innerText()).includes(quote),
          (await f.store.decision('Which-Race')).decision.state,
        ],
        expected: ['Enter the city race.', '2030-06-17', 'The course is flat.', true, true, 'open'],
      })
      await button('Cancel').click()
      await waitForTitle('sky · Decisions')
      await button('Still deciding').click()
      await proposal.waitFor({ state: 'detached' })
      await button('Mark as decided').click()
      await dialog.waitFor()
      assert({
        given: 'the person dismissed the proposed call and opened the form from the list',
        should: 'start blank and require the person’s decision',
        actual: [await what.inputValue(), await when.inputValue(), await button('Save decision').isDisabled()],
        expected: ['', TRACKING_TODAY, true],
      })
      await button('Cancel').click()
      await page.getByRole('link', { name: 'Which race to enter' }).click()
      await waitForTitle('sky · Which race to enter')
      await page.setViewportSize({ width: 390, height: 844 })
      await button('Mark as decided').click()
      await waitForTitle('sky · Mark as decided · Which race to enter')
      await what.fill('Enter the trail race.')
      await when.fill('2030-06-16')
      assert({
        given: 'an open decision already logged on its original day',
        should: 'let the person record the call without choosing a category again',
        actual: await dialog.getByText(/Part of life|Personal|Professional/).count(),
        expected: 0,
      })
      await dialog.getByLabel('Add a first step to today’s list').check()
      await dialog.getByLabel('What’s the first step?').fill('Find the trail map')
      await shot('32-record-mobile')
      await button('Save decision').click()
      await waitForTitle('sky · Which race to enter')
      await page.locator('.sky-decision-title [data-state="decided"]').waitFor()
      const loggedIn = async (day: string, words: string) =>
        (await readDay(day, f.store.dirs.timeDir)).lists.find((list) => list.items.some((item) => item.includes(words)))
          ?.title
      assert({
        given: 'a personal decision saved with a past date and a first step today',
        should: 'use the original category for both entries',
        actual: [
          await loggedIn('2030-06-16', 'decisions/Which-Race -> Decided'),
          await loggedIn(TRACKING_TODAY, 'Find the trail map'),
        ],
        expected: ['Personal Complete', 'Personal Todos'],
      })
      await shot('33-recorded-mobile')
      await page.reload()
      await waitForTitle('sky · Which race to enter')
      await page.getByText('Enter the trail race.', { exact: true }).waitFor()
      await page.goBack()
      await waitForTitle('sky · Decisions')
      await button('Show 2 decided').click()
      await page.getByRole('link', { name: 'Which race to enter' }).waitFor()
      await page.goForward()
      await waitForTitle('sky · Which race to enter')
      const detail = (await f.store.decision('Which-Race')).decision
      assert({
        given: 'a manual call saved on the detail page, with a first step',
        should: 'show the chosen date, leave the first step open and keep the same address on reload and navigation',
        actual: [detail.since, detail.firstStep, detail.actioned, await button('Mark as decided').count(), errors],
        expected: ['2030-06-16', 'Find the trail map', null, 0, []],
      })
    } finally {
      await close()
    }
  },
)

/** The decision file whose text holds `words`, as its path under decisions/ and its text. */
async function decisionFile(root: string, words: string): Promise<{ file: string; text: string } | undefined> {
  const dir = path.join(root, 'decisions')
  for (const file of (await readdir(dir, { recursive: true })).filter((name) => name.endsWith('.md')).sort()) {
    const text = await readFile(path.join(dir, file), 'utf8')
    if (text.includes(words)) return { file, text }
  }
  return undefined
}

test(
  {
    name: 'Done Today opens the goal from each entry even after the file moves',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await futureFixture({ goals: false })
    const { page, origin, errors, waitForTitle, close } = await open(f)
    try {
      await f.post('/goals', { title: 'Launch Atlas', category: 'Professional' })
      await f.post('/goals/Launch-Atlas/close', { ending: 'reached' })
      await page.goto(`${origin}/${TRACKING_TODAY}`)
      const dayTitle = 'sky · Tuesday, June 18, 2030 · Day Record'
      await waitForTitle(dayTitle)
      const created = page.getByRole('link', { name: 'Created goal · Launch Atlas' })
      const reached = page.getByRole('link', { name: 'Reached goal · Launch Atlas' })
      assert({
        given: 'a Professional goal created and reached on the same day',
        should: 'link both entries to its permanent page in Future',
        actual: [await created.getAttribute('href'), await reached.getAttribute('href')],
        expected: ['/future/goals/Launch-Atlas', '/future/goals/Launch-Atlas'],
      })
      await created.click()
      await waitForTitle('sky · Launch Atlas')
      await page.goBack()
      await waitForTitle(dayTitle)
      await reached.waitFor()
      await page.goForward()
      await waitForTitle('sky · Launch Atlas')
      assert({
        given: 'a return to the day and forward to the goal',
        should: 'reopen the same goal without browser errors',
        actual: [new URL(page.url()).pathname, errors],
        expected: ['/future/goals/Launch-Atlas', []],
      })
    } finally {
      await close()
    }
  },
)

test(
  {
    name: 'Future shows each goal, opens a goal, and edits its number, checkpoints and a new goal from the real UI',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 150000,
  },
  async () => {
    const f = await futureFixture()
    const { page, origin, errors, shot, waitForTitle, close } = await open(f)
    try {
      await page.goto(`${origin}/future`)
      const marathon = page.getByRole('region', { name: 'Run a marathon' })
      await marathon.waitFor()
      await shot('01-goals')
      assert({
        given: 'the Future area opened from its address',
        should: 'name the area in the tab, and sit second in the sidebar, right under Today',
        actual: [
          await page.title(),
          (await page.locator('.sky-side-primary').allInnerTexts()).slice(0, 3),
          await page.locator('.sky-side-primary[aria-current="page"]').innerText(),
        ],
        expected: ['sky · Future', ['Today', 'Future', 'Chat'], 'Future'],
      })
      assert({
        given: 'a goal with a number, a decision in force across two goals, and a goal whose tracker is gone',
        should: 'say where the first stands, list the decision once, and offer the other a way to fix its number',
        actual: [
          (await marathon.locator('.sky-future-stand').first().innerText()).replace(/\s+/g, ' '),
          await marathon.locator('.sky-future-track-cap').innerText(),
          (await marathon.locator('.sky-future-ties dt').allInnerTexts()).join(', '),
          (await page.locator('.sky-future-panel li').innerText()).replace(/\s+/g, ' '),
          (
            await page.getByRole('region', { name: 'Learn Spanish' }).locator('.sky-future-stand').first().innerText()
          ).replace(/\s+/g, ' '),
        ],
        expected: [
          '14 mi on Jun 17 12.2 mi to go 108 days left',
          '40% of the way there. 31% of the time is gone (the dark mark).',
          'Smaller Goals, To Decide, Habits, Ideas, Decided',
          'No late nights before a long run In force since Mar 2. Serves Learn Spanish and Run a marathon.',
          'This goal follows "vocabulary", which is not in Tracking any more. Choose another number',
        ],
      })

      await marathon.getByRole('link', { name: 'Run a marathon' }).click()
      await waitForTitle('sky · Run a marathon')
      await page.locator('.sky-future-chart svg').waitFor()
      await shot('02-goal')
      assert({
        given: 'the goal opened from the Goals view',
        should: 'show its number, its chart, its checkpoints and everything tied to it',
        actual: [
          new URL(page.url()).pathname,
          (await page.locator('.sky-future-stats strong').allInnerTexts()).join(' | '),
          await page.locator('.sky-future-chart svg').getAttribute('aria-label'),
          (await page.locator('.sky-future-section h2').allInnerTexts()).map((text) => text.replace(/\s*\d+$/, '')),
          (await page.locator('.sky-future-state').allInnerTexts()).join(', '),
        ],
        expected: [
          '/future/goals/Run-a-Marathon',
          '14 mi | +8 mi | 12.2 mi',
          'Long run since May 1, 14 mi on Jun 17, toward 26.2 mi',
          [
            'Checkpoints',
            'Smaller Goals',
            'In Force',
            'To Decide',
            'Habits That Move It',
            'Ideas',
            'Decided',
            'In Your Words',
          ],
          'Reached, Missed, Still ahead',
        ],
      })

      await page.getByLabel('Number', { exact: true }).fill('18')
      await page.getByLabel('By', { exact: true }).fill('2030-07-15')
      await page.getByRole('button', { name: 'Add checkpoint' }).click()
      await page.locator('.sky-future-row', { hasText: '18 mi by Jul 15' }).waitFor()
      await page.getByRole('button', { name: 'Remove the checkpoint on Jun 10' }).click()
      await page.locator('.sky-future-row', { hasText: '20 mi by Jun 10' }).waitFor({ state: 'detached' })
      assert({
        given: 'a checkpoint added and another removed on the goal page',
        should: 'change those lines of the goal file and nothing else in the list',
        actual: (await f.goalFile('Run-a-Marathon')).match(/checkpoints:\n(?: {2}- .*\n)+/)?.[0],
        expected: 'checkpoints:\n  - 10 by 2030-06-01\n  - 18 by 2030-07-15\n  - 22 by 2030-09-01\n',
      })

      await page.getByRole('button', { name: 'Change the number' }).click()
      const dialog = page.getByRole('dialog', { name: 'Change the number' })
      await dialog.getByLabel('What should it reach?').fill('30')
      await dialog.getByRole('button', { name: 'Save' }).click()
      await dialog.waitFor({ state: 'detached' })
      await page.locator('.sky-future-stats em', { hasText: '30 mi by Oct 4' }).waitFor()
      assert({
        given: 'a new target saved from the dialog',
        should: 'write it to the goal file and show the new distance to go',
        actual: [
          /\ntarget: 30\n/.test(await f.goalFile('Run-a-Marathon')),
          (await page.locator('.sky-future-stats strong').allInnerTexts()).at(-1),
        ],
        expected: [true, '16 mi'],
      })

      await page.getByRole('link', { name: 'Future', exact: true }).click()
      await waitForTitle('sky · Future')
      await page.goBack()
      await waitForTitle('sky · Run a marathon')
      await page.goForward()
      await waitForTitle('sky · Future')

      await page.getByRole('button', { name: 'Add a goal' }).click()
      const add = page.getByRole('dialog', { name: 'Add a goal' })
      await add.getByLabel('What do you want?').fill('Read 20 books')
      await add.getByLabel('By when?').fill('2030-12-31')
      await add.getByText('Professional', { exact: true }).click()
      await add.getByLabel('Why does it matter?').fill('Read more than I scroll.')
      await shot('03-add-goal')
      await add.getByRole('button', { name: 'Add goal' }).click()
      await waitForTitle('sky · Read 20 books')
      await page.getByRole('heading', { name: 'No number connected' }).waitFor()
      await shot('04-new-goal')
      assert({
        given: 'a goal added from the dialog',
        should: 'open its page, with its date and no number yet, and write its file',
        actual: [
          new URL(page.url()).pathname,
          (await page.locator('.sky-future-sub').innerText()).replace(/\s+/g, ' '),
          await f.goalFile('Read-20-books'),
        ],
        expected: [
          '/future/goals/Read-20-books',
          'Professional By Dec 31 196 days left',
          '---\ntitle: Read 20 books\ncategory: Professional\ndue: 2030-12-31\ncreated: 2030-06-18\nupdated: 2030-06-18\n---\n\n# Read 20 books\n\nRead more than I scroll.\n',
        ],
      })

      await page.getByRole('button', { name: 'Connect a number' }).click()
      const connect = page.getByRole('dialog', { name: 'Connect a number' })
      await connect.getByLabel('Which number?').selectOption({ label: 'Long run' })
      await connect.getByLabel('What should it reach?').fill('20')
      await connect.getByRole('button', { name: 'Connect' }).click()
      await connect.waitFor({ state: 'detached' })
      // The goal was written today and nothing is recorded today yet: the number is connected, with nothing to draw.
      await page.getByText('Nothing recorded since Jun 18').waitFor()

      await page.goto(`${origin}/future/goals/No-Such-Goal`)
      await page.getByRole('heading', { name: 'This goal isn’t here' }).waitFor()
      assert({
        given: 'the address of a goal that does not exist',
        should: 'say so, keep the area in the tab, and offer the way back',
        actual: [await page.title(), await page.getByRole('button', { name: 'See your goals' }).isVisible()],
        expected: ['sky · Future', true],
      })

      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${origin}/future/goals/Run-a-Marathon`)
      await page.locator('.sky-future-chart svg').waitFor()
      await shot('05-goal-phone')
      await page.goto(`${origin}/future`)
      await marathon.waitFor()
      await shot('06-goals-phone')
      assert({
        given: 'the goal page and the Goals view at phone width',
        should: 'fit the screen without scrolling sideways, and report no page errors',
        actual: [await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), errors],
        expected: [true, []],
      })
    } finally {
      await close()
    }
  },
)

test(
  {
    name: 'Future on a notebook with no goals offers the first one',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await futureFixture({ goals: false })
    const { page, origin, errors, shot, close } = await open(f)
    try {
      await page.goto(`${origin}/future`)
      await page.getByRole('heading', { name: 'Start with one goal' }).waitFor()
      await shot('07-no-goals')
      await page.getByRole('button', { name: 'Add a goal' }).click()
      const add = page.getByRole('dialog', { name: 'Add a goal' })
      await add.getByLabel('What do you want?').fill('Learn to sail')
      await add.getByRole('button', { name: 'Add goal' }).click()
      await page.getByRole('heading', { name: 'Learn to sail', level: 1 }).waitFor()
      assert({
        given: 'a notebook with no goals, and a first goal added from the empty page',
        should: 'open the new goal, named in the tab, with no page errors',
        actual: [await page.title(), new URL(page.url()).pathname, errors],
        expected: ['sky · Learn to sail', '/future/goals/Learn-to-sail', []],
      })
    } finally {
      await close()
    }
  },
)

test(
  {
    name: 'Future asks when a goal is reached or its date has passed, closes it, lists it among past goals, and reopens it',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 120000,
  },
  async () => {
    const f = await futureFixture()
    // One goal already past its target, and one whose date has gone by.
    await f.post('/goals/Run-a-Marathon/number', {
      track: 'long-run',
      target: 12,
      due: '2030-10-04',
      start: '2030-05-01',
    })
    await f.post('/goals/Weekly-Long-Runs/date', { due: '2030-06-01' })
    const { page, origin, errors, shot, waitForTitle, close } = await open(f)
    try {
      await page.goto(`${origin}/future`)
      const marathon = page.getByRole('region', { name: 'Run a marathon' })
      const weekly = page.getByRole('region', { name: 'A long run every week' })
      const past = page.getByRole('region', { name: 'Past Goals' })
      await past.waitFor()
      assert({
        given: 'a goal past its target, a goal past its date, and a goal reached last year',
        should: 'ask about the first two where they are listed, and show the third among past goals',
        actual: [
          await marathon.getByRole('link', { name: 'You’re there. Close this goal' }).isVisible(),
          await weekly.getByRole('link', { name: 'Its date has passed. Close it or move the date' }).isVisible(),
          (await past.locator('.sky-future-row').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ')),
        ],
        expected: [true, true, ['Run a 5k Ended at 3.1 mi Reached Sep 1, 2029']],
      })

      await weekly.getByRole('link', { name: 'Its date has passed. Close it or move the date' }).click()
      await waitForTitle('sky · A long run every week')
      await page.getByRole('heading', { name: 'The date has passed' }).waitFor()
      await page.getByRole('button', { name: 'Move the date' }).click()
      const move = page.getByRole('dialog', { name: 'Move the date' })
      await move.getByLabel('By when?').fill('2030-12-01')
      await move.getByRole('button', { name: 'Save' }).click()
      await move.waitFor({ state: 'detached' })
      await page.getByRole('heading', { name: 'The date has passed' }).waitFor({ state: 'detached' })
      assert({
        given: 'the date moved from the question on the goal page',
        should: 'write the new date and stop asking',
        actual: [
          /\ndue: 2030-12-01\n/.test(await f.goalFile('Weekly-Long-Runs')),
          (await page.locator('.sky-future-sub').innerText()).replace(/\s+/g, ' '),
        ],
        expected: [true, 'Personal By Dec 1 166 days left Serves Run a marathon'],
      })

      await page.goto(`${origin}/future/goals/Run-a-Marathon`)
      await page.getByRole('heading', { name: 'You’re there' }).waitFor()
      await page.getByRole('button', { name: 'Close as reached' }).click()
      const dialog = page.getByRole('dialog', { name: 'Close this goal' })
      await dialog.getByLabel('Anything to remember?').fill('Long runs every week did it.')
      await shot('08-close-goal')
      assert({
        given: 'the close dialog opened from "You’re there"',
        should: 'already say the goal was reached, today',
        actual: [
          await dialog.getByRole('radio', { name: /Reached/ }).isChecked(),
          await dialog.getByLabel('When did it end?').inputValue(),
        ],
        expected: [true, '2030-06-18'],
      })
      await dialog.getByRole('button', { name: 'Close goal' }).click()
      await dialog.waitFor({ state: 'detached' })
      await page.getByRole('button', { name: 'Reopen' }).waitFor()
      await shot('09-closed-goal')
      const filed = await f.goalFile('Run-a-Marathon', 'reached/2030')
      assert({
        given: 'the goal closed as reached',
        should: 'keep its page open as a past goal, and file it with the day, the last reading and the line',
        actual: [
          await page.title(),
          (await page.locator('.sky-future-sub').innerText()).replace(/\s+/g, ' '),
          await page.getByRole('button', { name: 'Close this goal' }).count(),
          await page.getByRole('button', { name: 'Add checkpoint' }).count(),
          filed.match(/\nended: .*\nfinal: .*\n/)?.[0],
          filed.endsWith('\n\n## How it ended\n\nLong runs every week did it.\n'),
        ],
        expected: [
          'sky · Run a marathon',
          'Personal Reached on Jun 18 By Oct 4',
          0,
          0,
          '\nended: 2030-06-18\nfinal: 14 mi\n',
          true,
        ],
      })

      await page.getByRole('link', { name: 'Future', exact: true }).click()
      await waitForTitle('sky · Future')
      await past.locator('.sky-future-row').nth(1).waitFor()
      await shot('10-past-goals')
      assert({
        given: 'the Goals view after closing',
        should: 'take the goal off the active ones and list it first among past goals',
        actual: [
          await marathon.count(),
          (await past.locator('.sky-future-row').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ')),
        ],
        expected: [0, ['Run a marathon Ended at 14 mi Reached Jun 18', 'Run a 5k Ended at 3.1 mi Reached Sep 1, 2029']],
      })

      await past.getByRole('link', { name: 'Run a marathon' }).click()
      await waitForTitle('sky · Run a marathon')
      await page.getByRole('button', { name: 'Reopen' }).click()
      await page.getByRole('button', { name: 'Close this goal' }).waitFor()
      const reopened = await f.goalFile('Run-a-Marathon')
      assert({
        given: 'the past goal reopened from its page',
        should: 'bring it back among the active goals without its ending, with no page errors',
        actual: [/\n(ended|final): /.test(reopened), reopened.includes('Long runs every week did it.'), errors],
        expected: [false, true, []],
      })
    } finally {
      await close()
    }
  },
)

test(
  {
    name: 'Future lists decisions and works one through the wizard: checks first, picks it up later, and saves the call',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 180000,
  },
  async () => {
    const f = await futureFixture()
    const { page, origin, errors, shot, waitForTitle, close } = await open(f)
    const { step, choice, chip, ticked, typed, use, go, on } = wizardControls(page)
    try {
      await page.goto(`${origin}/future`)
      await page.getByRole('link', { name: /^Decisions/ }).click()
      await waitForTitle('sky · Decisions')
      const rows = (name: string) => page.getByRole('region', { name }).locator('.sky-future-row')
      await rows('To Decide').first().waitFor()
      await shot('11-decisions')
      const tab = (await page.getByRole('link', { name: /^Decisions/ }).innerText()).replace(/\s+/g, ' ')
      const hidden = await page.getByRole('region', { name: 'Decided' }).count()
      await page.getByRole('button', { name: 'Show 1 decided' }).click()
      await rows('Decided').first().waitFor()
      assert({
        given: 'the Decisions tab with an open decision, one in force and one made',
        should:
          'list the open one and the one in force with their goals and dates, count only those on the tab, and keep the made one out of the way until asked for',
        actual: [
          new URL(page.url()).pathname,
          (await rows('To Decide').allInnerTexts()).map(flat),
          (await rows('In Force').allInnerTexts()).map(flat),
          tab,
          hidden,
          (await rows('Decided').allInnerTexts()).map(flat),
          await page.getByRole('button', { name: 'Hide decided' }).isVisible(),
        ],
        expected: [
          '/future/decisions',
          ['Which race to enter Weighs on Run a marathon Open since Mar 2 Mark as decided'],
          ['No late nights before a long run Weighs on Learn Spanish and Run a marathon Since Mar 2'],
          'Decisions2',
          0,
          ['Hire a coach Weighs on Run a marathon Decided Apr 1'],
          true,
        ],
      })

      await page.getByRole('button', { name: 'Add a decision' }).click()
      await waitForTitle('sky · New Decision')
      await choice('No senior hires before the Series B closes').waitFor()
      await shot('12-wizard-start')
      const found = (await page.locator('.sky-wizard-opt').allInnerTexts()).map(flat)
      const blocked = await page.getByRole('button', { name: 'Continue', exact: true }).isDisabled()
      await choice('Hire a VP of Sales now, or after the October launch').click()
      const stands = await chip('I’m still deciding').getAttribute('aria-checked')
      await on('Which of these are you deciding?')
      // The decision keeps the person's words until they choose a wording.
      await waitForTitle('sky · Hire a VP of Sales now, or after the October launch')
      assert({
        given: 'Add a decision',
        should:
          'offer the decisions Sky found that are not written down yet, each marked open or made, wait for a pick, and open the wizard on what Sky thought through',
        actual: [
          found,
          blocked,
          stands,
          /^\/future\/decisions\/new\/[0-9a-f-]{36}$/.test(new URL(page.url()).pathname),
          f.thought,
        ],
        expected: [
          [
            'Hire a VP of Sales now, or after the October launch You went back and forth on this in your journal on Jun 12. Still deciding',
            'No senior hires before the Series B closes You told the leadership meeting on Mar 12. Looks decided',
          ],
          true,
          'true',
          true,
          [{ statement: 'Hire a VP of Sales now, or after the October launch', decided: false }],
        ],
      })

      // Talking it through opens a Sky chat named for this run, beside the wizard.
      const [chat] = await Promise.all([
        page.context().waitForEvent('page'),
        page.getByRole('button', { name: 'Talk it through' }).click(),
      ])
      const run = new URL(page.url()).pathname.split('/').at(-1)
      // The tab opens blank and is pointed at the chat once the page knows which one to open.
      await chat.waitForURL('**/thread/decision-**')
      const talk = new URL(chat.url())
      const lead = chat.getByText('About the decision “Hire a VP of Sales now, or after the October launch”:')
      await lead.waitFor()
      await chat.close()
      await page.bringToFront()

      // Once that chat was closed and filed, talking it through reopens the filed conversation.
      f.filedChats.set(run!, 'time/2030/W25/06-18/actions/ai-chats/09-00_Who-signs-first.md')
      let reopening: unknown
      await page.route('**/chat/open', async (route) => {
        reopening = route.request().postDataJSON()
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: '{"id":"reopened-chat","opened":true}',
        })
      })
      const [again] = await Promise.all([
        page.context().waitForEvent('page'),
        page.getByRole('button', { name: 'Talk it through' }).click(),
      ])
      await again.waitForURL('**/thread/reopened-chat**')
      const reopened = new URL(again.url())
      await again.close()
      await page.unroute('**/chat/open')
      f.filedChats.clear()
      await page.bringToFront()
      assert({
        given: 'Talk it through, pressed on a step of the wizard',
        should:
          'open the chat about this decision in a new tab with the decision named in the composer, reopen the filed conversation once it was closed, and leave the wizard where it was',
        actual: [
          talk.pathname,
          talk.searchParams.get('returnTo'),
          reopening,
          [reopened.pathname, reopened.searchParams.get('returnTo')],
          await step('Which of these are you deciding?').isVisible(),
        ],
        expected: [
          `/thread/decision-${run}`,
          `/future/decisions/new/${run}`,
          { chat: 'time/2030/W25/06-18/actions/ai-chats/09-00_Who-signs-first.md' },
          ['/thread/reopened-chat', `/future/decisions/new/${run}`],
          true,
        ],
      })

      // The keyboard alone: 2 picks the second wording, Enter continues.
      await page.keyboard.press('2')
      const framed = await ticked()
      await page.keyboard.press('Enter')
      await step('How much care does it deserve?').waitFor()
      await waitForTitle('sky · Who leads sales through the October launch')
      const suggestedCare = await ticked()
      const read = flat(await page.locator('.sky-wizard-read').innerText())
      await choice('Take the full path').click()
      await on('What do you want from it?')
      const suggested = await ticked()
      await choice('Keep Jane Doe, your top account executive').click()
      await on('When these pull apart, which one comes first?')
      await choice('Keep Jane Doe, your top account executive').click()
      const flagged = await page.locator('.sky-wizard-flag').innerText()
      await shot('13-wizard-comes-first')
      await on('Which options are worth weighing?')
      const offered = flat(await page.locator('.sky-wizard-lede').innerText())
      await choice('Add an option…').click()
      await typed().fill('Split the role with Jane')
      await use()
      const working = await page.getByRole('status').filter({ hasText: 'Sky is working out' }).innerText()
      await choice('Split the role with Jane').waitFor()
      await choice('Hire a VP of Sales now').click()
      await choice('Wait until after the launch').click()
      const weighing = await ticked()
      const mine = flat(await choice('Split the role with Jane').innerText())
      await shot('14-wizard-options')
      assert({
        given: 'the first steps of the full path',
        should:
          'take the keyboard, come with Sky’s suggested path picked and its answers said first, tick what Sky suggests, flag a want that is a decision in force, and work out an option that was typed in',
        actual: [
          framed,
          suggestedCare,
          read,
          suggested,
          flagged,
          offered,
          flat(working).startsWith('Sky is working out “Split the role with Jane”'),
          weighing,
          mine,
        ],
        expected: [
          ['Who leads sales through the October launch'],
          ['Take the full path'],
          'Why: Sky’s read Will it still matter in a year? Yes Whoever leads sales shapes the year’s bookings. How hard is it to undo? It depends on the option A senior hire takes months to reverse. A contract does not. To undo, option by option Hire a VP now Very hard Wait until November Easy Part-time lead Easy Promote Jane Costly',
          [
            'Keep your own time free for the October launch',
            'Reach $4M in new bookings this year',
            'Stay inside the hiring plan',
          ],
          'One of these is a decision in force. An option that breaks it means reopening that decision first.',
          'You named two. Sky added two. Keep at least two.',
          true,
          [
            'Bring in a part-time sales lead for six months',
            'Promote Jane Doe to lead sales',
            'Split the role with Jane',
          ],
          'Split the role with Jane A contractor runs the pipeline. You decide on a VP after the launch. You named this',
        ],
      })

      await on('What could happen if you choose “Bring in a part-time sales lead for six months”?')
      const heldBack = await page.getByRole('heading', { name: /^Sky’s read/ }).count()
      await chip('40–60%').click()
      const agree = await page.locator('.sky-wizard-gap').innerText()
      await on('What could happen if you choose “Promote Jane Doe to lead sales”?')
      await chip('Over 80%').click()
      const apart = await page.locator('.sky-wizard-gap').innerText()
      const waits = await page.getByRole('button', { name: 'Continue', exact: true }).isDisabled()
      await page.getByRole('button', { name: /^Tell Sky what it is missing/ }).click()
      await typed().fill('She asked me about the role in May.')
      await use()
      await page.getByText('You told Sky: “She asked me about the role in May.”').waitFor()
      const kept = await chip('Keep mine').getAttribute('aria-checked')
      await shot('15-wizard-odds')
      await on('What could happen if you choose “Split the role with Jane”?')
      await chip('20–40%').click()
      await on('What would change your mind?')
      const beliefs = (await page.locator('.sky-wizard-out').allInnerTexts()).map(flat)
      await choice('Check first, then decide').click()
      await on('When will you decide?')
      const todos = await ticked()
      await choice('Another day…').click()
      await page.locator('.sky-wizard-own input[type="date"]').fill('2030-07-01')
      await use()
      await choice('Email Sam Rivera and Priya Shah about July').click()
      await shot('16-wizard-check-first')
      await page.getByRole('button', { name: 'Save as open' }).click()
      await step('Saved as open').waitFor()
      await waitForTitle('sky · Saved: Who leads sales through the October launch')
      const parkedFile = await decisionFile(f.root, 'Who leads sales through the October launch')
      assert({
        given: 'odds given for each option, then the choice to check first',
        should:
          'hold Sky’s odds back until the person answers, ask what Sky is missing when they are far apart, and leave the decision in the notebook as open with a day to decide by, what was worked out so far, and the one check kept as a to-do',
        actual: [
          [heldBack, agree, apart, waits, kept],
          beliefs,
          todos,
          flat(await page.locator('.sky-wizard-read').innerText()),
          f.items,
          f.created.map((made) => [made.title, made.noEditor, made.decision, made.inForce]),
          [
            parkedFile?.file.includes('/pending/'),
            /\ntarget: 2030-07-01\n/.test(parkedFile?.text ?? ''),
            parkedFile?.text.includes(
              '  - goals/Run-a-Marathon\n  - goals/Learn-Spanish\n  - decisions/No-Late-Nights\n',
            ),
            parkedFile?.text.includes('- Promote Jane Doe to lead sales. My odds for the outcome I want: Over 80%.'),
          ],
        ],
        expected: [
          [
            0,
            'You and Sky land in the same place.',
            'You are well above Sky. What do you know that Sky doesn’t?',
            true,
            'true',
          ],
          [
            '1 Someone you trust can start as a part-time lead in July. Neither of the two people has been asked. To check: Two emails. Bears on: Part-time lead',
            '2 Jane wants to lead the team. You think so. You have not asked her. To check: One conversation. Bears on: Promote Jane',
          ],
          ['Email Sam Rivera and Priya Shah about July', 'Ask Jane whether she wants to lead the team'],
          'What happens next Added to today’s to-dos: Ask Jane whether she wants to lead the team. Sky keeps the decision in view in every chat until you make it.',
          [
            {
              task: 'Ask Jane whether she wants to lead the team',
              when: '2030-06-18',
              category: 'Professional',
            },
          ],
          // Written once, as open, when the first step was left; the rest went into that file step by step.
          [['Who leads sales through the October launch', true, undefined, false]],
          [true, true, true, true],
        ],
      })

      await page.getByRole('button', { name: 'See your decisions' }).click()
      await waitForTitle('sky · Decisions')
      const parked = rows('To Decide').filter({ hasText: 'Who leads sales through the October launch' })
      await parked.waitFor()
      await shot('17-decisions-open')
      const parkedRow = flat(await parked.innerText())
      const stillWorking = await page.getByRole('region', { name: 'Being Worked Through' }).count()
      await parked.getByRole('link', { name: 'Who leads sales through the October launch' }).click()
      await waitForTitle('sky · Who leads sales through the October launch')
      const grid = page.locator('.sky-decision-grid')
      await grid.waitFor()
      await shot('17b-decision-page')
      const openPage = {
        path: new URL(page.url()).pathname,
        state: await page.locator('.sky-decision-title .sky-future-state').innerText(),
        stands: flat(await page.locator('.sky-decision .sky-future-sub').innerText()),
        columns: (await grid.locator('thead th').allInnerTexts()).map(flat),
        wants: (await grid.locator('tbody tr:not([data-facts]) th .sky-decision-want').allInnerTexts()).map(flat),
        first: flat(await grid.locator('tbody tr').first().locator('th').innerText()),
        cell: flat(await grid.locator('tbody tr').first().locator('td').nth(1).innerText()),
        odds: (await grid.locator('tr[data-facts]').first().locator('td').allInnerTexts()).map(flat),
        leaning: await grid.locator('.sky-decision-call').count(),
        sky: flat(await page.locator('.sky-decision-sky p').innerText()),
        record: await page.locator('.sky-decision-record h3').allInnerTexts(),
        goals: (
          await page
            .getByRole('region', { name: /^Goals It Weighs On/ })
            .locator('.sky-future-row')
            .allInnerTexts()
        ).map(flat),
        tied: (
          await page
            .getByRole('region', { name: /^Decisions It Is Tied To/ })
            .locator('.sky-future-row')
            .allInnerTexts()
        ).map(flat),
      }
      await page.getByRole('button', { name: 'Continue deciding' }).click()
      await step('Your call').waitFor()
      const back = await page.locator('.sky-wizard-read h3').first().innerText()
      const columns = await page.locator('.sky-wizard-grid thead th').allInnerTexts()
      const odds = (await page.locator('.sky-wizard-odds').allInnerTexts()).map(flat)
      const first = flat(await page.locator('.sky-wizard-grid tbody tr').first().locator('th').innerText())
      await page.getByRole('button', { name: 'Promote Jane, Stay inside the hiring plan: No effect. Change' }).click()
      await page.getByRole('button', { name: 'Promote Jane, Stay inside the hiring plan: Helps. Change' }).waitFor()
      await shot('18-wizard-call')
      await choice('Promote Jane Doe to lead sales').click()
      await on('Sky would choose “Bring in a part-time sales lead for six months”')
      const panels = await page.locator('.sky-wizard-read h3').allInnerTexts()
      await choice('Keep my call').click()
      await on('What’s the first step?')
      const firstSteps = await page.locator('.sky-wizard-opt .sky-wizard-opt-title').allInnerTexts()
      await choice('Tell the sales team the plan.').click()
      await shot('18b-wizard-first-step')
      await on('It is a year from now and this went badly. Why?')
      await choice('You kept the big deals yourself.').click()
      await choice('Add a reason…').click()
      await typed().fill('Jane leaves anyway')
      await use()
      await choice('Jane leaves anyway').waitFor()
      await on('What will you do if it starts going wrong?')
      const rules = await ticked()
      await choice('If the scope is not written by Jul 15, pause.').click()
      await choice('If the pipeline is under $1.2M on Sep 1, reopen this decision.').click()
      await on('What do you expect to happen?')
      await choice('By Dec 31, $1.8M in new bookings.').click()
      await on('How sure are you that it turns out that way?')
      const startsFrom = await page.locator('.sky-wizard-chip[aria-checked="true"]').allInnerTexts()
      await chip('60–80%').click()
      await chip('Both').click()
      await on('The Record')
      await chip('Yes. It stays in force').click()
      await shot('19-wizard-record')
      const preview = flat(await page.locator('.sky-wizard-doc').innerText())
      await page.getByRole('button', { name: 'Save decision' }).click()
      await step('Saved').waitFor()
      assert({
        given: 'the open decision picked up from the list',
        should:
          'start at the call with the options against what is wanted, hold Sky’s pick until the person chooses, and start how sure they are from the odds they gave',
        actual: [parkedRow, stillWorking, openPage, back, columns, odds, first, panels, rules, startsFrom],
        expected: [
          'Who leads sales through the October launch Weighs on Learn Spanish and Run a marathon Decide by Jul 1 Continue deciding Mark as decided',
          0,
          // Its own page: the options across with their tallies, what is wanted down, Sky's reason in a cell,
          // the person's odds beside Sky's, and nothing leaned toward yet.
          {
            path: '/future/decisions/Who-leads-sales-through-the',
            state: 'Open',
            stands: 'Decide by Jul 1',
            columns: [
              'Part-time lead Bring in a part-time sales lead for six months Helps 2',
              'Promote Jane Promote Jane Doe to lead sales Helps 3',
              'Split the role with Jane Helps 2',
            ],
            wants: [
              'Keep Jane Doe, your top account executive',
              'Keep your own time free for the October launch',
              'Reach $4M in new bookings this year',
              'Stay inside the hiring plan',
            ],
            first: 'Keep Jane Doe, your top account executive Comes first From your notes on the Jun 12 one-on-one.',
            cell: 'Helps She gets the job she asked about.',
            odds: ['You: 40–60% Sky: 40–60%', 'You: Over 80% Sky: 40–60%', 'You: 20–40% Sky: 40–60%'],
            leaning: 0,
            sky: '“Promote Jane” helps three of the four things you want, more than any other option. Sky’s read is that “Part-time lead” and “Promote Jane” come out close, so you cannot be far wrong between them.',
            record: ['Desired Outcomes', 'Options being weighed', 'What it rests on'],
            goals: ['Learn Spanish', 'Run a marathon'],
            tied: ['No late nights before a long run In force'],
          },
          'You saved this as open to check a few things first',
          ['Part-time lead', 'Promote Jane', 'Split the role with Jane'],
          ['You: 40–60% Sky: 40–60%', 'You: Over 80% Sky: 40–60%', 'You: 20–40% Sky: 40–60%'],
          'Keep Jane Doe, your top account executive Comes first',
          ['Why', 'What your call has going for it', 'The strongest case against your call'],
          [
            'If the scope is not written by Jul 15, pause.',
            'If the pipeline is under $1.2M on Sep 1, reopen this decision.',
            'Review it on Dec 31.',
          ],
          ['Over 80%'],
        ],
      })

      const made = await decisionFile(f.root, 'Who leads sales through the October launch')
      const report = await f.store.report()
      assert({
        given: 'the call saved',
        should:
          'show the record as it is saved, put the made decision in force in place of the open one, add a to-do for each day to look back, and end the run',
        actual: [
          preview.includes(
            'The Call Promote Jane Doe to lead sales. Sky would have chosen “Bring in a part-time sales lead for six months”.',
          ),
          flat(await page.locator('.sky-wizard-lede').innerText()),
          flat(await page.locator('.sky-wizard-read').innerText()),
          made?.file.includes('/in-force/'),
          [
            '## Desired Outcomes\n\n1. Keep Jane Doe, your top account executive (comes first)\n2. Keep your own time free for the October launch',
            '- Promote Jane Doe to lead sales. My odds for the outcome I want: Over 80%. Sky’s: 40–60%. What I know that Sky did not: She asked me about the role in May.',
            '## What I expect\n\nBy Dec 31, $1.8M in new bookings.\n\nHow sure: 60–80%. Look back: 2030-09-01 and 2030-12-31.',
            '## What it rests on\n\n- Jane wants to lead the team. Set aside to check before deciding.',
            '## What could sink it\n\n- You kept the big deals yourself.\n- Jane leaves anyway.',
            '## Rules set ahead of time\n\n- Review it on Dec 31.',
            '## Decision\n\nPromote Jane Doe to lead sales. Sky would have chosen “Bring in a part-time sales lead for six months”.',
            '\nfirstStep: Tell the sales team the plan.\n',
          ].map((part) => made?.text.includes(part)),
          firstSteps,
          f.items.slice(1).map((item) => [item.category, item.when, item.task]),
          report.decisions
            .filter((decision) => decision.title === 'Who leads sales through the October launch')
            .map((decision) => decision.state),
          report.wizards,
          errors,
        ],
        expected: [
          true,
          'It is on your Decisions list under In Force, dated today.',
          'What happens next Added to today’s to-dos: Tell the sales team the plan. Checking it off marks the decision as actioned. A to-do to look back appears on your day page on Sep 1 and Dec 31. It asks whether it went the way you expected.',
          true,
          [true, true, true, true, true, true, true, true],
          [
            'Write down what Promote Jane needs first.',
            'Tell the sales team the plan.',
            'Nothing, deciding it was the action',
            'Something else…',
          ],
          [
            [
              'Professional',
              '2030-09-01',
              'Look back on “Who leads sales through the October launch”: did it go the way you expected?',
            ],
            [
              'Professional',
              '2030-12-31',
              'Look back on “Who leads sales through the October launch”: did it go the way you expected?',
            ],
          ],
          ['inForce'],
          [],
          [],
        ],
      })

      // The made decision's page keeps how it was weighed, with the call marked, and says it is in force.
      await page.getByRole('button', { name: 'See your decisions' }).click()
      await waitForTitle('sky · Decisions')
      await rows('In Force').getByRole('link', { name: 'Who leads sales through the October launch' }).click()
      await page.locator('.sky-decision-settled').waitFor()
      await shot('19b-decision-made')
      const madePage = [
        await page.locator('.sky-decision-title .sky-future-state').innerText(),
        flat(await page.locator('.sky-decision-grid thead th[data-picked]').innerText()),
        await page.getByRole('button', { name: 'Continue deciding' }).count(),
        flat(await page.locator('.sky-decision-sky p').innerText()).endsWith('Sky would choose “Part-time lead”.'),
        flat(await page.locator('.sky-decision-settled h2').innerText()),
        (await page.locator('.sky-decision-settled').innerText()).includes('Promote Jane'),
        (await page.locator('.sky-decision-record h3').allInnerTexts()).includes('Rules set ahead of time'),
      ]
      await page.setViewportSize({ width: 390, height: 844 })
      const fitsPhone = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      await shot('19c-decision-phone')
      await page.setViewportSize({ width: 1440, height: 1100 })
      // A decision that never went through the wizard: its record, and no weighing.
      await page.goto(`${origin}/future/decisions/Hire-a-Coach`)
      await page.locator('.sky-decision-settled').waitFor()
      await waitForTitle('sky · Hire a coach')
      const older = [
        await page.locator('.sky-decision-grid').count(),
        flat(await page.locator('.sky-decision .sky-future-sub').innerText()),
        flat(await page.locator('.sky-decision-settled h2').innerText()),
      ]
      await page.goto(`${origin}/future/decisions/No-Such-Decision`)
      const gone = flat(await page.locator('.sky-future-empty').innerText())
      assert({
        given:
          'the made decision’s page, the same page on a phone, a decision made without the wizard, and one that is not there',
        should:
          'keep the weighing with the call marked and Sky’s pick said, fit a phone, show an older decision by its record alone, and say plainly when a decision is missing',
        actual: [madePage, fitsPhone, older, gone, errors],
        expected: [
          [
            'In force',
            // Four, not Sky's three: the person changed one cell to Helps on the way through, and that is kept.
            'Your call Promote Jane Promote Jane Doe to lead sales Helps 4',
            0,
            true,
            'What you decided',
            true,
            true,
          ],
          true,
          [0, 'Decided Apr 1', 'This one is settled.'],
          'This decision isn’t here "No-Such-Decision" is not one of your decisions. It may have been renamed. See your decisions',
          [],
        ],
      })
    } finally {
      await close()
    }
  },
)

test(
  {
    name: 'At the call, a decision that is not one of the options is typed in with its reason, and saved with it',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 180000,
  },
  async () => {
    const f = await futureFixture()
    const { page, origin, errors, shot, close } = await open(f)
    const { step, choice, chip, ticked, typed, use, on } = wizardControls(page)
    try {
      // Every step before the call is answered already, so the page opens on the call.
      const run = await f.wizard.start({ statement: 'Hire a VP of Sales now, or after the launch', decided: false })
      await f.settled(run.id)
      await f.postWizard(run.id, 'progress', {
        answers: {
          frame: 1,
          care: 'full',
          wants: [0, 1, 2],
          top: 0,
          options: [0, 2, 3],
          odds: { 0: 1, 2: 2, 3: 3 },
          hinge: 'now',
        },
        step: 'call',
      })
      await page.goto(`${origin}/future/decisions/new/${run.id}`)
      await step('Your call').waitFor()
      const offered = await page
        .getByRole('radiogroup', { name: 'Your call' })
        .locator('.sky-wizard-opt-title')
        .allInnerTexts()

      await choice('Something else…').click()
      const boxes = await page.locator('.sky-wizard-own label').allInnerTexts()
      await page.getByLabel('Something else', { exact: true }).fill('Hold the hire until the October launch is out')
      await page.getByLabel('Because', { exact: true }).fill('the launch needs my full attention until then')
      await page.locator('.sky-wizard-ask').evaluate((heading) => heading.scrollIntoView({ block: 'start' }))
      await shot('24-wizard-something-else')
      await use()
      await page
        .locator('.sky-wizard-opt[aria-checked="true"]', { hasText: 'Hold the hire until the October launch is out' })
        .waitFor()
      const call = {
        picked: await ticked(),
        because: await page.getByLabel('Because', { exact: true }).inputValue(),
        lastColumn: flat(await page.locator('.sky-wizard-grid thead th').last().innerText()).includes(
          'Hold the hire until the October launch is out',
        ),
        odds: flat(await page.locator('.sky-wizard-odds').last().innerText()),
      }
      await page.locator('.sky-wizard-ask').evaluate((heading) => heading.scrollIntoView({ block: 'start' }))
      await shot('25-wizard-own-call')

      await on('Sky would choose “Bring in a part-time sales lead for six months”')
      await choice('Keep my call').click()
      await on('What’s the first step?')
      await choice('Nothing, deciding it was the action').click()
      await on('It is a year from now and this went badly. Why?')
      await on('What will you do if it starts going wrong?')
      await on('What do you expect to happen?')
      await choice('Say it another way…').click()
      await typed().fill('The launch ships in October and the hire starts in November')
      await use()
      await on('How sure are you that it turns out that way?')
      await chip('60–80%').click()
      await chip('Sep 1').click()
      await on('The Record')
      const preview = flat(await page.locator('.sky-wizard-doc').innerText())
      await page.getByRole('button', { name: 'Save decision' }).click()
      await step('Saved').waitFor()
      assert({
        given: 'a decision typed in at the call with a reason, then carried through to the end',
        should:
          'offer it as the last choice with a box for the reason, make it the call once Sky has worked it out without asking for odds, keep Sky’s odds back, and save the reason under the decision',
        actual: [
          offered.at(-1),
          boxes,
          call,
          preview.includes(
            'The Call Hold the hire until the October launch is out. Sky would have chosen “Bring in a part-time sales lead for six months”. Because: the launch needs my full attention until then.',
          ),
          f.made.at(-1)?.decision,
          errors,
        ],
        expected: [
          'Something else…',
          ['Something else', 'Because'],
          {
            picked: ['Hold the hire until the October launch is out'],
            because: 'the launch needs my full attention until then',
            lastColumn: true,
            odds: 'You: —',
          },
          true,
          'Hold the hire until the October launch is out. Sky would have chosen “Bring in a part-time sales lead for six months”.\n\nBecause: the launch needs my full attention until then.',
          [],
        ],
      })
    } finally {
      await close()
    }
  },
)

test(
  {
    name: 'The decision timer advances with a skewed browser clock, survives reload and finishes on a slow poll',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 30000,
  },
  async () => {
    const planning = Promise.withResolvers<void>()
    const f = await futureFixture({ planning: planning.promise })
    const { page, origin, errors, waitForTitle, close } = await open(f)
    try {
      await page.addInitScript(() => {
        Object.defineProperty(performance, 'timeOrigin', { value: performance.timeOrigin - 600_000 })
      })
      const run = await f.wizard.start({ statement: 'When should we hire?', decided: false })
      await page.goto(`${origin}/future/decisions/new/${run.id}`)
      await waitForTitle('sky · Thinking… When should we hire?')
      const timer = page.getByRole('timer')
      await timer.filter({ hasText: /0:[0-5][1-9]/ }).waitFor({ timeout: 4000 })
      const before = await timer.innerText()
      await page.reload()
      const resumed = await timer.innerText()
      const requests: string[] = []
      await page.route(`**/future/_api/decisions/wizard/${run.id}`, async (route) => {
        const response = await route.fetch()
        requests.push((await response.json()).status)
        // A response can take longer than the regular two-second refresh interval.
        await new Promise((resolve) => setTimeout(resolve, 2200))
        await route.fulfill({ response })
      })
      planning.resolve()
      await waitForTitle('sky · When should we hire?')
      await page.getByRole('heading', { name: 'Which of these are you deciding?' }).waitFor()
      assert({
        given: 'a browser ten minutes behind Sky and a slow status response',
        should: 'resume at the elapsed time and accept the first completed response',
        actual: [before.includes('0:00'), resumed.includes('0:00'), requests, await timer.count(), errors],
        expected: [false, false, ['ready'], 0, []],
      })
    } finally {
      planning.resolve()
      await close()
    }
  },
)

test(
  {
    name: 'The decision wizard follows Sky’s thinking, decides a small one fast, records one already made on a phone, and discards one that failed',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 180000,
  },
  async () => {
    const f = await futureFixture()
    const { page, origin, errors, shot, waitForTitle, close } = await open(f)
    const { step, choice, chip, ticked, typed, use, go, on } = wizardControls(page)
    try {
      await page.goto(`${origin}/future/decisions/new`)
      await page.getByLabel('Decision question').fill('Whether to slow down hiring')
      const unsaid = await page.getByRole('button', { name: 'Continue', exact: true }).isDisabled()
      await chip('I’m still deciding').click()
      await go()
      await step('Sky is thinking this through').waitFor()
      await waitForTitle('sky · Thinking… Whether to slow down hiring')
      await page
        .locator('.sky-wizard-think li[data-state="now"]', {
          hasText: 'Clarifying the question and identifying alternatives',
        })
        .waitFor()
      await shot('20-wizard-thinking')
      const reading = flat(await page.locator('.sky-wizard-think li').first().innerText())
      await step('Which of these are you deciding?').waitFor()
      await waitForTitle('sky · Whether to slow down hiring')

      // Their own wording changes what is being decided, so Sky thinks again and the steps start over.
      await choice('Put it another way…').click()
      await typed().fill('Which laptop to buy')
      await use()
      await step('Sky is thinking this through').waitFor()
      await step('Which of these are you deciding?').waitFor()
      assert({
        given: 'a decision said in the person’s own words, then put another way',
        should:
          'wait to hear whether it is made, follow Sky’s thinking in the page and the tab, and think again from the new wording',
        actual: [unsaid, reading, f.thought],
        expected: [
          true,
          'Read what bears on this: 2 goals, 1 decision in force, 9 notes',
          [
            { statement: 'Whether to slow down hiring', decided: false },
            { statement: 'Which laptop to buy', decided: false },
          ],
        ],
      })

      await choice('Who leads sales through the October launch').click()
      await on('How much care does it deserve?')
      await choice('Decide fast').click()
      await on('Your call')
      const grid = await page.locator('.sky-wizard-grid').count()
      const where = [
        await page.locator('.sky-wizard-path [aria-current="step"]').innerText(),
        await page.locator('.sky-wizard-path li').count(),
      ]
      await choice('Bring in a part-time sales lead for six months').click()
      await on('Sky would make the same call')
      const against = flat(await page.locator('.sky-wizard-read').innerText())
      await choice('Look at the options again').click()
      await on('Your call')
      await on('Sky would make the same call')
      await choice('Keep my call').click()
      await on('What’s the first step?')
      await choice('Write down what Part-time lead needs first.').click()
      await on('What do you expect to happen?')
      await choice('Say it another way…').click()
      await typed().fill('The pipeline holds at $1.5M through October')
      await use()
      await on('How sure are you that it turns out that way?')
      const unset = await page.locator('.sky-wizard-chip[aria-checked="true"]').count()
      await chip('40–60%').click()
      await chip('Sep 1').click()
      await on('The Record')
      await chip('Personal').click()
      await shot('21-wizard-fast-record')
      await page.getByRole('button', { name: 'Save decision' }).click()
      await step('Saved').waitFor()
      assert({
        given: 'a small decision taken down the fast path',
        should:
          'skip the comparison, say when Sky agrees and still give the case against, go back to the options when asked, and settle the open decision with the call and what is expected',
        actual: [grid, where, against, unset, f.made.at(-1), f.items],
        expected: [
          0,
          ['Your call', 3],
          'The strongest case against it Part-time lead leaves the hard part for later.',
          0,
          {
            title: 'Who leads sales through the October launch',
            context: 'You lead sales yourself, and the October launch needs most of your time from July.',
            desiredOutcomes: '',
            record: [
              '## What I expect\n\nThe pipeline holds at $1.5M through October.\n\nHow sure: 40–60%. Look back: 2030-09-01.',
              '## What it rests on\n\n- Someone you trust can start as a part-time lead in July. Not checked.',
            ].join('\n\n'),
            decision: 'Bring in a part-time sales lead for six months.',
            inForce: false,
            firstStep: 'Write down what Part-time lead needs first.',
            rel: [],
            category: 'Personal',
          },
          [
            {
              task: 'Look back on “Who leads sales through the October launch”: did it go the way you expected?',
              when: '2030-09-01',
              category: 'Personal',
            },
          ],
        ],
      })

      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${origin}/future/decisions/new`)
      await choice('No senior hires before the Series B closes').click()
      const looksMade = await chip('I’ve already decided').getAttribute('aria-checked')
      await on('What did you decide?')
      await choice('No senior hires before the Series B closes').click()
      await on('When did you decide it?')
      await choice('Mar 12').click()
      await on('What did you know that day?')
      const knew = await ticked()
      await on('What did you want from it?')
      await on('What else was on the table?')
      await choice('Freeze all hiring, not only senior roles').click()
      await on('Does it still bind what you do?')
      await choice('Yes, until the Series B closes').click()
      await on('What’s the first step?')
      await choice('Tell the hiring managers about the rule.').click()
      await on('What did you expect to happen?')
      await choice('By Sep 30 the Series B has closed').click()
      await on('How sure were you?')
      await chip('60–80%').click()
      await chip('Sep 30').click()
      await on('The Record')
      const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      await shot('22-wizard-made-phone')
      await page.getByRole('button', { name: 'Save decision' }).click()
      await step('Saved').waitFor()
      assert({
        given: 'a decision already made, written down on a phone',
        should:
          'start from Sky’s read that it is made, rest only on what was known that day, fit the screen, and save it dated the day it was made and still in force',
        actual: [
          looksMade,
          knew,
          fits,
          flat(await page.locator('.sky-wizard-lede').innerText()),
          f.created.at(-1),
          f.items.at(-1),
        ],
        expected: [
          'true',
          [
            'Burn was $520k a month against a plan of $450k.',
            'The lead investor wanted the round closed before any new senior salaries.',
          ],
          true,
          'It is on your Decisions list under In Force, dated Mar 12.',
          {
            title: 'No senior hires before the Series B closes',
            context: 'Burn was over plan in March and the lead investor wanted the round closed first.',
            desiredOutcomes:
              '- Get burn back under $450k a month\n- Close the Series B without new senior salaries on the books',
            record: [
              '## Options not taken\n\n- Freeze all hiring, not only senior roles.',
              '## What I knew that day\n\n- Burn was $520k a month against a plan of $450k. (Finance review, Mar 8)\n- The lead investor wanted the round closed before any new senior salaries. (Call notes, Mar 5)',
              '## What I expected\n\nBy Sep 30 the Series B has closed, with no new senior salaries added.\n\nHow sure I was: 60–80%. Look back: 2030-09-30.',
              '## Learned since\n\n- The round slipped from July to the third quarter. (Investor update, Jun 6)',
            ].join('\n\n'),
            decision: 'No senior hires before the Series B closes. It holds until the Series B closes.',
            inForce: true,
            firstStep: 'Tell the hiring managers about the rule.',
            rel: ['goals/Learn-Spanish'],
            category: 'Professional',
            when: '2030-03-12',
          },
          {
            task: 'Look back on “No senior hires before the Series B closes”: did it go the way you expected?',
            when: '2030-09-30',
            category: 'Professional',
          },
        ],
      })

      await page.setViewportSize({ width: 1440, height: 1100 })
      await page.goto(`${origin}/future/decisions/new`)
      await page.getByLabel('Decision question').fill('Whether to fail fast on the new pricing')
      await chip('I’m still deciding').click()
      await go()
      await step('Sky could not finish thinking').waitFor()
      const why = flat(await page.locator('.sky-wizard-lede').innerText())
      await page.getByRole('link', { name: 'Decisions', exact: true }).click()
      await waitForTitle('sky · Decisions')
      const working = page.getByRole('region', { name: 'Being Worked Through' }).locator('.sky-future-row')
      await working.getByText('Sky could not finish thinking').waitFor()
      await shot('23-decisions-being-worked-through')
      const row = flat(await working.innerText())
      const tab = flat(
        await page
          .getByRole('link', { name: /^Decisions/ })
          .last()
          .innerText(),
      )
      await working.getByRole('button', { name: 'Discard' }).click()
      const asks = flat(await working.locator('.sky-future-row-confirm > span').first().innerText())
      await working.getByRole('button', { name: 'Keep it' }).click()
      const keptRun = (await f.store.report()).wizards.length
      await working.getByRole('button', { name: 'Discard' }).click()
      await working.getByRole('group').getByRole('button', { name: 'Discard' }).click()
      await working.waitFor({ state: 'detached' })
      assert({
        given: 'a decision Sky could not think through',
        should:
          'say what went wrong, keep it on the Decisions list as being worked through, and discard it only after asking',
        actual: [why, row, tab, asks, keptRun, (await f.store.report()).wizards, errors],
        expected: [
          'Sky could not think this through: The model did not answer.',
          'Whether to fail fast on the new pricing Discard Not in your notebook yet. It is saved when you finish. Sky could not finish thinking',
          'Decisions4',
          'Discard this? Sky’s thinking and your answers so far are deleted.',
          1,
          [],
          [],
        ],
      })
    } finally {
      await close()
    }
  },
)

test(
  {
    name: 'Guided decision investigates an assumption and gets an independent assessment before recording',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await futureFixture({
      guidance: {
        async investigate() {
          return {
            kind: 'prediction',
            belief: 'A contractor can start in July.',
            option: 2,
            mine: false,
            impact: 'If July is too soon, you would still lead sales during launch.',
            probability: 35,
            basis: 'Availability has not been confirmed.',
            finding: 'The schedule is still open.',
            sources: [],
            question: 'When can the contractor start?',
            suggestions: ['The contractor can start in July.'],
          }
        },
        async assess() {
          return {
            pick: 2,
            why: 'The part-time role protects the launch window.',
            risk: 'The handoff could take a month.',
            reconsider: 'Revisit if the contractor is unavailable.',
            firstStep: 'Confirm the start date.',
          }
        },
      },
    })
    const { page, origin, errors, shot, close, waitForTitle } = await open(f)
    const { choice, go, chip, step } = wizardControls(page)
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    const width = () => page.locator('.sky-wizard').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
    try {
      await page.goto(`${origin}/future/decisions/new`)
      await page.getByLabel('Decision question').fill('Who should lead sales?')
      await chip('I’m still deciding').click()
      await go()
      await step('Is this the right question?').waitFor()
      const title = 'Who leads sales through the October launch'
      await choice(title).click()
      await go()
      await waitForTitle(`sky · ${title}`)
      await step('Which options are worth weighing?').waitFor()
      await go()
      await choice('Hire a VP of Sales now').click()
      await click('Seal first instinct')
      await step('Options and Outcomes').waitFor()
      await step('Assumptions and Evidence').waitFor()
      await shot('guided-overview-start')
      await click('Set priorities')
      await page.getByText('Review priorities · 3 selected').click()
      await step('What do you want from it?').waitFor()
      await page.getByText('Review priorities · 3 selected').click()
      await page.getByRole('radio', { name: 'Keep your own time free for the October launch' }).click()
      await choice('Delay new hiring.').click()
      await click('Back to overview')
      await click('Investigate with Sky')
      await step('A contractor can start in July.').waitFor()
      await shot('guided-assumption')
      const held = !(await page.locator('.sky-wizard').innerText()).includes('35%')
      await click('Exact %')
      await page.getByLabel('Exact percentage').fill('75')
      await click('Save estimate and see evidence')
      await click('The contractor can start in July.')
      await chip('Confirmed').click()
      await click('Finish later')
      await waitForTitle('sky · Decisions')
      await page.getByText('Ready to decide · Review outcomes', { exact: true }).first().waitFor()
      await page.getByRole('link', { name: 'Continue deciding' }).first().click()
      await step('Options and Outcomes').waitFor()
      await shot('guided-overview-resumed')
      await click('Review outcomes')
      await page.locator('[data-option="0"][open]').waitFor()
      await waitForTitle(`sky · ${title}`)
      await page.setViewportSize({ width: 390, height: 840 })
      await page.reload()
      await page.locator('[data-check="0"] > summary').filter({ hasText: 'Sky 35%' }).click()
      await page.getByText('35%', { exact: true }).waitFor()
      await shot('guided-evidence')
      await click('Revise estimate')
      await click('Exact %')
      await page.getByLabel('Exact percentage').fill('80')
      await page.getByLabel('Reason for estimate').fill('The pilot schedule is clearer.')
      await click('Save revision')
      await page.getByText('Earlier estimates', { exact: true }).click()
      assert({
        given: 'a revision on the resumed decision',
        should: 'keep the first estimate and only edit the latest one',
        actual: [
          (await page.locator('.sky-object-history').innerText()).includes('75%'),
          (await page.locator('.sky-guide-estimates').innerText()).includes('80%'),
          await page.getByRole('button', { name: 'Revise estimate', exact: true }).count(),
        ],
        expected: [true, true, 1],
      })
      const fits = [await width()]
      await click('Back to overview')
      await page.getByText('Add an assumption', { exact: true }).click()
      await page.getByLabel('What are you counting on?').fill('The handoff takes two weeks.')
      await page.getByLabel('How should Sky check this?').selectOption('prediction')
      await click('Use my evidence')
      await step('The handoff takes two weeks.').waitFor()
      await click('I’m unsure')
      await click('See what Sky found')
      await chip('Still open').click()
      await click('Back to overview')
      const option = page.locator('.sky-overview-item').first()
      await option.locator('summary').click()
      await option.getByRole('radio', { name: 'Over 80%' }).click()
      await option.getByLabel('What might Sky be missing?').fill('We already have a candidate.')
      await shot('guided-forecasts')
      fits.push(await width())
      await click('Make my assessment')
      await page.getByText('Compare against your priorities', { exact: true }).click()
      await page.locator('.sky-wizard-cell').first().click()
      await choice('Wait until after the launch').click()
      await click('Get Frontier assessment')
      await step('Sky recommends a different option').waitFor()
      await shot('guided-assessment')
      fits.push(await width())
      await click('Review alternatives')
      await choice('Hire a VP of Sales now').click()
      await page.getByText('Compare against your priorities', { exact: true }).click()
      await page.locator('.sky-wizard-cell').first().click()
      await click('Get Frontier assessment')
      await step('Sky recommends a different option').waitFor()
      await choice('Bring in a part-time sales lead').click()
      await click('Plan first action')
      await choice('Confirm the start date.').click()
      await go()
      await page.getByLabel('What tipped the balance?').fill('The start date was confirmed.')
      await shot('guided-record')
      fits.push(await width())
      await click('Mark as decided')
      await page.locator('.sky-decision-settled').waitFor()
      const text = await page.locator('.sky-decision').innerText()
      await page
        .locator('.sky-outcome p')
        .filter({ hasText: 'Before Sky’s assessment · Wait until after the launch' })
        .waitFor()
      await shot('guided-complete')
      await click('Review outcome')
      await page.getByLabel('What actually happened?').fill('The handoff took a week.')
      await page.getByLabel('Which assumptions held up?', { exact: false }).fill('July was possible.')
      await click('Save review')
      await page.getByText('The handoff took a week.', { exact: true }).waitFor()
      await click('Add a follow-up')
      await click('Cancel')
      await page.getByText('The handoff took a week.', { exact: true }).scrollIntoViewIfNeeded()
      await shot('guided-reviewed')
      await page.reload()
      await page.getByText('The handoff took a week.', { exact: true }).waitFor()
      assert({
        given: 'a resumed decision with an independent forecast and a different provisional answer',
        should: 'hold back the forecast, keep the record and fit a phone',
        actual: [
          held,
          fits,
          text.includes('75%'),
          text.includes('Hire a VP of Sales now'),
          text.includes('The start date was confirmed.'),
          text.includes('The handoff takes two weeks.'),
          f.made[0]?.record?.includes('Before seeing Sky’s assessment I leaned toward “Wait until after the launch”.'),
          f.made[0]?.firstStep,
          errors,
        ],
        expected: [true, [true, true, true, true], true, true, true, true, true, 'Confirm the start date.', []],
      })
    } finally {
      await close()
    }
  },
)

test(
  {
    name: 'Decision checks separate timing, facts and verification when picking up an older question',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 45000,
  },
  async () => {
    const read: string[] = []
    const f = await futureFixture({
      guidance: {
        async investigate(facts) {
          const previous = facts.assumptions.at(-1)
          if (previous) read.push(previous.relevance ?? 'missing')
          return previous
            ? {
                kind: 'fact',
                mine: false,
                belief: 'The pilot requires weekly reports.',
                option: null,
                impact: 'Weekly reports require a dedicated owner.',
                probability: null,
                basis: '',
                finding: 'The project brief sets a weekly schedule.',
                sources: [
                  {
                    file: 'projects/open/Atlas/brief.md',
                    day: null,
                    kind: 'Document',
                    quote: 'Send a report every Friday.',
                  },
                ],
                question: 'How often are reports due?',
                suggestions: [],
                nextStep: 'Check the pilot brief.',
              }
            : {
                mine: false,
                belief: 'The launch deadline is fixed. A delay would end the pilot.',
                option: 0,
                impact: 'Option 0 depends on the proposed date. Option 1 requires a new schedule.',
                probability: 90,
                basis: 'An old estimate.',
                finding: 'An earlier analysis.',
                sources: [],
                question: 'What is the latest date the team can deliver?',
                suggestions: [],
              }
        },
        async assess() {
          throw new Error('Unexpected assessment')
        },
      },
    })
    const { page, origin, errors, shot, waitForTitle, close } = await open(f)
    const { choice, chip } = wizardControls(page)
    const step = (name: string) => page.locator('[data-check][open]').getByRole('heading', { name, exact: true })
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    try {
      const { id } = await f.wizard.start({ statement: 'Who should lead sales?', decided: false })
      await f.settled(id)
      await f.wizard.progress(id, {
        step: 'trade',
        answers: { frame: 1, options: [0, 1, 2], wants: [0], instinct: 1, sealed: true, sacrifice: 'Delay hiring.' },
      })
      await f.wizard.work(id, { kind: 'investigate' })
      await f.settled(id)
      await page.goto(`${origin}/future/decisions/new/${id}`)
      await waitForTitle('sky · Who leads sales through the October launch')
      await click('Review assumption')
      await step('If timing weren’t a factor, what would change about your decision?').waitFor()
      await shot('relevance')
      const hasOdds = () => page.locator('.sky-guide-bands').count()
      const odds = [await hasOdds()]
      await choice('I might decide differently').click()
      await step('What can you confirm?').waitFor()
      odds.push(await hasOdds())
      await page.getByText('Original Analysis', { exact: true }).click()
      const prose = await page.locator('.sky-wizard-q').innerText()
      await click('Change answer')
      await choice('Only the timing or how I do it would change').click()
      await page.getByLabel('What would settle this?').fill('Confirm the launch date with the team.')
      await click('Finish later')
      await waitForTitle('sky · Decisions')
      await page.getByRole('link', { name: 'Continue deciding' }).first().click()
      await page.locator('[data-check="0"] > summary').filter({ hasText: 'For implementation' }).click()
      await step('Keep this for implementation').waitFor()
      await shot('execution')
      await click('Back to overview')
      await click('Investigate another question')
      await step('How often are reports due?').waitFor()
      odds.push(await hasOdds())
      await page.getByRole('link', { name: 'brief.md · Document' }).waitFor()
      await shot('fact')
      await click('Use the quoted passage')
      await chip('Confirmed').click()
      await page.getByText('Add an assumption', { exact: true }).click()
      await page.getByLabel('What are you counting on?').fill('A second team can cover the transition.')
      await page.getByLabel('How should Sky check this?').selectOption('verification')
      await click('Use my evidence')
      await step('A second team can cover the transition.').waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      await page
        .locator('[data-check="2"]')
        .getByLabel('What would settle this?')
        .fill('Ask the project lead for written confirmation.')
      await chip('Still open').click()
      await page.getByText('Worth investigating further', { exact: true }).waitFor()
      await shot('verification')
      odds.push(await hasOdds())
      await chip('I might decide differently').click()
      await page.getByText('Waiting for critical information', { exact: true }).waitFor()
      await shot('waiting')
      const waitingFits = await page.locator('.sky-wizard').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      const canAdvance = await page.getByRole('button', { name: 'Make my assessment' }).count()
      await click('Finish later')
      await waitForTitle('sky · Decisions')
      await page
        .getByText(/Waiting for critical information · Ask the project lead/)
        .first()
        .waitFor()
      await page.getByRole('link', { name: 'Continue deciding' }).first().click()
      await page.getByRole('heading', { name: 'Options and Outcomes' }).waitFor()
      await page.locator('[data-check="1"] > summary').filter({ hasText: '1 source' }).waitFor()
      await shot('waiting-overview-mobile')
      await click('5 assumptions')
      await page.locator('#decision-assumptions:focus').waitFor()
      await shot('assumptions-mobile')
      await click('3 options')
      await page.locator('#decision-options:focus').waitFor()
      await page.setViewportSize({ width: 1440, height: 1100 })
      await page.locator('.sky-future .sky-scroll').evaluate((el) => el.scrollTo(0, 0))
      await shot('waiting-overview')
      await click('5 assumptions')
      await shot('assumptions')
      const option = page.locator('.sky-overview-item').first()
      await option.locator('summary').click()
      await option.getByRole('radio', { name: 'Under 20%' }).click()
      await option.getByRole('radio', { name: 'Over 80%' }).click()
      await page.getByText('Compare against your priorities', { exact: true }).click()
      await page.locator('.sky-wizard-cell').first().click()
      await page.locator('.sky-overview-item summary').filter({ hasText: 'The Series B closes by September.' }).click()
      await page.getByRole('button', { name: 'Make a prediction', exact: true }).click()
      await step('The Series B closes by September.').waitFor()
      await click('Exact %')
      await page.getByLabel('Exact percentage').fill('0')
      await click('Save estimate and see evidence')
      await click('Back to overview')
      await page.getByText('Waiting for critical information', { exact: true }).waitFor()
      await click('Review assumption')
      await step('A second team can cover the transition.').waitFor()
      await page
        .locator('[data-check="2"]')
        .getByLabel('What have you verified, and where?')
        .fill('The project lead confirmed coverage.')
      await chip('Confirmed').click()
      await page.getByText('Ready to decide', { exact: true }).waitFor()
      await shot('ready')
      await click('Back to overview')
      await click('Make my assessment')
      await page.getByRole('heading', { name: 'What would you do now?' }).waitFor()
      await click('Back to overview')
      await click('Finish later')
      await waitForTitle('sky · Decisions')
      const run = await f.wizard.get(id)
      const record = run.openText ?? ''
      assert({
        given: 'a compound question from an older decision, a documented fact and a question awaiting confirmation',
        should: 'guide the next investigation with the answer, retain sources and follow-ups and require no guesses',
        actual: [
          odds,
          read,
          /option \d/i.test(prose),
          record.includes('Confirm the launch date with the team.'),
          record.includes('Send a report every Friday.'),
          waitingFits,
          canAdvance,
          record.includes('The project lead confirmed coverage.'),
          record.includes('90%'),
          record.includes('My initial estimate — 0%'),
          record.includes('My odds for the outcome I want: Over 80%'),
          record.includes('Sky suggested for “Hire a VP of Sales now”'),
          errors,
        ],
        expected: [[0, 0, 0, 0], ['execution'], false, true, true, true, 0, true, false, true, true, true, []],
      })
    } finally {
      await close()
    }
  },
)

test(
  {
    name: 'Two decision tabs keep the newer evidence and let the stale tab recover its draft',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const unexpected = async () => {
      throw new Error('No model is needed for a manual check.')
    }
    const f = await futureFixture({ guidance: { investigate: unexpected, assess: unexpected } })
    const { page, origin, errors, waitForTitle, shot, close } = await open(f)
    const release = Promise.withResolvers<void>()
    try {
      const { id } = await f.wizard.start({ statement: 'Who should lead sales?', decided: false })
      await f.settled(id)
      await f.wizard.progress(id, {
        step: 'trade',
        answers: { frame: 1, options: [0, 1], wants: [0], instinct: 1, sealed: true, sacrifice: 'Delay hiring.' },
      })
      await f.wizard.work(id, {
        kind: 'manual',
        inquiry: {
          kind: 'verification',
          belief: 'The pilot has funding.',
          option: null,
          impact: 'We may need to wait.',
        },
      })
      const url = `${origin}/future/decisions/new/${id}`
      const progress = `**/decisions/wizard/${id}/progress`
      const other = await page.context().newPage()
      other.on('pageerror', (error) => errors.push(error.message))
      const edit = (tab: Page) => tab.locator('[data-check="0"] > summary').click()
      const field = (tab: Page) => tab.getByLabel('What have you verified, and where?')
      const finish = (tab: Page) => tab.getByRole('button', { name: 'Finish later' })
      await Promise.all([page.goto(url), other.goto(url)])
      await Promise.all([edit(page), edit(other)])
      await Promise.all([field(page).waitFor(), field(other).waitFor()])
      await waitForTitle('sky · Who leads sales through the October launch')

      // Hold the first response while the person keeps typing and then leaves the step.
      const written = Promise.withResolvers<void>()
      await other.route(
        progress,
        async (route) => {
          const response = await route.fetch()
          written.resolve()
          await release.promise
          await route.fulfill({ response })
        },
        { times: 1 },
      )
      const partial = 'The budget was approved'
      const saved = partial + ' in writing.'
      await field(other).fill(partial)
      await written.promise
      await field(other).fill(saved)
      await finish(other).click()
      release.resolve()
      await other.waitForURL('**/future/decisions')

      const local = 'I am still waiting for the budget.'
      const rejected = page.waitForResponse(progress)
      await field(page).fill(local)
      await finish(page).click()
      const response = await rejected
      const warning = page.getByRole('alert').filter({ hasText: 'This decision changed' })
      await warning.waitFor()
      await page.reload()
      await warning.waitFor()
      await edit(page)
      await page.setViewportSize({ width: 390, height: 844 })
      await shot('wizard-conflict')
      const fits = await page.locator('.sky-wizard').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      const [latest] = await Promise.all([
        page.context().waitForEvent('page'),
        warning.getByRole('link', { name: 'Open latest in a new tab' }).click(),
      ])
      await edit(latest)
      await field(latest).waitFor()
      const review = [await field(latest).inputValue(), await field(page).inputValue(), await field(page).isDisabled()]
      await latest.close()
      await page.bringToFront()
      await warning.getByRole('button', { name: 'Discard my edits and reload' }).click()
      await warning.waitFor({ state: 'hidden' })
      await edit(page)
      const reloaded = await field(page).inputValue()
      const revised = saved + ' The pilot can start.'
      await field(page).fill(revised)
      await finish(page).click()
      await waitForTitle('sky · Decisions')
      await page.goBack()
      await waitForTitle('sky · Who leads sales through the October launch')
      await edit(page)
      const restored = await field(page).inputValue()
      await page.goForward()
      await waitForTitle('sky · Decisions')
      assert({
        given: 'a slow autosave, a queued flush and another tab editing the same evidence',
        should: 'keep the latest typing, hold the rejected draft for comparison and resume only after reloading',
        actual: [response.status(), fits, review, reloaded, restored, errors],
        expected: [409, true, [saved, local, true], saved, revised, []],
      })
    } finally {
      release.resolve()
      await close()
    }
  },
)

test(
  {
    name: 'Decision drafts survive immediate navigation and an interrupted reload',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const unexpected = async () => {
      throw new Error('No model needed.')
    }
    const f = await futureFixture({ guidance: { investigate: unexpected, assess: unexpected } })
    const { page, origin, errors, close } = await open(f)
    try {
      const { id } = await f.wizard.start({ statement: 'Who should lead sales?', decided: false })
      await f.settled(id)
      await f.wizard.progress(id, {
        step: 'overview',
        answers: { frame: 1, options: [0, 1], wants: [0], instinct: 1, sealed: true, sacrifice: 'Delay hiring.' },
      })
      await f.wizard.work(id, {
        kind: 'manual',
        inquiry: { kind: 'verification', belief: 'The pilot has funding.', option: null, impact: '' },
      })
      const url = `${origin}/future/decisions/new/${id}`
      const progress = `**/decisions/wizard/${id}/progress`
      const edit = () => page.locator('[data-check="0"] > summary').click()
      const evidence = page.getByLabel('What have you verified, and where?')
      const drafts = () =>
        page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('sky:pending')).length)
      await page.goto(url)
      await edit()
      await evidence.fill('The budget is in review.')
      await page.getByRole('navigation', { name: 'Breadcrumb' }).getByText('Decisions').click()
      await page.waitForURL('**/future/decisions')
      await page.goBack()
      await edit()
      const quick = await evidence.inputValue()
      await page.route(progress, (route) => route.abort(), { times: 1 })
      await evidence.fill('The budget is now approved.')
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')))
      await page.getByRole('button', { name: 'Retry save' }).waitFor()
      await page.reload()
      await edit()
      const recovered = await evidence.inputValue()
      // The service accepted the preceding save but this tab has yet to see its new revision.
      const written = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      await page.route(
        progress,
        async (route) => {
          const response = await route.fetch()
          written.resolve()
          await release.promise
          await route.fulfill({ response }).catch(() => {})
        },
        { times: 1 },
      )
      await evidence.fill('Approved in writing.')
      await written.promise
      const final = 'Approved in writing for the full year.'
      await evidence.fill(final)
      try {
        await page.reload()
        await edit()
      } finally {
        release.resolve()
      }
      const queued = await evidence.inputValue()
      const cleaned = await drafts()
      const stored = (await f.wizard.get(id)).answers
      assert({
        given: 'the breadcrumb before debounce and a reload with a dropped save',
        should: 'restore the newest evidence, save it and clear the tab recovery copy',
        actual: [quick, recovered, queued, 'checks' in stored && stored.checks?.[0]?.evidence, cleaned, errors],
        expected: ['The budget is in review.', 'The budget is now approved.', final, final, 0, []],
      })
    } finally {
      await close()
    }
  },
)

test(
  {
    name: 'Verification to-dos open the assumption and bring back fresh evidence from Today',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const belief = 'The pilot has funding.'
    const task = 'Ask the team to verify the pilot budget.'
    const quote = 'The pilot budget is approved for the full year.'
    let searches = 0
    const searched = Promise.withResolvers<void>()
    const f = await futureFixture({
      guidance: {
        async investigate(_facts, inquiry) {
          if (!inquiry?.recheck || inquiry.belief !== belief) throw new Error('Expected a targeted search.')
          searches++
          searched.resolve()
          return {
            ...ownQuestion(inquiry),
            sources: [{ kind: 'Document', file: 'projects/Atlas.md', day: null, quote }],
          }
        },
        async assess() {
          throw new Error('The funding question stays open.')
        },
      },
    })
    const { page, origin, errors, close, waitForTitle, shot } = await open(f)
    try {
      const { id } = await f.wizard.start({ statement: 'Who should lead sales?', decided: false })
      await f.settled(id)
      await f.wizard.progress(id, {
        step: 'overview',
        answers: { frame: 1, options: [0, 1], wants: [0], instinct: 0, sealed: true, sacrifice: 'Delay hiring.' },
      })
      await f.wizard.work(id, { kind: 'manual', inquiry: { kind: 'verification', belief, option: null, impact: '' } })
      await page.goto(origin + '/future/decisions/new/' + id)
      const panel = page.locator('[data-check="0"]')
      await panel.locator(':scope > summary').click()
      await panel.getByLabel('What would settle this?').fill(task)
      const { chip } = wizardControls(page)
      await chip('Still open').click()
      await chip('I might decide differently').click()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('Add to Today').click()
      await panel.getByRole('link', { name: 'Added to Today' }).waitFor()
      await shot('decision-linked')
      await panel.getByRole('link', { name: 'Added to Today' }).click()
      const todo = page.getByRole('link', { name: task, exact: true })
      await todo.waitFor()
      const href = await todo.getAttribute('href')
      await todo.click()
      await panel.getByRole('link', { name: 'Added to Today' }).waitFor()
      await waitForTitle('sky · Who leads sales through the October launch')
      await page.goBack()
      await todo.waitFor()
      const written = page.waitForResponse('**/day/*/item')
      await button('Mark done').first().click()
      const response = await written
      if (!response.ok()) throw new Error(await response.text())
      await searched.promise
      await f.settled(id)
      await page.goto(origin + '/future/decisions')
      await page.getByText('New evidence · ' + belief).waitFor()
      await page.getByRole('link', { name: 'Review assumption' }).click()
      await panel.getByText('“' + quote + '”').waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      await shot('decision-new-evidence')
      const fits = await page.locator('.sky-wizard').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      await button('Mark as reviewed and keep open').click()
      await page.getByText('Waiting for critical information', { exact: true }).waitFor()
      await button('Check again').click()
      await panel.getByText(/Sky found no new sources/).waitFor()
      const record = await f.wizard.get(id)
      assert({
        given: 'a pivotal open question, a completed verification to-do, a reviewed quote and an identical recheck',
        should: 'return to the same assumption, keep one citation and wait for the person to verify it',
        actual: [
          href,
          f.items.length,
          searches,
          fits,
          'checks' in record.answers && record.answers.checks?.[0]?.result,
          record.plan?.kind === 'deciding' && record.plan.guide?.questions.map((q) => q.sources.length),
          await button('Make my assessment').count(),
          errors,
        ],
        expected: ['/future/decisions/' + record.open + '/assumptions/0', 1, 2, true, 'open', [1], 0, []],
      })
    } finally {
      await close()
    }
  },
)
