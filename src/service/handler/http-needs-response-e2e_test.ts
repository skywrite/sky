import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { replyFixture, replyDay, proposed, revised } from '#lib/needsResponse/replyTestHelpers.ts'
import { chatHref } from '#lib/notebook/chatPage.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { createChatRoutes } from './chat/mod.ts'
import { REPLY_TEST_DAY, replyThreadTestHost } from './chat/replyThreadsTestHelpers.ts'
import { maybeScreenshot, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

test(
  {
    name: 'Today opens the Ghostwriter editor, reviews a reply, and separates human and delegated activity',
    timeout: 60000,
  },
  async (t) => {
    const f = await replyFixture()
    try {
      await runWysiwygE2e(
        t,
        {
          initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n\n## Most Important\n\n- Review Atlas\n',
          file: 'time/' + dayFile(replyDay),
          tempPrefix: 'today-replies-',
          day: true,
          now: new ZonedDateTime({ date: replyDay.ymd, time: '10:24', timezone: 'UTC' }),
          needsResponse: f.host,
        },
        async ({ page, origin, errors }) => {
          await page.route('**/settings/_api/writing-voice/edits?*', async (route) => {
            const source = new URL(route.request().url()).searchParams.get('source')
            await route.fulfill({ json: { edits: await f.learning.edits(source ?? undefined) } })
          })
          await page.goto(origin + '/?view=record')
          const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
          const reply = button('Reply to Jane Doe')
          await reply.waitFor()
          await reply.click()
          const body = page.locator('.sky-reply-frame .sky-writing-draft-body')
          await body.getByText(proposed).waitFor()
          assert({
            given: 'the reply arrow in Today',
            should: 'show a large Ghostwriter frame with a specific title',
            actual: [
              (await page.title()).includes('Reply to Jane Doe'),
              (await page.locator('.sky-reply-dialog').boundingBox())!.width > 780,
            ],
            expected: [true, true],
          })
          await button('What Sky checked').click()
          await page.getByText(/does not include either question/).waitFor()
          await button('Back to reply').click()
          await button('Original message').click()
          await page.getByRole('link', { name: /Open Gmail/ }).waitFor()
          await button('Back to reply').click()
          const first = await button('Next reply').isEnabled()
          await button(first ? 'Next reply' : 'Previous reply').click()
          await page.locator('.sky-reply-heading').getByText('Reply to Alex Chen').waitFor()
          const edit = page.getByRole('textbox', { name: 'Edit draft text' })
          await button('Edit').click()
          await edit.click()
          await page.keyboard.press('ControlOrMeta+a')
          await page.keyboard.insertText('[Sam: add the launch date here.]')
          await button('Save edit').click()
          await page.getByRole('alert').filter({ hasText: 'still has a placeholder' }).waitFor()
          assert({
            given: 'a saved reply with an unresolved note to the owner',
            should: 'explain the issue and keep editing available with sending disabled',
            actual: [await button('Review reply to Alex Chen').isDisabled(), await button('Edit').isEnabled()],
            expected: [true, true],
          })
          await button(first ? 'Previous reply' : 'Next reply').click()
          await button('Edit').click()
          await edit.click()
          await page.keyboard.press('ControlOrMeta+a')
          const manual = 'Can you send the two questions here first?'
          await page.keyboard.insertText(manual)
          await page.waitForFunction(
            (text) => Object.values(localStorage).some((value) => value.includes(text)),
            manual,
          )
          await button('Close reply').click()
          await reply.click()
          await edit.waitFor()
          assert({
            given: 'an edit interrupted by closing the dialog',
            should: 'keep the unsaved words for that request',
            actual: (await edit.innerText()).trim(),
            expected: manual,
          })
          await button('Save edit').click()
          await body.getByText(manual).waitFor()
          await button('Versions · 2').waitFor()
          await page.getByText('Why did you change how you asked for the questions?').waitFor()
          await button('Revise').click()
          await button('Shorter').click()
          const latest = page.getByRole('region', { name: 'Latest changes', exact: true })
          await latest.waitFor()
          await latest.getByRole('button', { name: 'Keep', exact: true }).click()
          await body.getByText(revised).waitFor()
          await button('Review reply to Jane Doe').click()
          await button('Reply in thread').waitFor()
          assert({
            given: 'a revised reply in send review',
            should: 'show the exact wording and wait for confirmation',
            actual: [(await page.locator('.sky-send-message').innerText()).trim(), f.sent.length],
            expected: [revised, 0],
          })
          // Inline Edit wording right inside SendReview refreshes the approval without leaving the modal.
          const polished = 'What are the two questions? Happy to answer here.'
          await button('Edit wording').click()
          await page.getByRole('textbox', { name: 'Edit message before sending', exact: true }).fill(polished)
          await button('Save & re-review').click()
          await page.getByText('Updated · Ready to send', { exact: true }).waitFor()
          await button('Reply in thread').click()
          await page.getByText('Replied to Jane Doe').waitFor()
          await button('Sky handled 0 of 2 today · 0%').click()
          await page.getByText('1 reviewed').waitFor()
          await button('All 2').click()
          await page.locator('.sky-response-event').filter({ hasText: 'Jane Doe' }).click()
          await page.locator('.sky-response-detail').getByText(polished).waitFor()
          await page.keyboard.press('Escape')
          await button('Manage delegation').click()
          await page.getByRole('switch', { name: 'Ask for missing details' }).check()
          await page.getByRole('switch', { name: 'Alex Chen' }).check()
          await button('Allow automatic replies').click()
          await page.locator('.sky-delegation').waitFor({ state: 'hidden' })
          await page.setViewportSize({ width: 390, height: 844 })
          await button('Reply to Alex Chen').scrollIntoViewIfNeeded()
          const preview = await page.locator('.sky-nr-row .sky-nr-copy').first().boundingBox()
          assert({
            given: 'a narrow phone screen',
            should: 'use the space beneath the controls for the preview',
            actual: preview!.width > 250,
            expected: true,
          })
          await button('Reply to Alex Chen').click()
          await page.getByRole('alert').filter({ hasText: 'still has a placeholder' }).waitFor()
          await button('Undo').click()
          await body.getByText(proposed).waitFor()
          assert({
            given: 'the same reply reopened on a phone',
            should: 'allow review again after restoring the complete version',
            actual: await button('Review reply to Alex Chen').isEnabled(),
            expected: true,
          })
          const fits = await page.locator('.sky-reply-main').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
          assert({
            given: 'a confirmed reply, opt-in and a second request at phone width',
            should: 'send once, save the chosen rule and fit the drawer without horizontal scrolling',
            actual: [f.sent, (await f.service.settings()).categories, fits, errors],
            expected: [[polished], ['clarify'], true, []],
          })
        },
      )
    } finally {
      await f.dispose()
    }
  },
)

test({ name: 'Open in Chat takes a Needs Response reply to a full conversation', timeout: 60000 }, async (t) => {
  const f = await replyFixture()
  const calls: string[] = []
  const first = 'Jane has not said what the questions are.'
  const follow = 'You could offer a call after reading them.'
  try {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n\n## Most Important\n\n- Review Atlas\n',
        file: 'time/' + dayFile(replyDay),
        tempPrefix: 'today-reply-chat-',
        day: true,
        now: new ZonedDateTime({ date: replyDay.ymd, time: '10:24', timezone: 'UTC' }),
        needsResponse: f.host,
        chat: (root) =>
          replyThreadTestHost(root, {
            invokeModel: async ({ messages, sink }) => {
              calls.push(JSON.stringify(messages))
              const text = calls.length === 1 ? first : follow
              sink.write(text)
              return { text, content: [], steps: [], responseMessages: [{ role: 'assistant', content: text }] }
            },
          }),
      },
      async ({ page, origin, errors }) => {
        await page.goto(origin + '/?view=record')
        const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
        const link = page.getByRole('link', { name: 'Open in Chat' })
        const body = page.locator('.sky-reply-frame .sky-writing-draft-body')
        const editor = page.locator('.sky-chat-column [role="textbox"]').first()
        const source = page.locator('.sky-chat-reply-source')
        await button('Reply to Jane Doe').click()
        await body.getByText(proposed).waitFor()
        await maybeScreenshot(page, 'open-in-chat.png')
        const href = await link.getAttribute('href')
        await link.click()
        await source.getByText('Sky’s Take').waitFor()
        await editor.waitFor()
        await maybeScreenshot(page, 'reply-in-chat.png')
        assert({
          given: 'Open in Chat in the reply header',
          should: 'leave the dialog and open a named, empty Chat with its source and no automatic turn',
          actual: [
            page.url() === origin + href,
            /^\/thread\/nr-[a-f0-9-]+$/.test(href!),
            await page.title(),
            await page.getByRole('dialog').count(),
            (await editor.innerText()).trim(),
            calls.length,
          ],
          expected: [true, true, 'sky:chat - Reply to Jane Doe', 0, '', 0],
        })
        await page.reload()
        await source.getByText('What Sky checked').click()
        await source.getByText(/does not include either question/).waitFor()
        await source.getByText(/Draft to Jane Doe/).click()
        await source.getByText(proposed).waitFor()
        const ask = async (words: string) => {
          await editor.click()
          await page.keyboard.insertText(words)
          await page.keyboard.press('Enter')
        }
        await ask('Why?')
        await page.getByText(first).first().waitFor()
        await button('Save & close').waitFor()
        await ask('What else could I offer?')
        await page.getByText(follow).first().waitFor()
        await maybeScreenshot(page, 'reply-conversation.png')
        assert({
          given: 'a direct load, a one-word question and a follow-up',
          should: 'ground normal Chat in the message, recommendation and exact draft while keeping the question clean',
          actual: [
            calls.length,
            [f.first.summary, proposed, 'does not include either question', 'Why?'].every((s) => calls[0]?.includes(s)),
            calls[1]?.includes(first),
            (await page.locator('.sky-bubble').first().innerText()).trim(),
            f.sent,
          ],
          expected: [2, true, true, 'Why?', []],
        })
        await button('‹ Reply').click()
        await body.getByText(proposed).waitFor()
        await page.goForward()
        await page.getByText(follow).first().waitFor()
        await page.goBack()
        await body.getByText(proposed).waitFor()
        assert({
          given: 'Chat’s back button and browser Forward and Back',
          should: 'return to the same unmodified draft and link to the live conversation',
          actual: [await page.title(), await link.getAttribute('href'), f.generated.length, f.sent, errors],
          expected: ['sky · Reply to Jane Doe · Gmail', href, 1, [], []],
        })
        await button('Close reply').click()
        await page.setViewportSize({ width: 390, height: 844 })
        await button('Reply to Alex Chen').click()
        await link.waitFor()
        await maybeScreenshot(page, 'phone-open-in-chat.png')
        await link.click()
        await source.getByText('Alex Chen', { exact: true }).waitFor()
        await maybeScreenshot(page, 'phone-reply-chat.png')
        assert({
          given: 'another request on a phone',
          should: 'open a fresh full page without the previous conversation or horizontal scrolling',
          actual: [
            page.url() !== origin + href,
            await page.getByRole('dialog').count(),
            await page.getByText(first).count(),
            await source.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
            errors,
          ],
          expected: [true, 0, 0, true, []],
        })
        await editor.click()
        await page.keyboard.insertText('Is there another option?')
        await button('‹ Reply').click()
        await button('Edit').click()
        const edit = page.getByRole('textbox', { name: 'Edit draft text' })
        await edit.click()
        await page.keyboard.press('ControlOrMeta+a')
        await page.keyboard.insertText('Could you share both questions?')
        await link.click()
        await source.getByText(/Draft to Alex Chen/).click()
        await source.getByText(proposed).waitFor()
        const savedQuestion = (await editor.innerText()).trim()
        await page.goBack()
        await edit.waitFor()
        assert({
          given: 'an unsent question and an unsaved reply edit on the phone',
          should: 'keep both in their own editors and send neither',
          actual: [savedQuestion, (await edit.innerText()).trim(), calls.length, f.sent, errors],
          expected: ['Is there another option?', 'Could you share both questions?', 2, [], []],
        })
      },
    )
  } finally {
    await f.dispose()
  }
})

