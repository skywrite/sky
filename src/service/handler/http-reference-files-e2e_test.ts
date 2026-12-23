// Run with SKY_BROWSER_TESTS=1 bun test service/handler/http-reference-files-e2e_test.ts.
import type { Page } from 'playwright'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { fileChatHost } from './chat/filesTestHelpers.ts'
import { openDocumentMenu } from './httpWysiwygE2eTestHelpers.ts'
import { withMadePage } from './made/pageTestHelpers.ts'

const only = { ignore: env.get('SKY_BROWSER_TESTS') !== '1', timeout: 60000 }

/** The names in the row at the top of Sky Made, or on the page with all of them. */
const names = (page: Page, where: string) => page.locator(`${where} .sky-ref-name`).allTextContents()
const see = (page: Page, title: string) => page.getByRole('button', { name: `See ${title}`, exact: true })

/** Where everything the two pages share stands. */
const frame = (page: Page) =>
  page.evaluate(() => {
    const at = (selector: string) => {
      const box = document.querySelector(selector)?.getBoundingClientRect()
      return box ? [box.left, box.top, box.width, box.height].map(Math.round) : null
    }
    return [at('.sky-crumbs')?.slice(0, 2), at('.sky-made-rail'), at('.sky-ref-tile .sky-ref-pic')]
  })

test(
  { name: 'Reference Files — kept from Sky Made, seen with the others, and started from in a chat', ...only },
  async () => {
    await withMadePage({ chat: (notebook) => fileChatHost(notebook).host }, async ({ page, base, errors }) => {
      const details = page.getByRole('complementary', { name: 'Details' })
      const notice = page.locator('.sky-undo-text')
      const row = page.getByRole('region', { name: 'Reference Files' })

      await page.goto(`${base}/made`)
      await row.getByRole('button', { name: 'Add a file' }).waitFor()
      const empty = await row.locator('p').textContent()
      await page.getByRole('button', { name: /Widget-V2 launch budget/ }).click()
      await details.getByRole('button', { name: 'Keep for reuse' }).click()
      await notice.waitFor()
      await see(page, 'Widget-V2 launch budget').waitFor()
      const said = await notice.textContent()
      await page.getByRole('button', { name: 'Undo' }).click()
      await row.getByRole('button', { name: 'Add a file' }).waitFor()
      await details.getByRole('button', { name: 'Keep for reuse' }).click()
      await see(page, 'Widget-V2 launch budget').locator('img').waitFor()
      await page.getByRole('button', { name: /Beach house invitation/ }).click()
      await details.getByRole('button', { name: 'Keep for reuse' }).click()
      await see(page, 'Beach house invitation').waitFor()
      assert({
        given: 'a sheet kept for reuse, taken back, kept again, and then a picture',
        should: 'say what goes there while it is empty, say it was kept, and show the last one first',
        actual: [empty, said, await names(page, '.sky-ref-recent')],
        expected: [
          'Keep a deck, a document or a picture here, and Sky can make the next one from it.',
          'Kept in Reference Files',
          ['Beach house invitation', 'Widget-V2 launch budget'],
        ],
      })

      await see(page, 'Beach house invitation').click()
      await details.getByRole('button', { name: 'Start something new' }).waitFor()
      const picked = await page.title()
      const before = await frame(page)
      await row.getByRole('button', { name: 'See all' }).click()
      await page.locator('.sky-ref-all .sky-ref-tile').nth(1).waitFor()
      const after = await frame(page)
      assert({
        given: 'one of them picked, then the page with all of them',
        should: 'name it in the tab, and move neither the path, the side panel nor the pictures',
        actual: [picked, await page.title(), after],
        expected: [
          'sky · Reference Files · Beach house invitation',
          'sky · Reference Files · Beach house invitation',
          before,
        ],
      })

      await see(page, 'Widget-V2 launch budget').click()
      // The left edge of the picture is its first page: the pointer turns the others.
      await details.getByRole('button', { name: 'See it large' }).click({ position: { x: 4, y: 40 } })
      const large = page.getByRole('dialog')
      const showing = (name: string) => large.getByRole('button', { name, exact: true, pressed: true })
      await showing('Page 1').waitFor()
      await page.keyboard.press('ArrowRight')
      await showing('Page 2').waitFor()
      await large.getByRole('button', { name: 'Start something new' }).click()
      const box = page.getByRole('textbox', { name: 'What should Sky make from this?' })
      await box.waitFor()
      await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'textbox')
      const attached = await page.locator('.sky-chat-file-name').allTextContents()
      await page.keyboard.type('Make next year’s budget')
      // The button waits until the new chat is ready to send; Enter would be lost before that.
      await page.getByRole('button', { name: 'Send', exact: true }).click()
      const sent = page.locator('.sky-bubble')
      await sent.locator('.sky-ref-clip').waitFor()
      assert({
        given: 'the sheet turned to its second page and a new chat started from it',
        should: 'open the chat with it attached and the caret waiting, and send it as a link to the sheet itself',
        actual: [
          attached,
          await sent.locator('.sky-bubble-text').textContent(),
          await sent.getByRole('link', { name: /Widget-V2 launch budget/ }).getAttribute('href'),
        ],
        expected: [
          ['Widget-V2 launch budget'],
          'Make next year’s budget',
          'https://docs.google.com/spreadsheets/d/f1/edit',
        ],
      })

      await page.getByRole('link', { name: /Sky Made/ }).click()
      await see(page, 'Widget-V2 launch budget').waitFor()
      await page.waitForFunction(
        () => document.querySelector('.sky-ref-recent .sky-ref-name')?.textContent === 'Widget-V2 launch budget',
      )
      assert({
        given: 'Sky Made again after it was used',
        should: 'show the sheet first, with no page error on the way',
        actual: [await names(page, '.sky-ref-recent'), errors],
        expected: [['Widget-V2 launch budget', 'Beach house invitation'], []],
      })
    })
  },
)

