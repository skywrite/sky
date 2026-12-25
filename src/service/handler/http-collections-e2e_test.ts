import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { fixture } from './collections/fixture.ts'
import { launchSharedBrowser } from './httpWysiwygE2eTestHelpers.ts'

for (const width of [1440, 393])
  test(
    {
      name: `Collections opens from More, filters in place and shares a selection at ${width}px`,
      ignore: env.get('SKY_BROWSER_TESTS') !== '1',
      timeout: 75000,
    },
    async () => {
      const question = 'Atlas calls where we discussed trail signs'
      const questions: string[] = []
      let release: () => void = () => {}
      const delayed = new Promise<void>((resolve) => {
        release = resolve
      })
      const f = await fixture(async ({ query }) => {
        questions.push(query)
        if (query === 'offline maps this summer') throw new Error('Unavailable')
        if (query === 'all meetings') {
          await delayed
          return '{ meetings { path } }'
        }
        if (query === question) return '{meetings(where: {series:"Atlas Call", bodyContains:"trail signs"}) {path}}'
        if (query === 'meetings or library')
          return '{ meetings { path } documents(where:{pathContains:"/library/"}) { path } }'
        return 'NONE'
      })
      const server = serve({ fetch: f.app.fetch, hostname: '127.0.0.1', port: 0 })
      const addr = server.address()
      if (!addr || typeof addr === 'string') throw new Error('No address')
      const url = 'http://127.0.0.1:' + addr.port
      let browser
      try {
        browser = await launchSharedBrowser()
        const page = await browser.newPage({
          viewport: { width, height: width === 393 ? 852 : 960 },
          reducedMotion: 'reduce',
        })
        page.setDefaultTimeout(5500)
        const errors: string[] = []
        page.on('pageerror', (e) => errors.push(e.message))
        const capture = async (name: string) => {
          const dir = env.get('SKY_COLLECTION_SCREENSHOTS')
          if (dir) await page.screenshot({ path: path.join(dir, name + '-' + width + '.png'), animations: 'disabled' })
        }
        const button = (name: string) => page.getByRole('button', { name, exact: true }).last()
        const title = async (name: string) => page.waitForFunction((t) => document.title === 'sky · ' + t, name)
        const label = width === 393 ? 'Field calls' : 'Team calls'
        try {
          await page.goto(url + '/collections/new')
          await title('New Collection')
          await button('More').click()
          await page.getByRole('link', { name: 'Collections', exact: true }).click()
          await title('Collections')
          const empty = page.locator('.skc-empty')
          await empty.getByRole('button', { name: 'New collection' }).waitFor()
          await page.evaluate(() => document.fonts.ready.then(() => true))
          await capture('Empty')
          const centered = await empty.evaluate((el) => {
            const center = (node: Element) => {
              const rect = node.getBoundingClientRect()
              return rect.left + rect.width / 2
            }
            return [...el.querySelectorAll('h2,p,button')].map((child) => Math.abs(center(child) - center(el)) < 1)
          })
          assert({
            given: 'an empty collection list opened from More',
            should: 'center the heading, description and action and leave Collections out of primary navigation',
            actual: [
              centered,
              await page.locator('.sky-side-primary').getByText('Collections', { exact: true }).count(),
            ],
            expected: [[true, true, true], 0],
          })
          await button('New collection').click()
          const field = page.getByRole('textbox', { name: 'Search documents' })
          await field.waitFor()
          await title('New Collection')
          const interpreting = page.waitForRequest((req) => req.url().endsWith('/_api/interpret'))
          await field.fill('all meetings')
          await interpreting
          await field.fill('Atlas calls where')
          await field.fill(question)
          const filtered = page.getByRole('group', { name: 'Notebook query' })
          await filtered.getByText(/Meetings · series .* · text /).waitFor()
          release()
          await page.getByText('1 document', { exact: true }).first().waitFor()
          await capture('Interpreted')
          await page.keyboard.press('Control+k')
          assert({
            given: 'a long search and the search shortcut',
            should: 'wrap the text at the available width and select it in place',
            actual: await field.evaluate((el: HTMLTextAreaElement) => [
              el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
              document.activeElement === el,
              el.selectionEnd - el.selectionStart,
            ]),
            expected: [true, true, question.length],
          })
          assert({
            given: 'a delayed interpretation and quick edits to the search',
            should: 'only use the latest query, show the matching transcript, and fit the screen',
            actual: [
              questions.slice(),
              await page.locator('.skc-doc mark').first().innerText(),
              await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            ],
            expected: [['all meetings', question], 'trail signs', false],
          })
          await button('Search as typed').click()
          await page.getByText('No matching documents').waitFor()
          await field.fill('offline maps this summer')
          await page.getByText('Couldn’t build a notebook query. Searching as typed.').waitFor()
          await page.getByText('2 documents', { exact: true }).first().waitFor()
          await field.fill(question)
          await field.press('Enter')
          const removeQuery = button('Remove Notebook query ' + question)
          await removeQuery.waitFor()
          await button('Edit search').click()
          await filtered.getByRole('button', { name: /^Meetings · series/ }).click()
          await filtered.locator('pre').filter({ hasText: 'bodyContains: "trail signs"' }).waitFor()
          await capture('Query')
          assert({
            given: 'the interpreted query opened under its summary',
            should: 'keep actions above the code, wrap within the screen and distinguish fields, arguments and strings',
            actual: await filtered.evaluate((group) => {
              const code = group.querySelector('pre')!
              const colors = ['name', 'arg', 'string'].map(
                (type) => getComputedStyle(code.querySelector('.sky-gql-' + type)!).color,
              )
              return [
                group.querySelector('.skc-query-actions')!.getBoundingClientRect().bottom <=
                  code.getBoundingClientRect().top,
                code.scrollWidth <= code.clientWidth + 1 && group.scrollWidth <= group.clientWidth + 1,
                new Set(colors).size,
              ]
            }),
            expected: [true, true, 3],
          })
          await button('Add filter').click()
          await button('Close filters').click()
          await removeQuery.click()
          await field.fill('atlas call')
          await page.getByRole('option', { name: /Meeting series.*Atlas Call/ }).waitFor()
          await capture('Suggestions')
          await field.press('ArrowDown')
          await field.press('Enter')
          await page.getByText('2 documents', { exact: true }).first().waitFor()
          await button('Browse filters').click()
          const picker = page.locator('.skc-category strong')
          await picker.first().waitFor()
          const starts = await picker.evaluateAll((rows) => rows.map((el) => el.getBoundingClientRect().left))
          assert({
            given: 'all five filter types on a ' + width + 'px screen',
            should: 'line up every label in a single column',
            actual: [starts.length, new Set(starts).size],
            expected: [5, 1],
          })
          await capture('Filters')
          await button('Project').click()
          await button('Close filters').click()
          const interpretedTrailSigns = page.waitForResponse((res) => res.url().endsWith('/_api/interpret'))
          await field.fill('trail signs')
          await page.getByText('1 document', { exact: true }).first().waitFor()
          await page.locator('.skc-doc').first().click()
          await title('Atlas Call · Summer roadmap')
          await page.getByText('Transcript · Notes.vtt', { exact: true }).waitFor()
          const match = async (term: string) =>
            page.waitForFunction(
              (text) => CSS.highlights.get('sky-find-current')?.values().next().value?.toString() === text,
              term,
            )
          await match('trail signs')
          // Wait for the background broad-topic interpretation to land while the preview modal is open;
          // refetching matches must not unmount DocumentRows or dismiss the open preview.
          await interpretedTrailSigns
          await match('trail signs')
          await button('Close document').click()
          await title('New Collection')
          const interpretedOfflineMaps = page.waitForResponse((res) => res.url().endsWith('/_api/interpret'))
          await field.fill('offline maps')
          await page.getByText('2 documents', { exact: true }).first().waitFor()
          await page.locator('.skc-doc').first().click()
          await match('offline maps')
          await interpretedOfflineMaps
          await match('offline maps')
          await button('Close document').click()
          await title('New Collection')
          await field.fill('')
          await page.getByRole('checkbox', { name: 'Atlas Call · A new trail guide' }).click()
          await button('Add documents').click()
          await page.getByRole('dialog').getByRole('checkbox', { name: 'Employee handbook' }).click()
          await button('Include 1 document').click()
          await button('Save collection').click()
          await page.getByRole('textbox', { name: /^Name/ }).fill(label)
          await page.getByRole('dialog').getByRole('button', { name: 'Save collection' }).click()
          await title(label)
          await capture('Collection')
          await page.reload()
          await title(label)
          await button('Share').click()
          await title('Share Collections · Connection')
          await page.locator('.skc-switch label').filter({ hasText: 'Agent' }).click()
          await page.getByRole('combobox', { name: 'Agent', exact: true }).selectOption('eleanor')
          await button('Review access').click()
          const dialog = page.getByRole('dialog')
          await dialog.getByText('2 documents', { exact: true }).first().waitFor()
          await capture('Review')
          await dialog.getByRole('button', { name: 'Share collections' }).click()
          await button('Done').click()
          await title(label)
          await button('Edit collection').click()
          await title('Edit ' + label)
          await page.goBack()
          await title(label)
          await page.goForward()
          await title('Edit ' + label)
          const key = page.url().split('/').at(-1)!
          await page.goto(url + '/agents/new?collection=' + key)
          await page.getByRole('checkbox', { name: label }).waitFor()
          assert({
            given: 'a reviewed share and navigation to new agent setup',
            should: 'keep the expected collection selected without page errors or overflow',
            actual: [
              await page.getByRole('checkbox', { name: label }).isChecked(),
              errors,
              await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            ],
            expected: [true, [], false],
          })
          await button('New collection').click()
          await title('New Collection')
          await field.fill('atlas')
          await page.locator('.skc-doc').first().waitFor()
          await button('Share Collections').click()
          await title('New Agent')
          await page.goto(url + '/search?q=trail')
          await button('Save as collection').click()
          await title('New Collection')
          await page.locator('.skc-doc').first().waitFor()
          assert({
            given: 'a search saved from the results page',
            should: 'keep the query',
            actual: await field.inputValue(),
            expected: 'trail',
          })
          await field.fill('meetings or library')
          await filtered.waitFor()
          await page.getByText('4 documents', { exact: true }).first().waitFor()
          await button('Save collection').click()
          await page.getByRole('textbox', { name: /^Name/ }).fill('Selected sources')
          await page.getByRole('dialog').getByRole('button', { name: 'Save collection' }).click()
          await title('Selected sources')
          await page.reload()
          await page.locator('.skc-query-details').getByText('meetings or library', { exact: true }).waitFor()
          await button('meetings or library').press('Enter')
          await page.locator('.skc-query-details .sky-gql-string').waitFor()
          await page.evaluate(() => {
            Object.defineProperty(navigator, 'clipboard', {
              value: { writeText: () => Promise.reject(new Error('Clipboard unavailable')) },
            })
          })
          await button('Copy query').click()
          await page.getByText('Couldn’t copy the query. Select the code below to copy it.').waitFor()
          await page.getByText('4 documents', { exact: true }).first().waitFor()
          assert({
            given: 'a model-suggested union saved directly from the preview',
            should: 'persist the GraphQL selection without repeating the model call on reload',
            actual: [
              (await page.locator('.skc-query-details pre').textContent())?.includes('pathContains: "/library/"'),
              questions.filter((q) => q === 'meetings or library').length,
            ],
            expected: [true, 1],
          })
          await page.goto(url + '/collections/share?id=' + key)
          await title('Share Collections · Connection')
          await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Jane Doe')
          await page.getByRole('textbox', { name: 'Email address' }).fill('jane@example.com')
          await button('Review access').click()
          await dialog.getByText('Notes.vtt', { exact: true }).waitFor()
          await button('Create invitation').click()
          await title('Shared with Jane Doe')
          const link = await page.getByRole('textbox', { name: 'Invitation link' }).inputValue()
          await button('Done').click()
          await title(label)
          await page.getByRole('button', { name: /Jane Doe.*jane@example.com/ }).waitFor()
          await button('All Collections').click()
          await button('Connections').click()
          await title('Connections')
          await page.getByText('jane@example.com', { exact: true }).first().waitFor()
          await page.locator('.skc-line').filter({ hasText: label }).first().click()
          await dialog.locator('summary').click()
          await dialog.getByText('Notes.vtt', { exact: true }).waitFor()
          await button('Remove access').click()
          await button('Confirm removal').click()
          await dialog.waitFor({ state: 'hidden' })
          const res = await f.app.request(link, { headers: { 'tailscale-user-login': 'jane@example.com' } })
          assert({
            given: 'a removed connection',
            should: 'immediately block that invitation without browser errors',
            actual: [res.status, errors],
            expected: [403, []],
          })
        } catch (e) {
          await capture('Failure')
          throw e
        } finally {
          await page.close()
        }
      } finally {
        await browser?.close()
        if ('closeAllConnections' in server) server.closeAllConnections()
        server.close()
        await f.close()
      }
    },
  )

