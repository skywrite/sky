import { TestSecretsProvider } from '#lib/secrets/TestSecretsProvider.ts'
import { MISSING_OPENAI_KEY } from '#shared/ai/llm/openaiProvider.ts'
import { assert, test } from '#test'
import { replyThreadTestHost } from './chat/replyThreadsTestHelpers.ts'
import { maybeScreenshot, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'
import { createProviderKeyRoutes, createProviderKeysHost } from './settings/providerKeys.ts'

test({ name: 'reply errors guide setup and retry and keep partial text above the card', timeout: 60000 }, async (t) => {
  const key = 'sk-atlas-sample-openai-key'
  const secrets = new TestSecretsProvider()
  const keys = createProviderKeysHost(secrets, {
    lookup: () => undefined,
    check: async () => ({ ok: true }),
  })
  const keyRoutes = createProviderKeyRoutes(keys)
  const prompt = 'Help me draft an Atlas project update.'
  const answer = 'Use three sections for progress, blockers, and next steps.'
  const partial = 'Start with **progress** on the Atlas plan.'
  const dropped = 'AI stream went silent for 60s mid-response — connection aborted'
  const overflow = 'OpenAI API error (400): Your input exceeds the context window of this model.'
  let replies = 0

  await runWysiwygE2e(
    t,
    {
      initialMarkdown: '# Synthetic reply recovery notebook\n',
      tempPrefix: 'sky-chat-errors-',
      chat: (base) =>
        replyThreadTestHost(base, {
          invokeModel: async ({ sink }) => {
            if (!(await keys.configured('openai'))) throw new Error(MISSING_OPENAI_KEY)
            if (++replies === 2) throw new Error('The operation timed out.')
            if (replies === 3) {
              sink.write(partial)
              throw new Error(dropped)
            }
            if (replies === 4) throw new Error(overflow)
            return { text: answer, content: [], steps: [], responseMessages: [{ role: 'assistant', content: answer }] }
          },
        }),
    },
    async ({ page, origin, errors }) => {
      await page.context().route('**/settings/_api/connections/keys/**', async (route) => {
        const request = route.request()
        const path = new URL(request.url()).pathname.replace('/settings/_api/connections/keys', '')
        const response = await keyRoutes.request(path, {
          method: request.method(),
          headers: request.headers(),
          body: request.postData(),
        })
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: await response.text(),
        })
      })

      await page.goto(`${origin}/thread/atlas-update`)
      const input = page.getByRole('textbox', { name: 'Message sky…', exact: true })
      const retry = page.getByRole('button', { name: 'Retry reply', exact: true })
      const send = async (message: string) => {
        await input.fill(message)
        await page.getByRole('button', { name: 'Send', exact: true }).click()
      }
      await send(prompt)

      const card = page.locator('.sky-reply-error').first()
      await card.getByRole('heading', { name: 'OpenAI API key needed' }).waitFor()
      await maybeScreenshot(card, 'sky-chat-reply-error.png')
      await page.waitForFunction((title) => document.title === title, `sky:chat - ${prompt}`)
      const chatTitle = await page.title()
      const details = card.getByText('Reply details', { exact: true })
      const raw = card.getByText(MISSING_OPENAI_KEY, { exact: true })
      assert({
        given: 'a reply blocked by a missing OpenAI key',
        should: 'lead with setup beside the message and fold the provider error',
        actual: [
          await card.getByRole('link', { name: 'Set up OpenAI' }).getAttribute('href'),
          await retry.count(),
          await raw.isVisible(),
        ],
        expected: ['/settings/connections/openai', 0, false],
      })
      await details.click()
      await raw.waitFor()
      await details.click()

      const opened = page.waitForEvent('popup')
      await card.getByRole('link', { name: 'Set up OpenAI' }).click()
      const settings = await opened
      await settings.getByRole('heading', { name: 'OpenAI', exact: true }).waitFor()
      await settings.waitForFunction(() => document.title === 'sky · OpenAI')
      await settings.getByRole('button', { name: 'Add', exact: true }).click()
      await settings.getByLabel('API key', { exact: true }).fill(key)
      await settings.getByRole('button', { name: 'Save to keychain' }).click()
      await settings.getByText('Connected', { exact: true }).waitFor()
      await settings.close()
      await page.bringToFront()
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await card.getByRole('heading', { name: 'Ready to retry' }).waitFor()
      await retry.click()
      await page.getByText(answer, { exact: true }).waitFor()

      await send('Expand the Atlas progress section.')
      await page.getByRole('heading', { name: 'The reply timed out' }).waitFor()
      await retry.click()
      const failed = page
        .locator('.sky-turn')
        .filter({ has: page.getByRole('heading', { name: 'The reply was interrupted' }) })
      await failed.locator('.sky-body strong').getByText('progress').waitFor()

      await page.setViewportSize({ width: 390, height: 844 })
      await page.reload()
      await failed.getByRole('heading', { name: 'The reply was interrupted' }).waitFor()
      await failed.locator('.sky-body strong').getByText('progress').waitFor()
      await failed.getByText('Reply details', { exact: true }).click()
      await failed.getByText(dropped, { exact: true }).waitFor()
      assert({
        given: 'a timeout followed by a partial reply, reloaded at phone width',
        should: 'keep the partial reply and conversation title and offer retry only on the latest failure',
        actual: [
          await retry.count(),
          await page.title(),
          await failed.evaluate((turn) => turn.scrollWidth <= turn.clientWidth),
          errors,
        ],
        expected: [1, chatTitle, true, []],
      })

      await page.goto(`${origin}/thread/atlas-draft`)
      await page.waitForFunction(() => document.title === 'sky:chat - New chat')
      await page.goBack()
      await failed.getByRole('heading', { name: 'The reply was interrupted' }).waitFor()
      await page.waitForFunction((title) => document.title === title, chatTitle)
      await retry.click()
      const tooLarge = page.locator('.sky-reply-error').filter({ hasText: 'This request was too large' })
      await tooLarge.waitFor()
      await page.reload()
      await tooLarge.getByRole('button', { name: 'Retry reply' }).waitFor()
      assert({
        given: 'a restored overflow from a provider that omitted token counts',
        should: 'explain the limit and recovery in the card, keep diagnostics folded and preserve the chat title',
        actual: [
          await tooLarge.getByText(/start a new chat with just the relevant text or pages/).isVisible(),
          await tooLarge.getByText(overflow, { exact: true }).isVisible(),
          await page.title(),
          errors,
        ],
        expected: [true, false, chatTitle, []],
      })
      await retry.click()
      await page.getByText(answer, { exact: true }).nth(1).waitFor()
      await page.goForward()
      await page.waitForFunction(() => document.title === 'sky:chat - New chat')
    },
  )
})