test({ name: 'A dismissed reply stays visible after restart, filing and continuation', timeout: 60000 }, async (t) => {
  const f = await replyFixture()
  try {
    const { id, version } = f.first
    const { chatId } = await f.service.run(id, version, { action: 'compose' })
    const previous = createChatRoutes({ ...replyThreadTestHost(f.root), replySource: f.service.chatSource })
    const response = await previous.request('/' + chatId + '/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Why?', saves: true, profile: 'test-thread-model' }),
    })
    await response.text()
    await f.host.dismiss(id, version)

    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'chat-reply-recovery-',
        file: 'time/' + dayFile(REPLY_TEST_DAY),
        initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n',
        day: true,
        now: new ZonedDateTime({ date: REPLY_TEST_DAY.ymd, time: '10:30', timezone: 'UTC' }),
        chat: () => replyThreadTestHost(f.root),
      },
      async ({ page, origin, errors }) => {
        const source = page.locator('.sky-chat-reply-source')
        await page.goto(origin + '/thread/' + chatId + '?returnTo=%2F')
        await source.getByText(f.first.summary).waitFor()
        const liveTitle = await page.title()
        const [ended] = await Promise.all([
          page.waitForResponse((r) => r.url().endsWith('/' + chatId + '/end')),
          page.getByRole('button', { name: 'Save & close' }).click(),
        ])
        const { saved } = await ended.json()
        await page.waitForURL(origin + '/')
        await page.goto(origin + chatHref(path.relative(f.root, saved.path)))
        await source.getByText('Sky’s Take').waitFor()
        const savedTitle = await page.title()
        await page.goBack()
        await page.goForward()
        await source.getByText('Sky’s Take').waitFor()
        const forwardTitle = await page.title()
        await page.reload()
        await source.getByText(/Draft to Jane Doe/).click()
        await source.getByText(proposed).waitFor()
        const editor = page.getByRole('textbox', { name: 'Continue this chat…' })
        await editor.fill('What else?')
        await editor.press('Enter')
        await page.waitForURL('**/thread/**')
        await page.getByText('What else?', { exact: true }).last().waitFor()
        await source.getByText(f.first.summary).waitFor()
        await page.waitForFunction((title) => document.title === title, savedTitle)
        assert({
          given: 'a restored conversation saved and continued without the original Needs Response queue',
          should: 'keep its source and title through navigation without sending a reply',
          actual: [liveTitle, savedTitle, forwardTitle, await page.title(), await source.count(), f.sent, errors],
          expected: ['sky:chat - Reply to Jane Doe', 'sky:chat - Mock conversation', savedTitle, savedTitle, 1, [], []],
        })
      },
    )
  } finally {
    await f.dispose()
  }
})

