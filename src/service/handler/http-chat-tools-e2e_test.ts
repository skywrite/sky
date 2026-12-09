import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { chromium } from 'playwright'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { ToolRun } from './chat/mod.ts'
import { toolFilePath } from './chat/toolFilePath.ts'
import { recordToolExecution } from './chat/toolRuns.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'

test(
  {
    name: 'Tool details stay inspectable through progress, completion, reload, and a second failed call',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-tool-inspector-'))
    const runs: ToolRun[] = []
    const stamp = new ZonedDateTime().epochMilliseconds
    let busy = true
    const input = {
      action: 'draft',
      meaning: 'Ask for the revised draft.',
      medium: 'Email',
      recipient: 'Jane Doe',
      context: 'A familiar colleague. Keep <script> as plain text.',
      instruction: 'Keep it brief.',
    }
    recordToolExecution(runs, 1, {
      type: 'tool-execution-start',
      phase: 'preparing',
      toolName: 'me_voice',
      toolCallId: 'first',
      started: stamp,
    })
    const app = new Hono()
    app.get('/settings/_api/settings', (c) => c.json({ theme: 'light', textSize: 'default' }))
    app.get('/settings/_api/writing-voice/edits', (c) => c.json({ edits: [] }))
    app.get('/chat/tool-inspector', (c) =>
      c.json({
        turns: [
          { role: 'user', content: 'Draft an update.' },
          { role: 'assistant', content: busy ? 'I will draft it.' : 'Here is the draft.' },
        ],
        documents: 0,
        kept: 0,
        busy,
        runs,
      }),
    )
    const notebook = path.join(root, 'notebook')
    const datedFile = path.join(notebook, 'time/2025/W11/03-15/notes/Atlas draft.md')
    const projectDir = path.join(notebook, 'projects/Atlas')
    const attachmentsRoot = path.join(root, 'media/attachments')
    const threadFiles = path.join(attachmentsRoot, '2025/03/15/2025-03-10_Atlas')
    app.get('/chat/tool-inspector-other', (c) =>
      c.json({
        turns: [
          { role: 'user', content: 'Discuss Atlas follow-up.' },
          { role: 'assistant', content: 'I found the draft.' },
        ],
        documents: 0,
        kept: 0,
        busy: false,
        runs: [
          ['read_file', datedFile],
          ['list_directory', projectDir],
          ['list_directory', threadFiles],
        ].map(([tool, location]) => ({
          tool,
          input: { path: location },
          at: 1,
          started: stamp,
          finished: stamp,
          status: 'success',
          lines: [],
          filePath: toolFilePath(tool!, { path: location }, undefined, notebook, attachmentsRoot),
        })),
      }),
    )
    app.route('/', createTestHttpApp([root]))
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server address')
    let browser
    try {
      browser = await chromium.launch({
        headless: true,
        executablePath: env.get('SKY_BROWSER_EXECUTABLE') || undefined,
      })
      const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.goto(`http://127.0.0.1:${address.port}/thread/tool-inspector`)
      const details = page.getByRole('button', { name: 'Ghostwriter details', exact: true }).first()
      await details.click()
      await page.getByText('The model is preparing the tool inputs.', { exact: true }).waitFor()
      assert({
        given: 'a preparing call with the internal me_voice ID',
        should: 'show Ghostwriter in the visible label',
        actual: (await details.textContent())?.includes('Ghostwriter'),
        expected: true,
      })
      recordToolExecution(runs, 1, {
        type: 'tool-execution-start',
        phase: 'running',
        toolName: 'me_voice',
        toolCallId: 'first',
        started: stamp + 1000,
        input,
      })
      await page.getByText('A familiar colleague. Keep <script> as plain text.', { exact: false }).waitFor()
      const shown = await page
        .locator('.sky-tool-details .sky-tool-fields')
        .first()
        .evaluate((fields) =>
          Object.fromEntries(
            [...fields.querySelectorAll('dt')].map((field) => [
              field.textContent,
              field.nextElementSibling?.textContent,
            ]),
          ),
        )
      const selected = await page.evaluate(() => {
        const fields = document.querySelector('.sky-tool-details .sky-tool-fields')!
        const range = document.createRange()
        range.selectNodeContents(fields)
        const selection = window.getSelection()!
        selection.removeAllRanges()
        selection.addRange(range)
        return selection.toString()
      })
      await page.waitForResponse((response) => response.url().endsWith('/chat/tool-inspector'))
      assert({
        given: 'an expanded input while the tool and page keep updating',
        should: 'show every parameter as plain text and preserve selection through polling',
        actual: [shown, await page.evaluate(() => window.getSelection()?.toString())],
        expected: [input, selected],
      })
      recordToolExecution(runs, 1, {
        type: 'tool-execution-end',
        toolName: 'me_voice',
        toolCallId: 'first',
        output: { success: true, draft: 'Hey, can you send the revised draft? Thanks.' },
        finished: stamp + 9000,
      })
      busy = false
      await page.getByText('Result', { exact: true }).waitFor()
      assert({
        given: 'completion while the input inspector is open',
        should: 'keep it open with the result and the existing text selection',
        actual: [
          await details.getAttribute('aria-expanded'),
          await page.evaluate(() => window.getSelection()?.toString()),
        ],
        expected: ['true', selected],
      })
      await page.reload()
      await details.click()
      await page.getByText('Result', { exact: true }).waitFor()
      recordToolExecution(runs, 1, {
        type: 'tool-execution-start',
        phase: 'running',
        toolName: 'me_voice',
        toolCallId: 'second',
        input: { meaning: 'Another draft.' },
        started: stamp + 10000,
      })
      recordToolExecution(runs, 1, {
        type: 'tool-execution-end',
        toolName: 'me_voice',
        toolCallId: 'second',
        error: 'The test model timed out.',
        finished: stamp + 12000,
      })
      await page.reload()
      const second = page.getByRole('button', { name: 'Ghostwriter details', exact: true }).nth(1)
      await second.click()
      await page.getByRole('alert').filter({ hasText: 'The test model timed out.' }).waitFor()
      await details.click()
      const screenshot = env.get('SKY_BROWSER_SCREENSHOT')
      if (screenshot) await page.screenshot({ path: screenshot, fullPage: true })
      await page.setViewportSize({ width: 390, height: 844 })
      assert({
        given: 'two calls of the same tool on a phone-sized screen',
        should: 'keep separate results and fit the screen without browser errors',
        actual: [
          await page.getByRole('button', { name: 'Ghostwriter details', exact: true }).count(),
          await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
          errors,
        ],
        expected: [2, false, []],
      })
      recordToolExecution(runs, 1, {
        type: 'tool-execution-start',
        phase: 'running',
        toolName: 'google_agent',
        toolCallId: 'google-current',
        started: stamp + 16000,
        input: { mission: 'Create an Atlas overview.' },
      })
      recordToolExecution(runs, 1, {
        type: 'tool-execution-end',
        toolName: 'google_agent',
        toolCallId: 'google-current',
        finished: stamp + 20000,
        output: {
          success: true,
          report: 'Created the Atlas overview.',
          agentModel: {
            provider: 'openai',
            model: 'gpt-6.1-sol',
            profile: 'default-gpt-6.1-sol-ultrafast',
            effort: 'medium',
            serviceTier: 'ultrafast',
          },
        },
      })
      recordToolExecution(runs, 1, {
        type: 'tool-execution-start',
        phase: 'running',
        toolName: 'google_agent',
        toolCallId: 'google-legacy',
        started: stamp + 21000,
        input: { mission: 'Create an Atlas summary.', effort: 'high' },
      })
      recordToolExecution(runs, 1, {
        type: 'tool-execution-end',
        toolName: 'google_agent',
        toolCallId: 'google-legacy',
        finished: stamp + 25000,
        output: {
          success: true,
          report: 'Created the Atlas summary.',
          timing: {
            profile: 'default-gpt-6.1-sol-ultrafast',
            models: {
              'openai.responses/gpt-6.1-sol': { count: 2 },
              'anthropic.messages/claude-sonnet-5-5': { count: 5 },
            },
          },
        },
      })
      busy = true
      await page.reload()
      const googleDetails = page.getByRole('button', { name: 'Google Agent details', exact: true })
      await googleDetails.nth(0).click()
      await googleDetails.nth(1).click()
      const models = page.getByRole('region', { name: 'Agent model', exact: true })
      await models.nth(1).waitFor()
      const readModels = () =>
        models.evaluateAll((sections) =>
          sections.map((section) =>
            Object.fromEntries(
              [...section.querySelectorAll('dt')].map((field) => [
                field.textContent,
                field.nextElementSibling?.textContent,
              ]),
            ),
          ),
        )
      const expectedModels = [
        {
          model: 'gpt-6.1-sol',
          profile: 'default-gpt-6.1-sol-ultrafast',
          effort: 'Medium',
          'service tier': 'ultrafast',
        },
        { model: 'gpt-6.1-sol', profile: 'default-gpt-6.1-sol-ultrafast', effort: 'High' },
      ]
      const selectedModel = await models.first().evaluate((section) => {
        const range = document.createRange()
        range.selectNodeContents(section.querySelector('dl')!)
        const selection = window.getSelection()!
        selection.removeAllRanges()
        selection.addRange(range)
        return selection.toString()
      })
      await page.waitForResponse((response) => response.url().endsWith('/chat/tool-inspector'))
      assert({
        given: 'a resolved medium-effort mission and an older high-effort mission with nested critique calls',
        should: 'show their actual model, profile, and effort while preserving selection and the chat title',
        actual: [
          await readModels(),
          await page.evaluate(() => window.getSelection()?.toString()),
          await page.title(),
          await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
        ],
        expected: [expectedModels, selectedModel, 'sky:chat - Draft an update.', false],
      })
      busy = false
      await page.reload()
      await page.getByRole('button', { name: /Tools · 4/ }).click()
      await googleDetails.nth(0).click()
      await googleDetails.nth(1).click()
      assert({
        given: 'the same missions read back after reload',
        should: 'preserve the recorded settings without browser errors',
        actual: [await readModels(), errors],
        expected: [expectedModels, []],
      })
      await page.goto(`http://127.0.0.1:${address.port}/thread/tool-inspector-other`)
      await page.waitForFunction(() => document.title === 'sky:chat - Discuss Atlas follow-up.')
      await page.getByRole('button', { name: /Tools · 3/ }).click()
      const read = page.getByRole('button', { name: /Read File details/ })
      const dirs = page.getByRole('button', { name: /List Directory details/ })
      const dir = dirs.first()
      await read.hover()
      await page.getByRole('tooltip', { name: datedFile }).waitFor()
      await page.mouse.move(0, 0)
      await read.focus()
      await page.keyboard.press('Tab')
      await page.getByRole('tooltip', { name: projectDir }).waitFor()
      assert({
        given: 'a dated file read and a project directory listing on a narrow screen',
        should: 'show compact labels and reveal the absolute paths on hover and keyboard focus',
        actual: [
          await read.locator('.sky-tool-subject').innerText(),
          await dir.locator('.sky-tool-subject').innerText(),
          await dir.evaluate((button) => button === document.activeElement),
          await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
        ],
        expected: ['Atlas draft.md (2025-03-15)', 'projects/Atlas', true, false],
      })
      await page.keyboard.press('Tab')
      await page.getByRole('tooltip', { name: threadFiles }).waitFor()
      assert({
        given: 'a media folder named for an earlier thread, listed from a later capture day',
        should: 'display the folder and capture date with its exact path on focus',
        actual: await dirs.nth(1).locator('.sky-tool-subject').innerText(),
        expected: '2025-03-10_Atlas (2025-03-15)',
      })
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky:chat - Draft an update.')
      await page.goForward()
      await page.waitForFunction(() => document.title === 'sky:chat - Discuss Atlas follow-up.')
      await page.goBack()
      await page.waitForFunction(() => document.title === 'sky:chat - Draft an update.')
    } finally {
      await browser?.close()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await rm(root, { recursive: true, force: true })
    }
  },
)