test({ name: 'a reply that breaks off says so, starts over and ends whole', timeout: 60000 }, async (t) => {
  const partial = 'Start with **progress** on the Atlas plan.'
  const answer = 'Use three sections for progress, blockers, and next steps.'
  let replies = 0
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await runWysiwygE2e(
    t,
    {
      initialMarkdown: '# Synthetic reply recovery notebook\n',
      tempPrefix: 'sky-chat-reconnect-',
      chat: (base) =>
        replyThreadTestHost(base, {
          invokeModel: async ({ sink }) => {
            if (++replies === 1) {
              sink.write(partial)
              throw Object.assign(new Error('The socket connection was closed unexpectedly.'), { isRetryable: true })
            }
            await held
            sink.write(answer)
            return { text: answer, content: [], steps: [], responseMessages: [{ role: 'assistant', content: answer }] }
          },
        }),
    },
    async ({ page, origin, errors }) => {
      await page.goto(`${origin}/thread/atlas-update`)
      await page.getByRole('textbox', { name: 'Message sky…', exact: true }).fill('Help me draft an Atlas update.')
      await page.getByRole('button', { name: 'Send', exact: true }).click()

      const reply = page.locator('.sky-chat-transcript')
      await page.getByText('the model isn’t answering · trying again').waitFor()
      await reply.locator('strong').getByText('progress').waitFor()
      await maybeScreenshot(page.locator('body'), 'sky-chat-reconnect.png')
      const failed = page.getByRole('button', { name: 'Retry reply', exact: true })
      const waiting = await failed.count()
      release()
      await page.getByText(answer, { exact: true }).waitFor()
      assert({
        given: 'a reply whose connection drops halfway and then comes back',
        should: 'keep the text while it waits, replace it with the whole reply and never ask for a retry',
        actual: [waiting, replies, await reply.getByText('progress on the Atlas plan').count(), errors],
        expected: [0, 2, 0, []],
      })
      await page.getByRole('button', { name: 'Send', exact: true }).waitFor()
      await page.reload()
      await page.getByText(answer, { exact: true }).waitFor()
      assert({
        given: 'the finished reply after a reload',
        should: 'be the whole reply alone, without an error card',
        actual: [
          await reply.getByText('progress on the Atlas plan').count(),
          await page.locator('.sky-reply-error').count(),
        ],
        expected: [0, 0],
      })
    },
  )
})
