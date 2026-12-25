import { owed, step } from '#lib/waitingOn/testHelpers.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'
import { waitingFixture } from './waitingOn/testHelpers.ts'

test(
  {
    name: 'Waiting On shows what slipped, writes the note that asks again, and takes off what arrived',
    timeout: 60000,
  },
  async (t) => {
    const now = new ZonedDateTime('2026-01-13 09:41', 'UTC')
    const venue = owed({
      id: '2026-01-08_1000_John-Smith-the-venue-contract',
      who: 'John Smith',
      what: 'the venue contract',
      line: '{who} is sending you the venue contract.',
      late: '{who} hasn’t sent the venue contract.',
      due: null,
      check: '2026-01-12',
      steps: [step('asked', '2026-01-08 10:00', null, 'When can we have the contract?')],
    })
    const plan = owed({
      id: '2026-01-07_1100_Alex-Roe-the-floor-plan',
      who: 'Alex Roe',
      what: 'the floor plan',
      line: '{who} is sending you the floor plan.',
      late: '{who} hasn’t sent the floor plan.',
      weight: 'low',
    })
    const f = await waitingFixture([owed(), plan, venue], now, 'Hi Jane, how is the NDA coming along?')
    try {
      await runWysiwygE2e(
        t,
        {
          initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- Review Atlas\n',
          file: 'time/' + dayFile(now.plainDateTime.plainDate),
          files: {
            'people/Jane-Doe.md': '---\nname: Jane Doe\n---\n',
            'people/John-Smith.md': '---\nname: John Smith\n---\n',
          },
          tempPrefix: 'waiting-on-',
          day: true,
          store: true,
          people: true,
          now,
          waitingOn: {
            store: f.store,
            check: async () => ({ outcome: 'nothing', added: 0, closed: 0 }),
            nudge: f.nudge,
          },
        },
        async ({ page, origin, errors }) => {
          page.setDefaultTimeout(8000)
          const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true })
          const row = (text: string) => page.locator('.sky-ny-row').filter({ hasText: text })
          const settled = page.locator('.sky-ny-done')
          const dialog = page.locator('.mantine-Modal-content')
          const glance = page.locator('.sky-ny-glance')
          await page.goto(origin + '/')
          await page.locator('.sky-side').getByRole('link', { name: 'Waiting On 2 off track', exact: true }).click()
          await row('Jane Doe').waitFor()
          assert({
            given: 'two things promised for last Friday, and a question nobody answered',
            should: 'keep the two apart, each with one button and the person’s page behind the name',
            actual: [
              await page.title(),
              await glance.innerText(),
              await page.locator('.sky-ny-ghead').allInnerTexts(),
              await row('Jane Doe').getByRole('button').allInnerTexts(),
              await row('Jane Doe').getByRole('link').getAttribute('href'),
            ],
            expected: [
              'sky · Waiting On',
              'Two of three are off track, and one has gone quiet.',
              ['Off Track', 'Gone Quiet'],
              ['Nudge'],
              '/people/jane-doe',
            ],
          })

          await row('Jane Doe').getByRole('button', { name: 'Nudge' }).click()
          const note = dialog.getByRole('textbox')
          await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.sky-ny-draft textarea')?.value)
          const before = [await note.inputValue(), f.sent.length]
          await note.fill('Hi Jane, any news on the NDA?')
          await dialog.getByRole('button', { name: 'Send via Slack' }).click()
          await page.getByText('Hi Jane, any news on the NDA?').last().waitFor()
          const reviewed = f.sent.length
          await page.locator('.sky-send-footer').getByRole('button', { name: 'Send via Slack' }).click()
          await settled.getByText('You nudged').waitFor()
          await dialog.first().waitFor({ state: 'hidden' })
          assert({
            given: 'the note, changed by the owner and seen once more',
            should: 'go out in their words only then, and say so where the row stood',
            actual: [
              before,
              reviewed,
              f.sent,
              (await page.locator('.sky-wo-place').allInnerTexts()).slice(0, 2).map((text) => text.split('\n')[0]),
              new URL(page.url()).pathname,
            ],
            expected: [
              ['Hi Jane, how is the NDA coming along?', 0],
              0,
              [['Jane Doe', 'Hi Jane, any news on the NDA?']],
              ['You nudged Jane Doe about the signed NDA.', 'Alex Roe hasn’t sent the floor plan.'],
              '/waiting-on',
            ],
          })

          await page.setViewportSize({ width: 390, height: 844 })
          await page.goto(`${origin}/waiting-on/${venue.id}`)
          await dialog.getByText('When can we have the contract?').waitFor()
          await dialog.getByRole('button', { name: 'I have it' }).click()
          await settled.filter({ hasText: 'the venue contract' }).waitFor()
          await dialog.waitFor({ state: 'hidden' })
          const state = async () => (await f.store.read()).items.find(({ id }) => id === venue.id)!.state
          const taken = [await settled.innerText(), await state()]
          await settled.getByRole('button', { name: 'Undo' }).click()
          await row('John Smith').waitFor()
          assert({
            given: 'something taken off from its own address on a phone, and put back',
            should: 'say what became of it, keep both, and fit the screen',
            actual: [
              taken,
              await state(),
              await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
            ],
            expected: [['You have the venue contract from John Smith.\nUndo', 'delivered'], 'open', true],
          })
          assert({ given: 'the whole visit', should: 'leave no errors in the page', actual: errors, expected: [] })
        },
      )
    } finally {
      await f.dispose()
    }
  },
)