test(
  {
    name: 'Project builder, pinned passage, document action and selective attachment review',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await fixture(async ({ query, history }) =>
      query.includes('unresolved')
        ? 'NONE'
        : history?.length
          ? '{ meetings(where:{series:"Atlas Call",bodyContains:"trail signs"}) {path} }'
          : '{ meetings(where:{series:"Atlas Call"}){path} }',
    )
    const server = serve({ fetch: f.app.fetch, hostname: '127.0.0.1', port: 0 })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Missing local port')
    const base = 'http://127.0.0.1:' + addr.port
    let browser
    try {
      await f.projects.create(
        { id: 'atlas', title: 'Atlas pilot', outcome: 'Review project evidence.' },
        '2031-01-15 12:00',
      )
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1220, height: 850 }, reducedMotion: 'reduce' })
      page.setDefaultTimeout(6500)
      const error: string[] = []
      page.on('pageerror', (e) => error.push(e.message + ' ' + e.stack?.slice(0, 300)))
      page.on('response', (res) => {
        if (res.status() >= 500 || (res.status() >= 400 && res.url().includes('/collections/')))
          error.push(res.status() + ' ' + res.url())
      })
      const button = (name: string) => page.getByRole('button', { name, exact: true }).last()
      const capture = async (name: string) => {
        const dir = env.get('SKY_COLLECTION_SCREENSHOTS')
        if (dir) await page.screenshot({ path: path.join(dir, name + '.png'), animations: 'disabled' })
      }
      try {
        await page.goto(base + '/projects/atlas')
        const tab = page.getByRole('tab', { name: 'Documents' })
        await tab.click()
        await button('Create collection').click()
        const search = page.getByRole('textbox', { name: 'Search documents' })
        await search.fill('Atlas calls')
        await page.getByText('2 documents', { exact: true }).waitFor()
        await page.getByRole('textbox', { name: 'Refine this request' }).fill('only trail signs')
        await button('Refine').click()
        await page.getByText('1 document', { exact: true }).waitFor()
        await page.getByRole('textbox', { name: 'Refine this request' }).fill('unresolved')
        await button('Refine').click()
        await page.getByText(/Couldn’t apply that refinement/).waitFor()
        assert({
          given: 'a follow-up without a valid interpretation',
          should: 'keep the last results and block saving until resolved',
          actual: [
            await page.getByText('1 document', { exact: true }).isVisible(),
            await button('Save collection').isDisabled(),
          ],
          expected: [true, true],
        })
        await button('Undo refinement').click()
        await page.getByText('1 document', { exact: true }).waitFor()
        await page.getByRole('textbox', { name: 'Refine this request' }).waitFor()
        await capture('ProjectBuilder')
        await button('Save collection').click()
        await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Pilot material')
        await button('Save and select').click()
        await page.getByRole('link', { name: /Pilot material/ }).waitFor()
        await page.getByText('Review changes and access history').click()
        await button('Approve and pin versions').click()
        await page.getByText(/Review 1 ·/).waitFor()
        await page.getByText(/0 new · 0 revised/).waitFor()
        await capture('ProjectReview')
        await page.goto(base + '/projects/atlas')
        await tab.click()
        await page.getByRole('button', { name: /Atlas Call.*Summer roadmap/ }).click()
        await button('Transcript · Notes.vtt').click()
        await button('Mark inspected').click()
        await page.getByText(/1 inspected/).waitFor()
        await capture('Passage')
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
        await button('Copy citation').click()
        await page.getByText('Citation copied').waitFor()
        const citation = await page.evaluate(() => navigator.clipboard.readText())
        await page.goto(citation)
        await page
          .getByText(/trail signs on Friday/)
          .first()
          .waitFor()
        await page.getByRole('combobox', { name: 'Go to passage' }).waitFor()
        assert({
          given: 'a pinned project review reopened by its citation',
          should: 'restore the inspected cue and specific title',
          actual: [
            new URL(citation).searchParams.get('revision')?.length,
            await page.title(),
            await button('Mark unread').isVisible(),
          ],
          expected: [64, 'sky · Atlas Call · Summer roadmap', true],
        })
        await button('Close document').click()
        await page.getByText('Pilot material', { exact: true }).first().click()
        await button('Share').click()
        await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Jane Doe')
        await page.getByRole('textbox', { name: 'Email address' }).fill('jane@example.com')
        await button('Review access').click()
        await page.getByRole('checkbox', { name: 'Notes.vtt' }).uncheck()
        await page.getByText(/0 transcript files/).waitFor()
        await button('Create invitation').click()
        const link = await page.getByRole('textbox', { name: 'Invitation link' }).inputValue()
        const result = await (
          await f.app.request(link, { headers: { 'Tailscale-User-Login': 'jane@example.com' } })
        ).text()
        await button('Done').click()
        await page.getByRole('button', { name: /Jane Doe.*jane@example.com/ }).click()
        await button('Review changes').click()
        await page.getByText(/0 transcript files/).waitFor()
        const retained = !(await page.getByRole('checkbox', { name: 'Notes.vtt' }).isChecked())
        await button('Update access').click()
        await page.getByRole('dialog').waitFor({ state: 'hidden' })
        await page.goto(base + '/collections?document=' + encodeURIComponent('library/Handbook.md'))
        await button('Add').click()
        await page.getByText('Employee handbook', { exact: true }).first().waitFor()
        assert({
          given: 'a withheld transcript and a manual addition from the document',
          should: 'keep the notes and exclude the transcript from the invitation',
          actual: [result.includes('Notes.vtt'), result.includes('Summer roadmap'), retained, error],
          expected: [false, true, true, []],
        })
      } catch (e) {
        await capture('ProjectFailure')
        throw new Error(error.join('\n') + '\n' + String(e))
      } finally {
        await page.close()
      }
    } finally {
      await browser?.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      server.close()
      await f.close()
    }
  },
)
test(
  {
    name: 'A private project can start without a model, pin documents, record a decision and delegate only a reviewed brief',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const f = await fixture()
    const server = serve({ fetch: f.app.fetch, hostname: '127.0.0.1', port: 0 })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Missing local port')
    let browser
    try {
      const base = 'http://127.0.0.1:' + addr.port
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1350, height: 970 }, reducedMotion: 'reduce' })
      page.setDefaultTimeout(6500)
      const errors: string[] = []
      const sent: Record<string, unknown>[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.route('**/agents/_api/*/assignments', async (route) => {
        sent.push(route.request().postDataJSON())
        await route.fulfill(
          sent.length === 1
            ? { status: 503, json: { message: 'Response unavailable' } }
            : { json: { selected: { id: 'atlas-assignment' } } },
        )
      })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const tab = (name: string) => page.getByRole('tab', { name })
      const input = (name: string) => page.getByRole('textbox', { name, exact: true })
      await page.goto(base + '/projects')
      await button('＋ New project').click()
      await input('What would you like to accomplish?').waitFor()
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky · Projects')
      await page.goForward()
      await page.waitForFunction(() => document.title === 'sky · New Project')
      await page.reload()
      await input('What would you like to accomplish?').fill('Launch Atlas')
      await button('Send').click()
      await button('Edit brief myself').click()
      await input('Project name').fill('Atlas')
      await input('Outcome').fill('Deliver the pilot to the first group of hikers.')
      await button('＋ Add goal').click()
      await input('Goal 1').fill('The first group completes the route')
      await input('First result').fill('Compare the trail maps')
      await button('Choose sources').click()
      await button('Browse').click()
      await page.getByRole('checkbox', { name: 'Employee handbook' }).check()
      await button('Use selection').click()
      await button('Start project').click()
      await tab('Documents').click()
      await page.getByText('Review changes and access history').click()
      await button('Approve and pin versions').click()
      await page.getByText(/Review 1 ·/).waitFor()
      await tab('Decisions').click()
      await button('＋ Add decision').click()
      await input('What needs deciding?').fill('Which trail?')
      await button('Save activity').click()
      await button('Review decision').click()
      await button('Complete Which trail?').click()
      await input('What did you decide?').fill('Take the shorter route.')
      await input('Why this choice?').fill('It meets the time limit.')
      await button('Choose pinned sources').click()
      await page.getByRole('checkbox', { name: /Employee handbook/ }).check()
      await button('Save decision').click()
      await page.getByText('Decision History', { exact: true }).waitFor()
      await page.reload()
      await tab('Team').click()
      await page.getByRole('combobox', { name: 'Choose agent' }).selectOption({ index: 1 })
      await page.getByRole('combobox', { name: 'Project role' }).selectOption('lead')
      await button('Add to team').click()
      await button('Assign to agent').click()
      const project = (await f.projects.list())[0]!
      const basis = project.activities.find((a) => a.kind === 'decision')?.decisionBasis
      const overview = await (await page.request.get(base + '/collections/_api')).json()
      assert({
        given: 'an independently named project, a pinned document, and an agent role',
        should: 'persist the decision basis without granting access or sending a task',
        actual: [
          project.title,
          project.sky.mode,
          project.goals?.[0]?.title,
          project.team?.[0]?.role,
          basis?.rationale,
          basis?.citations[0]?.title,
          overview.collections[0].access,
          sent.length,
        ],
        expected: [
          'Atlas',
          'off',
          'The first group completes the route',
          'lead',
          'It meets the time limit.',
          'Employee handbook',
          [],
          0,
        ],
      })
      await input('Brief to send').fill('Compare two paved routes.')
      await button('Send assignment').click()
      await button('Retry assignment').waitFor()
      await page.reload()
      await tab('Team').click()
      await button('Retry assignment').click()
      await page.getByRole('button', { name: /Review .*’s work/ }).waitFor()
      const result = await f.projects.get(project.id)
      await tab('Brief').click()
      const dir = env.get('SKY_WORKSTREAM_CAPTURE_SCREENSHOTS')
      if (dir) await page.screenshot({ path: path.join(dir, 'assigned-brief.png'), animations: 'disabled' })
      await page.setViewportSize({ width: 393, height: 850 })
      await tab('Decisions').click()
      await button('View result').click()
      await page.getByText('It meets the time limit.', { exact: false }).waitFor()
      if (dir) await page.screenshot({ path: path.join(dir, 'decision-phone.png'), animations: 'disabled' })
      assert({
        given: 'a lost response and a reload',
        should: 'reuse the confirmed brief and persist one assignment with no project documents in the payload',
        actual: [sent.length, sent[0], Object.keys(sent[0]!).sort(), result?.activities[0]?.agentTask?.workId, errors],
        expected: [2, sent[1], ['action', 'brief', 'requestId', 'title'], 'atlas-assignment', []],
      })
    } finally {
      await browser?.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
      server.close()
      await f.close()
    }
  },
)

