import { assert, test } from '#test'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

test(
  { name: 'The sidebar says when Beeper chats stopped saving and links to the Beeper page', timeout: 60000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      { initialMarkdown: '# Sample\n', tempPrefix: 'sky-beeper-notice-browser-' },
      async ({ page, origin, errors }) => {
        const message =
          'No Beeper chats have been saved for 3 hours. Beeper Desktop is closed, and it did not start when Sky opened it. Open it from Applications.'
        await page.route('**/settings/_api/settings', (route) =>
          route.fulfill({ json: { theme: 'light', textSize: 'default' } }),
        )
        await page.route('**/settings/_api/connections?accountsOnly=true', (route) =>
          route.fulfill({
            json: { google: { client: false, accounts: [], setup: [], leftovers: [] }, secrets: [] },
          }),
        )
        await page.route('**/settings/_api/connections/beeper', (route) =>
          route.fulfill({ json: { running: false, connected: true, accounts: [], held: [] } }),
        )
        await page.route(/\/settings\/_api\/connections\/slack(?:\?|$)/, (route) =>
          route.fulfill({ json: { installed: false, ok: false } }),
        )
        await page.route('**/service/status', (route) =>
          route.fulfill({
            json: { data: { pending: null, holding: [], beeper: { title: 'Beeper sync paused', message } } },
          }),
        )
        await page.setViewportSize({ width: 1400, height: 1000 })
        await page.goto(`${origin}/settings/connections`)
        const notice = page.locator('.sky-restart').filter({ hasText: 'Beeper sync paused' })
        await notice.waitFor()
        assert({
          given: 'the service reporting that Beeper chats stopped saving',
          should: 'show the title and reason in the sidebar, with a link to the Beeper page, and no page errors',
          actual: [
            (await notice.innerText()).includes(message),
            await notice.getByRole('link', { name: 'View Beeper connection', exact: true }).getAttribute('href'),
            errors,
          ],
          expected: [true, '/settings/connections/beeper', []],
        })
      },
    )
  },
)