test(
  { name: 'Reference Files — a file of your own is added, filed under a subject, removed and put back', ...only },
  async () => {
    await withMadePage({ chat: (notebook) => fileChatHost(notebook).host }, async ({ f, page, base, errors }) => {
      const details = page.getByRole('complementary', { name: 'Details' })
      const notice = page.locator('.sky-undo-text')
      const subjects = () => page.locator('.sky-ref-subject').allTextContents()
      const add = async (...files: { name: string; mimeType: string; buffer: Buffer }[]) => {
        const chooser = page.waitForEvent('filechooser')
        await page.getByRole('button', { name: 'Add a file' }).click()
        await (await chooser).setFiles(files)
      }
      const plan = { name: '2026-11-02_Atlas-plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('a plan') }
      const map = { name: 'Atlas map.pdf', mimeType: 'application/pdf', buffer: Buffer.from('a map') }

      await page.goto(`${base}/made/reference-files`)
      await page.getByRole('heading', { name: 'Start from something you already have' }).waitFor()
      const title = await page.title()
      await add(plan, map)
      await notice.waitFor()
      await see(page, 'Atlas plan').click()
      await details.getByRole('button', { name: 'Subject: New' }).click()
      await page.getByRole('menuitem', { name: 'New subject…' }).click()
      await page.keyboard.type('Launch')
      await page.keyboard.press('Enter')
      await page.getByRole('heading', { name: 'Launch', exact: true }).waitFor()
      assert({
        given: 'two files added to the empty page, and one put under a new subject',
        should: 'name them without their dates, say they are on this Mac, and group them',
        actual: [
          title,
          await notice.textContent(),
          await subjects(),
          await names(page, '.sky-ref-all'),
          await details.getByText('On this Mac.').count(),
        ],
        expected: ['sky · Reference Files', 'Added 2 files', ['New', 'Launch'], ['Atlas map', 'Atlas plan'], 1],
      })

      await details.getByRole('button', { name: 'Remove from Reference Files' }).dblclick()
      await page.waitForFunction(() => document.querySelectorAll('.sky-ref-tile').length === 1)
      const removed = [await notice.textContent(), await names(page, '.sky-ref-all')]
      await page.getByRole('button', { name: 'Undo' }).click()
      await see(page, 'Atlas plan').waitFor()
      assert({
        given: 'one removed with a double click, then Undo',
        should: 'move only that one to the Trash, and bring it back under its subject',
        actual: [removed, await subjects(), (await f.referenceFiles.list()).length, errors],
        expected: [['Moved “Atlas plan” to the Trash', ['Atlas map']], ['New', 'Launch'], 2, []],
      })

      // On a phone: the picker behind the paperclip, and nothing wider than the screen.
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${base}/made`)
      await see(page, 'Atlas plan').click()
      const sheet = page.getByRole('dialog')
      await sheet.getByRole('button', { name: 'Start something new' }).waitFor()
      const phone = [
        await sheet.getByRole('button', { name: 'Show in Finder' }).count(),
        await page.locator('.sky-made .sky-scroll').evaluate((scroll) => scroll.scrollWidth - scroll.clientWidth),
      ]
      await sheet.getByRole('button', { name: 'Start something new' }).click()
      await page.locator('.sky-chat-file-name').waitFor()
      await page.getByRole('button', { name: 'Add a file' }).click()
      await page.getByRole('menuitem', { name: 'From Reference Files' }).click()
      await page.getByRole('dialog').getByRole('heading', { name: 'Launch', exact: true }).click()
      const typing = await page.evaluate(() => document.activeElement?.getAttribute('role') === 'textbox')
      await page.getByRole('button', { name: 'Attach Atlas map' }).click()
      await page.locator('.sky-chat-file-name').nth(1).waitFor()
      const hint = await page.locator('.sky-composer-editor').evaluate((editor) => {
        const shell = editor.closest('.sky-composer-shell')!.getBoundingClientRect()
        return editor.getBoundingClientRect().bottom <= shell.bottom && editor.scrollHeight <= editor.clientHeight
      })
      // The keys come up the way useKeyboardFrame.ts reports them: the page ends where they begin.
      await page.evaluate(() => {
        document.documentElement.style.setProperty('--sky-visible-height', '377px')
        document.documentElement.dataset.keyboard = ''
        window.dispatchEvent(new Event('sky-keyboard-frame'))
      })
      await page.waitForFunction(() => {
        const newest = [...document.querySelectorAll('.sky-chat-file')].at(-1)!.getBoundingClientRect()
        const writing = document.querySelector('.sky-composer-row')!.getBoundingClientRect()
        return newest.right <= innerWidth && writing.bottom <= 377
      })
      assert({
        given: 'a phone, where one starts a chat and another is added from the paperclip',
        should:
          'offer no Finder, scroll nothing sideways, leave the keyboard down while choosing, attach both, and keep the hint inside the message box',
        actual: [phone, typing, await page.locator('.sky-chat-file-name').allTextContents(), hint, errors],
        expected: [[0, 0], false, ['Atlas plan', 'Atlas map'], true, []],
      })
    })
  },
)

test({ name: 'Reference Files — a note is kept from the menu of its own page, once', ...only }, async () => {
  await withMadePage({}, async ({ f, page, base, errors }) => {
    const keep = async () => {
      await openDocumentMenu(page)
      await page.getByRole('menuitem', { name: 'Keep for reuse' }).click()
    }
    await page.goto(`${base}/explorer/${f.chat}`)
    await page.getByRole('heading', { name: 'Launch budget' }).waitFor()
    await keep()
    await page.getByText('Kept in Reference Files', { exact: true }).waitFor()
    await keep()
    await page.getByText('Already in Reference Files', { exact: true }).waitFor()
    await page.goto(`${base}/made`)
    await see(page, 'Launch budget').locator('img').waitFor()
    assert({
      given: 'Keep for reuse chosen twice in the menu of an open note',
      should: 'keep it once, show it in Sky Made, and raise no page error',
      actual: [await names(page, '.sky-ref-recent'), errors],
      expected: [['Launch budget'], []],
    })
  })
})
