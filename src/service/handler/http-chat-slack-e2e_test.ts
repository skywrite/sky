import { assert, test } from '#test'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import type { ToolOutputEvent } from './chat/mod.ts'
import { replyThreadTestHost } from './chat/replyThreadsTestHelpers.ts'
import { maybeScreenshot, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

test(
  { name: 'Chat names parallel Slack reads and their images while running and after reload', timeout: 45000 },
  async (t) => {
    const finishChannels = Promise.withResolvers<void>()
    const finishImage = Promise.withResolvers<void>()
    const workspace = 'https://atlas.slack.com'
    const channels = [
      { id: 'C0ATLAS0001', name: 'atlas', summary: 'The design is ready for review.' },
      { id: 'C0ATLAS0002', name: 'release-planning', summary: 'The team shared a launch chart.' },
    ]
    const image = { slackFile: 'F0ATLAS0001', workspace }
    const file = 'Launch Timeline.png'
    const prompt = 'Check the latest launch updates'
    let report: (event: ToolOutputEvent) => void
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Atlas\n',
        tempPrefix: 'sky-chat-slack-',
        chat: (base) =>
          replyThreadTestHost(base, {
            tools: async (_, thread) => {
              report = thread.onEvent
              return { tools: {}, toolApproval: {} }
            },
            invokeModel: async ({ sink }, emit) => {
              const start = (toolName: string, toolCallId: string, input: unknown) =>
                emit({
                  type: 'tool-execution-start',
                  toolName,
                  toolCallId,
                  input,
                  phase: 'running',
                  started: epochMillisecondsNow(),
                })
              const end = (toolName: string, toolCallId: string, output: unknown) =>
                emit({ type: 'tool-execution-end', toolName, toolCallId, output, finished: epochMillisecondsNow() })
              start('slack_read_dm', 'dm', { dm: 'D0JANE0001' })
              end('slack_read_dm', 'dm', { conversationType: 'dm', channelName: 'DM with Jane Doe' })
              const tool = 'slack_read_channel'
              for (const { id, name } of channels) start(tool, name, { workspace, channel: id })
              for (const { name } of channels) report({ type: 'tool-subject', tool, callId: name, text: `#${name}` })
              await finishChannels.promise
              for (const { id, name } of channels.toReversed()) {
                const attachments = name === 'atlas' ? [] : [{ name: file, read_image: image }]
                report({ type: 'tool-line', tool, callId: name, text: `Activity in #${name}`, level: 'log' })
                end(tool, name, {
                  channelId: id,
                  channelName: name,
                  conversationType: 'channel',
                  workspace,
                  messages: [{ attachments }],
                })
              }
              for (const { name, summary } of channels)
                report({ type: 'tool-summary', tool, callId: name, text: summary })
              start('read_image', 'image', { images: [image] })
              await finishImage.promise
              end('read_image', 'image', { images: [{ slack: { name: file } }] })
              const text = 'The launch is on track.'
              sink.write(text)
              return { text, content: [], steps: [], responseMessages: [{ role: 'assistant', content: text }] }
            },
          }),
      },
      async ({ page, origin, errors }) => {
        try {
          await page.setViewportSize({ width: 1440, height: 960 })
          await page.goto(`${origin}/thread/atlas-slack`)
          await page.getByRole('textbox', { name: 'Message sky…', exact: true }).fill(prompt)
          await page.getByRole('button', { name: 'Send', exact: true }).click()
          const rows = page.locator('.sky-tool-runs')
          const labels = () => rows.locator('.sky-tool-subject').allTextContents()
          const expected = ['Jane Doe', '#atlas', '#release-planning']
          await rows
            .getByRole('button', { name: 'Slack Read Channel details · #release-planning' })
            .waitFor({ timeout: 6000 })
          assert({
            given: 'two in-flight reads of the same tool',
            should: 'show each destination',
            actual: await labels(),
            expected,
          })
          finishChannels.resolve()
          await rows.getByRole('button', { name: `Read Image details · ${file}` }).waitFor({ timeout: 6000 })
          assert({
            given: 'two folded reads and an image waiting on transcription',
            should: 'pair each summary with its channel and name the image before it finishes',
            actual: [await labels(), await rows.locator('.sky-tool-fold-summary').allTextContents()],
            expected: [[...expected, file], channels.map(({ summary }) => summary)],
          })
          await maybeScreenshot(page, 'chat-slack-running.png')
          await page.setViewportSize({ width: 390, height: 844 })
          await maybeScreenshot(page, 'chat-slack-phone.png')
          await rows.getByRole('button', { name: 'Slack Read Channel details · #atlas', exact: true }).click()
          const details = rows.locator('.sky-tool-details')
          await details.getByText('Activity in #atlas', { exact: true }).waitFor({ timeout: 4000 })
          assert({
            given: 'a channel inspected on a phone',
            should: 'retain the raw ID inside the details and fit the page',
            actual: [
              (await details.innerText()).includes(channels[0]!.id),
              await rows.evaluate((el) => el.scrollWidth <= el.clientWidth),
            ],
            expected: [true, true],
          })
          finishImage.resolve()
          await page.getByText('The launch is on track.', { exact: true }).waitFor()
          await page.reload()
          await page.getByRole('button', { name: 'Tools · 4' }).click()
          await page.waitForFunction((title) => document.title === `sky:chat - ${title}`, prompt)
          assert({
            given: 'the completed chat after a reload',
            should: 'keep the names and title',
            actual: [await labels(), errors],
            expected: [[...expected, file], []],
          })
          await page.goto(`${origin}/thread/atlas-new`)
          await page.waitForFunction(() => document.title === 'sky:chat - New chat')
          await page.goBack()
          await page.waitForFunction((title) => document.title === `sky:chat - ${title}`, prompt)
          await page.goForward()
          await page.waitForFunction(() => document.title === 'sky:chat - New chat')
        } finally {
          finishChannels.resolve()
          finishImage.resolve()
        }
      },
    )
  },
)