test(
  {
    name: 'Collection refinements keep one draft, selections and exact previous searches inside the builder',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 30000,
  },
  async () => {
    const prompts: string[][] = []
    const f = await fixture(async ({ query, history = [] }) => {
      prompts.push([...history.map((h) => h.request), query])
      if (query === 'Only trail signs') return '{ meetings(where:{bodyContains:"trail signs"}) { path } }'
      if (query === 'Only the library') return '{ documents(where:{pathContains:"/library/"}) { path } }'
      return '{ meetings(where:{series:"Atlas Call"}) { path } }'
    })
    const server = serve({ fetch: f.app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing local port')
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 390, height: 860 }, reducedMotion: 'reduce' })
      page.setDefaultTimeout(6000)
      const writes: string[] = []
      page.on('request', (req) => {
        const path = new URL(req.url()).pathname
        if (req.method() === 'POST' && (/^\/chat\b/.test(path) || /\/(save|share)$/.test(path))) writes.push(path)
      })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const refine = async (text: string) => {
        await page.getByRole('textbox', { name: 'Refine this request' }).fill(text)
        await button('Refine').click()
      }
      const excluded = page.getByRole('checkbox', { name: 'Atlas Call · A new trail guide' })
      await page.goto('http://127.0.0.1:' + address.port + '/collections/new')
      await page.getByRole('textbox', { name: 'Search documents' }).fill('Atlas calls')
      await page.getByRole('group', { name: 'Notebook query' }).waitFor()
      await excluded.uncheck()
      await page.getByText('1 document', { exact: true }).waitFor()
      await refine('Only trail signs')
      await page
        .getByRole('group', { name: 'Notebook query' })
        .getByText(/trail signs/)
        .waitFor()
      await refine('Only the library')
      await page.getByRole('checkbox', { name: 'Employee handbook' }).waitFor()
      await page.getByText('2 earlier searches', { exact: true }).click()
      const history = page.locator('.sky-object-history')
      const dir = env.get('SKY_COLLECTION_SCREENSHOTS')
      if (dir) await page.screenshot({ path: path.join(dir, 'SearchHistory.png'), fullPage: true })
      assert({
        given: 'two follow-ups on a phone',
        should: 'retain readable searches and just one current editor, with no Chat or save actions',
        actual: [
          prompts,
          await history.getByRole('textbox').count(),
          await button('Refine').count(),
          await history.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          writes,
        ],
        expected: [
          [
            ['Atlas calls'],
            ['Atlas calls', 'Only trail signs'],
            ['Atlas calls', 'Only trail signs', 'Only the library'],
          ],
          0,
          1,
          true,
          [],
        ],
      })
      await button('Add filter').click()
      await page.getByRole('button', { name: 'Close filters' }).click()
      await button('Edit search').click()
      await page.getByText('2 earlier searches', { exact: true }).click()
      await button('Restore search').last().click()
      await page
        .getByRole('group', { name: 'Notebook query' })
        .getByText(/trail signs/)
        .waitFor()
      await button('Undo refinement').click()
      await excluded.waitFor()
      assert({
        given: 'restoring a prior query and then undoing the first refinement',
        should: 'restore both exact proposals without calling a model, keeping exclusions and the builder title',
        actual: [
          prompts.length,
          await excluded.isChecked(),
          await button('Undo refinement').count(),
          await page
            .getByRole('status')
            .filter({ hasText: /^1 document$/ })
            .count(),
          await page.title(),
          writes,
        ],
        expected: [3, false, 0, 1, 'sky · New Collection', []],
      })
      await refine('Only trail signs')
      await page
        .getByRole('group', { name: 'Notebook query' })
        .getByText(/trail signs/)
        .waitFor()
      await button('Save collection').click()
      await page.getByRole('textbox', { name: /^Name/ }).fill('Atlas planning')
      await page.getByRole('dialog').getByRole('button', { name: 'Save collection' }).click()
      await button('Edit collection').click()
      await page.reload()
      await button('Edit search').click()
      await button('Run previous search').waitFor()
      await page
        .getByRole('group', { name: 'Notebook query' })
        .getByText(/trail signs/)
        .waitFor()
      assert({
        given: 'a saved search reopened after reloading the editor',
        should: 'use the saved query and require an explicit request to regenerate an earlier one',
        actual: [prompts.length, await button('Undo refinement').count(), await page.title(), writes],
        expected: [4, 0, 'sky · Edit Atlas planning', ['/collections/_api/save']],
      })
    } finally {
      await browser?.close()
      server.close()
      await f.close()
    }
  },
)
