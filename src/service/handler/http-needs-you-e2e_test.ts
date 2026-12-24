import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { replyDay, replyFixture } from '#lib/needsResponse/replyTestHelpers.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

test(
  {
    name: 'Needs You puts what can’t wait first, answers it in one press, and brings the rest up when that is done',
    timeout: 60000,
  },
  async (t) => {
    const f = await replyFixture()
    const today = 'time/' + dayFile(replyDay)
    const summary = path.join(path.dirname('time/' + dayFile(replyDay.addDays(-3))), 'summary.md')
    const promise = 'Send Alex Chen the signed quote'
    try {
      await runWysiwygE2e(
        t,
        {
          initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Todos\n\n- Review Atlas\n',
          file: today,
          files: {
            'people/Jane-Doe.md': '---\nname: Jane Doe\n---\n',
            'people/Alex-Chen.md': '---\nname: Alex Chen\n---\n',
            [summary]:
              '# Daily Summary\n\n## Commitments Made\n\n| What | To | When |\n| --- | --- | --- |\n| Send the signed quote | Alex Chen | |\n',
          },
          tempPrefix: 'needs-you-',
          day: true,
          store: true,
          people: true,
          now: new ZonedDateTime({ date: replyDay.ymd, time: '10:24', timezone: 'UTC' }),
          // The two requests stay: a look through this notebook would find no conversations.
          needsResponse: { ...f.host, refreshIfStale: () => {} },
          needsYou: {
            read: async (asks) =>
              asks.map(({ id }) =>
                id.endsWith('abc12')
                  ? {
                      kind: 'decision',
                      line: 'Talk about the launch brief with {from} this afternoon?',
                      people: [],
                      due: replyDay.ymd + ' 12:00',
                      answers: [
                        { short: 'Yes', says: 'Yes, this afternoon works.' },
                        { short: 'By email', says: 'Please send both questions by email.' },
                      ],
                    }
                  : { kind: 'response', line: '{from} has two questions', people: [], due: null, answers: [] },
              ),
            find: async () => [
              { commitment: 0, line: 'You promised {to} the signed quote', todo: promise, personal: false, due: null },
            ],
          },
        },
        async ({ page, origin, errors, file }) => {
          page.setDefaultTimeout(8000)
          const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true })
          const row = (text: string) => page.locator('.sky-ny-row').filter({ hasText: text })
          const settled = page.locator('.sky-ny-done')
          const dialog = page.locator('.mantine-Modal-content')
          const glance = page.locator('.sky-ny-glance')
          await page.goto(origin + '/?view=record')
          await page.locator('.sky-side').getByRole('link', { name: 'Needs You 3', exact: true }).click()
          await row('Jane Doe').waitFor()
          assert({
            given: 'a decision due at noon, a question and a promise that can wait',
            should: 'show the decision with its answers and keep the rest under one line',
            actual: [
              await page.title(),
              await glance.innerText(),
              await page.locator('.sky-ny-ghead').first().innerText(),
              await row('Jane Doe').getByRole('button').allInnerTexts(),
              await button('Two more can wait.').getAttribute('aria-expanded'),
              await row('Jane Doe').getByRole('link').getAttribute('href'),
            ],
            expected: [
              'sky · Needs You',
              'One thing can’t wait.',
              'Before Noon',
              ['Yes', 'By email'],
              'false',
              '/people/jane-doe',
            ],
          })

          f.controls.outputs.push('Yes, this afternoon works. Does 3 suit you?')
          await button('Yes, this afternoon works.').click()
          await page.locator('.sky-writing-draft-body').getByText('Does 3 suit you?').waitFor()
          assert({
            given: 'an answer pressed on the row',
            should: 'have the reply written to say it, and send nothing yet',
            actual: [
              await dialog.getByRole('radio', { name: /^Yes/ }).getAttribute('aria-checked'),
              f.generated.at(-1),
              f.sent.length,
            ],
            expected: ['true', 'Yes, this afternoon works.', 0],
          })
          await button('Review reply to Jane Doe').click()
          await button('Reply in thread').click()
          await settled.getByText('You answered').waitFor()
          // The last urgent thing is done, so the rest comes up by itself.
          await row('Alex Chen has two questions').getByRole('button', { name: 'Reply' }).waitFor()
          await page.locator('.sky-ny-more[data-open]').waitFor()
          assert({
            given: 'the reply sent from there',
            should: 'say so where the row stood, close the dialog, and show what is left',
            actual: [
              f.sent,
              await settled.innerText(),
              await glance.innerText(),
              await dialog.count(),
              new URL(page.url()).pathname,
            ],
            expected: [
              ['Yes, this afternoon works. Does 3 suit you?'],
              'You answered Jane Doe in Gmail.',
              'Two things need you. Both can wait.',
              0,
              '/needs-you',
            ],
          })

          await row('signed quote').getByRole('button', { name: 'Open' }).click()
          await button('Add to Today').click()
          await settled.filter({ hasText: promise }).waitFor()
          const added = (await readFile(file, 'utf8')).includes(promise)
          await settled.filter({ hasText: promise }).getByRole('button', { name: 'Undo' }).click()
          await row('signed quote').waitFor()
          assert({
            given: 'a promise added to today’s to-dos and then undone',
            should: 'write the to-do into the day and take it out again',
            actual: [added, (await readFile(file, 'utf8')).includes(promise)],
            expected: [true, false],
          })

          await row('two questions').getByRole('button', { name: 'Reply' }).click()
          await dialog.getByRole('button', { name: 'Tomorrow' }).click()
          await settled.filter({ hasText: 'Comes back tomorrow.' }).waitFor()
          await dialog.waitFor({ state: 'hidden' })
          await page.setViewportSize({ width: 390, height: 844 })
          await page.goto(origin + '/needs-you')
          await row('signed quote').waitFor()
          const kept = (await f.host.list()).items.map(({ sender }) => sender)
          await button('You set 1 aside').click()
          assert({
            given: 'a message put off until tomorrow, read again on a phone',
            should: 'leave it off this page with a way back, keep it in the day’s list, and fit the screen',
            actual: [
              await page.locator('.sky-ny-row').count(),
              (await page.locator('.sky-ny-log').innerText()).split(/\n+/),
              kept,
              await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
            ],
            expected: [1, ['Alex Chen has two questions.', 'comes back tomorrow', 'Bring back'], ['Alex Chen'], true],
          })
          await button('Bring back').click()
          await row('two questions').waitFor()
          assert({ given: 'the whole visit', should: 'leave no errors in the page', actual: errors, expected: [] })
        },
      )
    } finally {
      await f.dispose()
    }
  },
)