test(
  {
    name: 'Today moves Needs Response items to To-dos or Reminders from the row and Reply dialog with Undo',
    timeout: 60000,
  },
  async (t) => {
    const f = await replyFixture()
    try {
      await runWysiwygE2e(
        t,
        {
          initialMarkdown:
            '---\nstarted: 08:00\ntz: UTC\n---\n\n## Most Important\n\n- Review Atlas\n\n## Professional Todos\n\n- Draft summary\n\n## Reminders\n\n- Stretch at lunch\n',
          file: 'time/' + dayFile(replyDay),
          tempPrefix: 'today-nr-move-',
          day: true,
          now: new ZonedDateTime({ date: replyDay.ymd, time: '10:24', timezone: 'UTC' }),
          needsResponse: f.host,
          categorizeItem: async (text) => (text.includes('Jane Doe') ? 'Personal' : 'Professional'),
        },
        async ({ page, origin, file, errors }) => {
          await page.goto(origin + '/?view=record')
          const card = page.locator('.sky-needs-response')
          await card.waitFor()
          const todosCard = page.locator('.sky-block', { has: page.locator('.sky-block-head', { hasText: 'To-dos' }) })
          const remindersCard = page.locator('.sky-block', {
            has: page.locator('.sky-block-head', { hasText: 'Reminders' }),
          })

          // 1. Move Jane Doe to To-dos from the row menu, then Undo.
          const janeRow = card.locator('.sky-nr-row', { hasText: 'Jane Doe' })
          await janeRow.hover()
          const moveButton = janeRow.getByRole('button', { name: 'Move Jane Doe', exact: true })
          const helpButton = janeRow.getByRole('button', { name: 'Get Sky’s help', exact: true })
          const [moveBox, helpBox] = await Promise.all([moveButton.boundingBox(), helpButton.boundingBox()])
          const alignedDesktop =
            moveBox !== null &&
            helpBox !== null &&
            Math.abs(moveBox.y + moveBox.height / 2 - (helpBox.y + helpBox.height / 2)) <= 1
          await moveButton.click()
          await page.getByRole('menuitem', { name: 'Move to To-dos', exact: true }).click()
          await page.getByText('Moved to Personal To-dos — Jane Doe').waitFor()
          await todosCard.getByText('Reply to Jane Doe', { exact: false }).waitFor()
          const chipAfterMove = await todosCard.locator('a.sky-item-link', { hasText: 'Gmail' }).count()
          const fileAfterTodoMove = await readFile(file, 'utf8')
          const janeStillWaiting = await card.locator('.sky-nr-sender', { hasText: 'Jane Doe' }).count()
          const scoreAfterMove = (await f.host.score()).today.points

          await page.getByRole('button', { name: 'Undo', exact: true }).click()
          await card.locator('.sky-nr-sender', { hasText: 'Jane Doe' }).waitFor()
          const fileAfterTodoUndo = await readFile(file, 'utf8')

          // 2. Move Jane Doe to To-dos from inside ReplyDialog.
          await page.getByRole('button', { name: 'Reply to Jane Doe', exact: true }).click()
          const dialog = page.getByRole('dialog')
          await dialog.getByRole('button', { name: 'Move to To-dos', exact: true }).click()
          await dialog.waitFor({ state: 'hidden' })
          await page.getByText('Moved to Personal To-dos — Jane Doe').waitFor()
          await todosCard.getByText('Reply to Jane Doe', { exact: false }).waitFor()

          // 3. On a phone viewport, move Alex Chen to Reminders from the row menu and verify reload persistence.
          await page.setViewportSize({ width: 390, height: 844 })
          const alexRow = card.locator('.sky-nr-row', { hasText: 'Alex Chen' })
          await alexRow.waitFor()
          const preview = await alexRow.locator('.sky-nr-copy').boundingBox()
          const [phoneMoveBox, phoneHelpBox] = await Promise.all([
            alexRow.getByRole('button', { name: 'Move Alex Chen', exact: true }).boundingBox(),
            alexRow.getByRole('button', { name: 'Get Sky’s help', exact: true }).boundingBox(),
          ])
          const alignedPhone =
            phoneMoveBox !== null &&
            phoneHelpBox !== null &&
            Math.abs(phoneMoveBox.y + phoneMoveBox.height / 2 - (phoneHelpBox.y + phoneHelpBox.height / 2)) <= 1
          const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
          await alexRow.getByRole('button', { name: 'Move Alex Chen', exact: true }).click()
          await page.getByRole('menuitem', { name: 'Move to Reminders', exact: true }).click()
          await page.getByText('Moved to Reminders — Alex Chen').waitFor()
          await remindersCard.getByText('Reply to Alex Chen', { exact: false }).waitFor()
          await page.reload()
          await todosCard.getByText('Reply to Jane Doe', { exact: false }).waitFor()
          await remindersCard.getByText('Reply to Alex Chen', { exact: false }).waitFor()
          const finalFile = await readFile(file, 'utf8')

          assert({
            given: 'moving Needs Response items from the row menu and Reply dialog across desktop and phone',
            should:
              'write To-dos with category + link chip, write Reminders, undo cleanly, earn zero response points, and fit phone width',
            actual: {
              alignedDesktop,
              alignedPhone,
              chipAfterMove,
              janeStillWaiting,
              scoreAfterMove,
              wrotePersonalTodo:
                fileAfterTodoMove.includes('## Personal Todos') && fileAfterTodoMove.includes('Reply to Jane Doe'),
              undidTodo: !fileAfterTodoUndo.includes('Reply to Jane Doe'),
              previewWide: (preview?.width ?? 0) > 250,
              noOverflow,
              persistedBoth: finalFile.includes('Reply to Jane Doe') && finalFile.includes('Reply to Alex Chen'),
              remainingWaiting: (await f.host.list()).items.length,
              errors,
            },
            expected: {
              alignedDesktop: true,
              alignedPhone: true,
              chipAfterMove: 1,
              janeStillWaiting: 0,
              scoreAfterMove: 0,
              wrotePersonalTodo: true,
              undidTodo: true,
              previewWide: true,
              noOverflow: true,
              persistedBoth: true,
              remainingWaiting: 0,
              errors: [],
            },
          })
        },
      )
    } finally {
      await f.dispose()
    }
  },
)
