import { spyOn } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'
import * as manifest from '#commands/all/cli/_commandsManifest.ts'
import * as config from '#config'
import { agentHeartbeatSetup, readHeartbeat } from '#lib/agents/heartbeat.ts'
import * as ai from '#lib/agents/work/ai.ts'
import { runAutomationAiTask } from '#lib/automations/aiTask.ts'
import { createAutomationDeliveryLedger } from '#lib/automations/deliveryLedger.ts'
import { executeAutomationCommands } from '#lib/automations/execute.ts'
import { AI_TASK_COMMAND, createNotebookSourceReader } from '#lib/automations/sources.ts'
import { runAutomationTrial } from '#lib/automations/trial.ts'
import type { ResolvedModel } from '#shared/ai/models.ts'
import Automation from '#shared/models/Automation/mod.ts'
import { setAutomationStatus } from '#shared/models/Automation/setStatus.ts'
import { describeTrigger, frameOf } from '#shared/models/Automation/trigger.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { PlainDate, PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import {
  configureAutomation,
  proposalFromDraft,
  setupFromCharter,
  type AutomationCommand,
} from './automations/configure.ts'
import { createAutomationsHost } from './automations/createAutomationsHost.ts'
import { createAutomationDraftStore } from './automations/drafts.ts'
import type { AutomationsRoutesOptions } from './automations/mod.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser } from './httpWysiwygE2eTestHelpers.ts'

test(
  {
    name: 'five commands create through a wizard and run as one automation, with customization and editing',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-automations-e2e-'))
    const dir = path.join(root, 'automations')
    await mkdir(dir)
    const dayRecaps: AutomationCommand[] = ['journal', 'notes', 'tasks', 'meetings', 'activity'].map((name) => ({
      name: `recap:${name}`,
      description: `Recap saved ${name} activity.`,
      source: 'local',
      flags: [
        { name: 'day', kind: 'arg', type: 'plainDate', description: 'Day to recap' },
        { name: 'no-editor', kind: 'flag', type: 'bool', description: 'Keep the editor closed' },
      ],
    }))
    const catalog: AutomationCommand[] = [
      ...dayRecaps,
      {
        name: 'recap:backfill',
        description: 'Backfill missing day recaps across installed recap commands.',
        source: 'core',
        flags: [{ name: 'days', kind: 'flag', type: 'number', description: 'Past days to check' }],
      },
    ]
    const files = new Map<string, string>()
    const creates: string[] = []
    const requests: [string, string | undefined][] = []
    const invoked: string[] = []
    let failOnce = true
    const save = async (name: string, contents: string) => {
      Automation.fromMarkdown(contents, name)
      await writeFile(path.join(dir, `${name}.md`), contents)
      files.set(name, contents)
    }
    await save(
      'legacy-recap',
      `---
# Keep the original note
run: recap:journal
args:
  day: yesterday
  noEditor: true
at: 07:00
status: paused
created: 2025-01-01
---

Keep the journal recap current.
`,
    )
    const host: AutomationsRoutesOptions = {
      commands: async () => catalog,
      configuration: async (name) => (files.has(name) ? setupFromCharter(name, files.get(name)!) : null),
      preview: async (setup) =>
        configureAutomation(setup, {
          commands: catalog,
          existingNames: new Set(files.keys()),
          today: new PlainDate('2025-03-15'),
          current:
            setup.revise && files.has(setup.revise)
              ? { name: setup.revise, contents: files.get(setup.revise)! }
              : undefined,
        }),
      status: async () => ({
        dir,
        charterErrors: [],
        rows: [...files].map(([name, contents]) => {
          const automation = Automation.fromMarkdown(contents, name)
          return {
            name,
            kind: automation.kind,
            run: automation.run,
            commands: automation.commands,
            trigger: describeTrigger(automation.trigger),
            frame: frameOf(automation.trigger),
            state: automation.status,
            due: false,
            brief: automation.brief,
            unknownKeys: [],
            file: `${name}.md`,
            runs: [],
          }
        }),
      }),
      setStatus: async (name, status) => {
        if (!files.has(name)) return false
        await save(name, setAutomationStatus(files.get(name)!, status))
        return true
      },
      create: async (name, contents) => {
        creates.push(name)
        if (failOnce) {
          failOnce = false
          throw new Error('Mock write failed; retry this automation.')
        }
        if (files.has(name)) return { kind: 'exists' }
        await save(name, contents)
        return { kind: 'created' }
      },
      save: async (name, contents) => {
        if (!files.has(name)) return { kind: 'missing' }
        await save(name, contents)
        return { kind: 'saved' }
      },
      runNow: async (name) => {
        if (!files.has(name)) return null
        return executeAutomationCommands(Automation.fromMarkdown(files.get(name)!, name).commands, async ({ run }) => {
          invoked.push(run)
          return { outcome: 'acted', message: 'Mock recap saved' }
        })
      },
      draft: async (request, revise) => {
        requests.push([request, revise])
        const name = revise ?? 'morning-recaps'
        const selected = revise ? dayRecaps.slice(0, 2) : dayRecaps
        const contents = `---
# Keep the drafted context
commands:
${selected.map(({ name }) => `  - run: ${name}\n    args:\n      day: ${revise ? 'today' : 'yesterday'}\n      noEditor: true`).join('\n')}
at: ${revise ? 'EVERY-DAY 10:20' : 'EVERY-DAY 06:30'}
tz: Europe/Paris
until: 2025-11-30
status: active
created: 2025-01-01
tags: [mock]
---

${revise ? 'The revised recap instructions.' : 'Prepare the previous day’s recaps for the morning.'}
`
        const automation = Automation.fromMarkdown(contents, name)
        return {
          name,
          contents,
          run: automation.run,
          commands: automation.commands,
          trigger: describeTrigger(automation.trigger),
          frame: frameOf(automation.trigger),
          brief: automation.brief,
          revised: !!revise,
        }
      },
    }
    const app = createTestHttpApp([dir], {
      automations: host,
      chat: {
        createSession: async () => {
          throw new Error('No chat fixture')
        },
        timeDir: path.join(root, 'time'),
      },
    })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test address')
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } })
      page.setDefaultTimeout(10000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const base = `http://127.0.0.1:${address.port}`
      await page.goto(`${base}/automations/new`)
      const describe = page.getByRole('textbox', { name: 'Describe your automation', exact: true })
      const review = page.getByRole('button', { name: 'Review automation', exact: true })
      const back = page.getByRole('button', { name: 'Back', exact: true })
      const screenshots = env.get('SKY_AUTOMATIONS_SCREENSHOTS')
      if (screenshots) {
        await mkdir(screenshots, { recursive: true })
        await page.screenshot({ path: path.join(screenshots, 'describe-desktop.png'), fullPage: true })
      }
      assert({
        given: 'a new automation',
        should: 'start with the focused prompt, speech dictation mic, and keep the command form out of the way',
        actual: [
          await describe.isVisible(),
          await page.getByRole('button', { name: 'Dictate description', exact: true }).isVisible(),
          await page.locator('.sky-auto-builder').count(),
          await page.getByRole('button', { name: 'Continue', exact: true }).isDisabled(),
        ],
        expected: [true, true, 0, true],
      })
      await page.getByRole('button', { name: 'Configure manually', exact: true }).click()
      const picker = page.getByRole('combobox', { name: 'Commands', exact: true })
      await picker.fill('saved notes')
      await page.getByRole('option', { name: /recap:notes/ }).waitFor()
      await picker.press('ArrowDown')
      await picker.press('Enter')
      await picker.press('Escape')
      assert({
        given: 'a description typed into command completion',
        should: 'select the installed command with the keyboard',
        actual: await page.locator('.mantine-MultiSelect-pill').allTextContents(),
        expected: ['recap:notes'],
      })
      await page.getByRole('combobox', { name: 'Repeat', exact: true }).click()
      await page.getByRole('option', { name: 'At an interval', exact: true }).click()
      await page.getByRole('button', { name: 'Morning recaps', exact: true }).click()
      await review.click()
      await page.getByRole('button', { name: 'Turn it on', exact: true }).waitFor()
      assert({
        given: 'the morning preset after an interval schedule',
        should: 'preview one daily automation containing all five commands, without a model call or file write',
        actual: [
          await page.locator('.sky-auto-command-list').count(),
          await page.locator('.sky-auto-command-list li').count(),
          await page.locator('.sky-auto-spec').first().textContent(),
          await page.locator('.sky-auto-builder').isVisible(),
          await describe.isVisible(),
          await readdir(dir),
          requests.length,
        ],
        expected: [1, 5, 'WhenEvery day at 7:00', false, false, ['legacy-recap.md'], 0],
      })
      assert({
        given: 'continuing from the bottom of a long configuration form',
        should: 'open the review at the top and move keyboard focus to its heading',
        actual: await page.evaluate(() => [
          document.querySelector('.sky-main > .sky-scroll')!.scrollTop,
          document.activeElement?.textContent,
        ]),
        expected: [0, 'Ready to turn it on?'],
      })
      await back.click()
      await page.getByLabel('Time', { exact: true }).fill('08:15')
      await page.getByLabel('What this is for', { exact: true }).fill('Prepare the mock activity summary.')
      await back.click()
      await page.getByRole('button', { name: 'Configure manually', exact: true }).click()
      assert({
        given: 'going back through both earlier steps of a manual setup',
        should: 'preserve commands, timing and context without a model call or a save action',
        actual: [
          await page.locator('.mantine-MultiSelect-pill').allTextContents(),
          await page.getByLabel('Time', { exact: true }).inputValue(),
          await page.getByLabel('What this is for', { exact: true }).inputValue(),
          await page.getByRole('button', { name: 'Turn it on', exact: true }).count(),
          requests.length,
          creates.length,
        ],
        expected: [dayRecaps.map(({ name }) => name), '08:15', 'Prepare the mock activity summary.', 0, 0, 0],
      })
      await page.getByLabel('Automation name', { exact: true }).fill('invalid name')
      await review.click()
      await page.getByRole('alert').filter({ hasText: 'Use letters, digits and dashes' }).waitFor()
      assert({
        given: 'invalid settings at the review boundary',
        should: 'stay on Configure with the values available to correct and nothing written',
        actual: [await page.locator('.sky-auto-builder').isVisible(), creates.length],
        expected: [true, 0],
      })
      await page.getByLabel('Automation name', { exact: true }).fill('mock-recaps')
      await review.click()
      await page.getByRole('button', { name: 'Turn it on', exact: true }).waitFor()
      assert({
        given: 'correcting the settings and reviewing again',
        should: 'use the latest schedule in the new proposal',
        actual: await page.locator('.sky-auto-spec').first().textContent(),
        expected: 'WhenEvery day at 8:15',
      })
      await page.getByText('Earlier proposals', { exact: true }).click()
      const earlier = page.locator('.sky-object-history')
      assert({
        given: 'the earlier proposal opened beside the corrected schedule',
        should: 'keep the old schedule readable and only offer to activate the current one',
        actual: [
          (await earlier.innerText()).includes('Every day at 7:00'),
          await earlier.getByRole('button').count(),
          await page.getByRole('button', { name: 'Turn it on', exact: true }).count(),
          creates.length,
        ],
        expected: [true, 0, 1, 0],
      })

      await page.goto(`${base}/automations/new`)
      await describe.fill('Run the previous day’s recaps every morning at 06:30.')
      await page.route(
        '**/automations/_api/draft',
        (route) =>
          route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ message: 'Mock drafting unavailable; try again.' }),
          }),
        { times: 1 },
      )
      await describe.press('Enter')
      await page.getByRole('alert').filter({ hasText: 'Mock drafting unavailable' }).waitFor()
      assert({
        given: 'a failed description request',
        should: 'keep the description ready to retry on its own step',
        actual: [
          await describe.inputValue(),
          await page.getByRole('button', { name: 'Turn it on', exact: true }).count(),
        ],
        expected: ['Run the previous day’s recaps every morning at 06:30.', 0],
      })
      await page.getByRole('button', { name: 'Try again', exact: true }).click()
      await page.getByRole('button', { name: 'Customize', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Customize', exact: true }).click()
      await review.waitFor()
      await page.getByText('More Conditions', { exact: true }).click()
      assert({
        given: 'a described group advancing to Customize',
        should: 'load every command and shared setting without writing a file',
        actual: [
          await describe.isVisible(),
          await page.locator('.mantine-MultiSelect-pill').allTextContents(),
          await page.getByLabel('Time', { exact: true }).inputValue(),
          await page.getByRole('combobox', { name: 'Day to recap', exact: true }).inputValue(),
          await page.getByLabel('Time zone', { exact: true }).inputValue(),
          await page.getByLabel('Last day to run', { exact: true }).inputValue(),
          await page.getByLabel('Automation name', { exact: true }).inputValue(),
          await page.getByLabel('Automation name', { exact: true }).count(),
          files.size,
        ],
        expected: [
          false,
          dayRecaps.map(({ name }) => name),
          '06:30',
          'Previous day',
          'Europe/Paris',
          '2025-11-30',
          'morning-recaps',
          1,
          1,
        ],
      })
      await review.click()
      await page.getByRole('button', { name: 'Turn it on', exact: true }).waitFor()
      await back.click()
      await page.getByLabel('Time', { exact: true }).fill('06:45')
      assert({
        given: 'an adjustment after preview',
        should: 'remove the stale save action',
        actual: await page.getByRole('button', { name: 'Turn it on', exact: true }).count(),
        expected: 0,
      })
      if (screenshots) {
        await page.screenshot({ path: path.join(screenshots, 'configure-desktop.png'), fullPage: true })
      }
      await review.click()
      await page.getByRole('button', { name: 'Turn it on', exact: true }).waitFor()
      if (screenshots) {
        await page.screenshot({ path: path.join(screenshots, 'desktop.png'), fullPage: true })
      }
      await page.setViewportSize({ width: 390, height: 844 })
      const closeNavigation = page.getByRole('button', { name: 'Close', exact: true })
      if (await closeNavigation.isVisible()) await closeNavigation.click()
      await page.waitForFunction(() => document.querySelector('.sky-side')!.getBoundingClientRect().right <= 0)
      assert({
        given: 'a five-command review at phone width',
        should: 'fit without horizontal overflow',
        actual: await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        expected: true,
      })
      if (screenshots) {
        await page.screenshot({ path: path.join(screenshots, 'mobile.png'), fullPage: true })
      }
      await back.click()
      assert({
        given: 'Back from Review at phone width',
        should: 'restore the edited schedule on Configure without a stale proposal or overflow',
        actual: [
          await page.getByLabel('Time', { exact: true }).inputValue(),
          await page.locator('.sky-auto-command-list').count(),
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        ],
        expected: ['06:45', 0, true],
      })
      if (screenshots) await page.screenshot({ path: path.join(screenshots, 'configure-mobile.png'), fullPage: true })
      await review.click()
      await page.getByRole('button', { name: 'Turn it on', exact: true }).waitFor()
      await page.setViewportSize({ width: 1500, height: 1100 })
      await page.evaluate(() =>
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: 'mantine-color-scheme-value',
            newValue: 'dark',
            storageArea: window.localStorage,
          }),
        ),
      )
      await page.locator('html[data-mantine-color-scheme="dark"]').waitFor()
      if (screenshots) await page.screenshot({ path: path.join(screenshots, 'review-dark.png'), fullPage: true })
      await page.evaluate(() =>
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: 'mantine-color-scheme-value',
            newValue: 'light',
            storageArea: window.localStorage,
          }),
        ),
      )
      await page.getByRole('button', { name: 'Turn it on', exact: true }).click()
      await page.getByText('Mock write failed; retry this automation.', { exact: true }).waitFor()
      assert({
        given: 'a failed create',
        should: 'leave no partial group files',
        actual: await readdir(dir),
        expected: ['legacy-recap.md'],
      })
      await page.getByRole('button', { name: 'Turn it on', exact: true }).click()
      await page.waitForURL('**/automations/morning-recaps')
      const contents = await readFile(path.join(dir, 'morning-recaps.md'), 'utf8')
      const saved = Automation.fromMarkdown(contents, 'morning-recaps')
      assert({
        given: 'turning on five commands and retrying the failed write',
        should: 'create exactly one new charter with the selected arguments, schedule and drafted context',
        actual: [
          (await readdir(dir)).sort(),
          creates,
          saved.commands,
          describeTrigger(saved.trigger),
          frameOf(saved.trigger),
          saved.until?.ymd,
          contents.includes('# Keep the drafted context'),
          contents.includes('created: 2025-01-01'),
          Document.fromMarkdown(contents).yaml.tags,
          saved.brief,
        ],
        expected: [
          ['legacy-recap.md', 'morning-recaps.md'],
          ['morning-recaps', 'morning-recaps'],
          dayRecaps.map(({ name }) => ({ run: name, args: { day: 'yesterday', noEditor: true } })),
          'EVERY-DAY 06:45',
          'Europe/Paris',
          '2025-11-30',
          true,
          true,
          ['mock'],
          'Prepare the previous day’s recaps for the morning.',
        ],
      })
      await page.getByRole('button', { name: 'Run now', exact: true }).click()
      await page.getByText(/ran — recap:journal: acted/).waitFor()
      assert({
        given: 'Run now on one group',
        should: 'invoke all five commands in order',
        actual: invoked,
        expected: dayRecaps.map(({ name }) => name),
      })
      await page.getByRole('switch', { name: 'Morning recaps on', exact: true }).focus()
      await page.getByRole('switch', { name: 'Morning recaps on', exact: true }).press('Space')
      await page.getByLabel('Morning recaps off', { exact: true }).waitFor()
      assert({
        given: 'the group’s one pause switch',
        should: 'pause its charter while preserving all commands',
        actual: [Automation.fromMarkdown(files.get('morning-recaps')!, 'morning-recaps').status, files.size],
        expected: ['paused', 2],
      })
      await page.getByRole('button', { name: 'Edit automation', exact: true }).click()
      await page.locator('.mantine-MultiSelect-pill').filter({ hasText: 'recap:activity' }).locator('button').click()
      await page.getByRole('button', { name: 'Browse commands', exact: true }).click()
      await page.getByRole('option', { name: /^recap:activity/ }).click()
      await picker.press('Escape')
      await page.getByLabel('Time', { exact: true }).fill('07:15')
      await page.getByRole('button', { name: 'Preview automation', exact: true }).click()
      await page.getByRole('button', { name: 'Apply', exact: true }).click()
      await page.getByText('updated — file rewritten', { exact: true }).waitFor()
      assert({
        given: 'editing the group and removing then adding a command',
        should: 'keep all five under the same paused automation and change its shared schedule',
        actual: [
          Automation.fromMarkdown(files.get('morning-recaps')!, 'morning-recaps').commands.length,
          Automation.fromMarkdown(files.get('morning-recaps')!, 'morning-recaps').status,
          describeTrigger(Automation.fromMarkdown(files.get('morning-recaps')!, 'morning-recaps').trigger),
          files.size,
        ],
        expected: [5, 'paused', 'EVERY-DAY 07:15', 2],
      })

      await page.getByText('Describe a Change', { exact: true }).click()
      const change = page.getByRole('textbox', {
        name: 'Tell sky what to change — “run at 8 instead”, “skip fridays”…',
        exact: true,
      })
      await change.fill('Use just journal and notes every day at 10:20, for today.')
      await change.press('Enter')
      await page.getByRole('button', { name: 'Customize', exact: true }).click()
      await page.getByRole('button', { name: 'Preview automation', exact: true }).waitFor()
      assert({
        given: 'customizing a described revision',
        should: 'load the unsaved two-command proposal instead of the five-command file',
        actual: [
          await page.locator('.mantine-MultiSelect-pill').allTextContents(),
          await page.getByLabel('Time', { exact: true }).inputValue(),
          await page.getByLabel('What this is for', { exact: true }).inputValue(),
          requests[1]?.[1],
        ],
        expected: [['recap:journal', 'recap:notes'], '10:20', 'The revised recap instructions.', 'morning-recaps'],
      })
      await page.getByLabel('Time', { exact: true }).fill('10:45')
      await page.getByText('Describe a Change', { exact: true }).click()
      await page.getByText('Commands & Conditions', { exact: true }).first().click()
      assert({
        given: 'switching editor modes',
        should: 'preserve unfinished changes',
        actual: await page.getByLabel('Time', { exact: true }).inputValue(),
        expected: '10:45',
      })
      await page.getByRole('button', { name: 'Preview automation', exact: true }).click()
      await page.getByRole('button', { name: 'Apply', exact: true }).click()
      await page.getByText('updated — file rewritten', { exact: true }).waitFor()
      const revised = Automation.fromMarkdown(files.get('morning-recaps')!, 'morning-recaps')
      assert({
        given: 'applying the customized revision',
        should: 'save its complete command list and final manual adjustment to the same file',
        actual: [revised.commands, describeTrigger(revised.trigger), revised.brief, files.size],
        expected: [
          dayRecaps.slice(0, 2).map(({ name }) => ({ run: name, args: { day: 'today', noEditor: true } })),
          'EVERY-DAY 10:45',
          'The revised recap instructions.',
          2,
        ],
      })

      await page.goto(`${base}/automations/legacy-recap`)
      await page.getByRole('button', { name: 'Edit automation', exact: true }).click()
      await picker.fill('saved notes')
      await page.getByRole('option', { name: /^recap:notes/ }).click()
      await picker.press('Escape')
      await page.getByRole('button', { name: 'Preview automation', exact: true }).click()
      await page.getByRole('button', { name: 'Apply', exact: true }).click()
      await page.getByText('updated — file rewritten', { exact: true }).waitFor()
      const legacy = Automation.fromMarkdown(files.get('legacy-recap')!, 'legacy-recap')
      assert({
        given: 'adding a command to a legacy single-command automation',
        should: 'expand it in place, preserving its pause state, context and file count',
        actual: [
          legacy.commands.map(({ run }) => run),
          legacy.status,
          legacy.brief,
          files.get('legacy-recap')!.includes('# Keep the original note'),
          files.size,
        ],
        expected: [['recap:journal', 'recap:notes'], 'paused', 'Keep the journal recap current.', true, 2],
      })
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByRole('button', { name: 'Edit automation', exact: true }).click()
      assert({
        given: 'the saved automation at phone width',
        should: 'keep the editor in view and finish without browser errors',
        actual: [
          await page.evaluate(() => {
            const box = document.querySelector('.sky-auto-builder input[role="combobox"]')!.getBoundingClientRect()
            return document.documentElement.scrollWidth <= innerWidth && box.top >= 0 && box.top < innerHeight
          }),
          errors,
        ],
        expected: [true, []],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'Heartbeat can be inspected, paused, edited and run from the agent’s ordinary Automations page',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-heartbeat-ui-'))
    const local = {
      ...config,
      HEADLESS: true,
      DIR_BASE: root,
      DIR_USER_DATA: path.join(root, 'data'),
      DIR_SKY_LOCAL: path.join(root, 'local'),
      DIR_AUTOMATIONS: path.join(root, 'automations'),
      DIR_TIME: path.join(root, 'time'),
      DIR_STATE: path.join(root, 'state'),
      FILE_AUTOMATIONS_STATE: path.join(root, 'state/runs.json'),
    }
    const agent = { name: 'Atlas', role: 'Press relations' }
    await mkdir(local.DIR_SKY_LOCAL)
    await mkdir(path.join(root, 'me'))
    await writeFile(path.join(local.DIR_SKY_LOCAL, 'config.jsonc'), JSON.stringify({ agent }))
    await writeFile(path.join(root, 'me/about.md'), 'Look for opportunities to draft announcements.')
    await agentHeartbeatSetup(local, () => agent)()
    const host = createAutomationsHost(local, {})
    const app = createTestHttpApp([local.DIR_AUTOMATIONS], {
      automations: host,
      chat: {
        createSession: async () => {
          throw new Error('No chat fixture')
        },
        timeDir: local.DIR_TIME,
      },
    })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const catalog = spyOn(manifest, 'getManifest').mockResolvedValue({
      version: 2,
      commands: {
        core: ['agent:heartbeat', 'automations:status', 'automations:run'].map((name) => ({
          name,
          description: name,
          flags: [],
          file: path.resolve(import.meta.dir, '../../commands/all', name.replace(':', '/') + '.ts'),
          aiChatTool: false,
        })),
        local: [],
        global: [],
      },
    })
    const plan = spyOn(ai, 'planInitiative').mockResolvedValue({ task: null, summary: 'Nothing due.' })
    let browser
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing test address')
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1280, height: 960 } })
      page.setDefaultTimeout(10000)
      await page.goto('http://127.0.0.1:' + address.port + '/automations/heartbeat')
      const toggle = page.getByRole('switch', { name: 'Heartbeat on', exact: true })
      await toggle.focus()
      const title = await page.title()
      await toggle.press('Space')
      await page.getByLabel('Heartbeat off', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Edit automation', exact: true }).click()
      const brief = 'Check shared notes for confirmed library openings.'
      await page.getByLabel('Every', { exact: true }).fill('2h')
      await page.getByLabel('Heartbeat instructions', { exact: true }).fill(brief)
      await page.getByRole('button', { name: 'Preview automation', exact: true }).click()
      await page.getByRole('button', { name: 'Apply', exact: true }).click()
      await page.getByText('updated — file rewritten', { exact: true }).waitFor()
      const before = plan.mock.calls.length
      await page.getByRole('button', { name: 'Run now', exact: true }).click()
      await page.getByText(/ran — nothing to do/).waitFor()
      await page
        .getByRole('link', { name: /Automations/ })
        .first()
        .click()
      await page.waitForURL('**/automations')
      await page.goBack()
      await page.getByLabel('Heartbeat off', { exact: true }).waitFor()
      const back = await page.title()
      await page.goForward()
      await page.waitForURL('**/automations')
      await page.getByLabel('Heartbeat off', { exact: true }).waitFor()
      assert({
        given: 'direct navigation, a new schedule and brief, Run now and browser history',
        should: 'use the exact saved brief once, preserve pause, and show the correct page titles',
        actual: [
          title,
          back,
          await page.title(),
          before,
          plan.mock.calls.length,
          plan.mock.calls[0]?.[0].heartbeat,
          (await host.configuration('heartbeat'))?.every,
          (await readHeartbeat(local))?.status,
        ],
        expected: ['sky · Heartbeat', 'sky · Heartbeat', 'sky · Automations', 0, 1, brief, '2h', 'paused'],
      })
    } finally {
      catalog.mockRestore()
      plan.mockRestore()
      await browser?.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'Phase 1 proof: describe weekday recaps, change time, reload, approve with lost-response retry, and reject stale approval',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-automations-phase1-'))
    const dir = path.join(root, 'automations')
    const stateDir = path.join(root, 'state')
    await mkdir(dir, { recursive: true })
    await mkdir(stateDir, { recursive: true })

    const catalog: AutomationCommand[] = ['journal', 'notes'].map((name) => ({
      name: `recap:${name}`,
      description: `Recap saved ${name} activity.`,
      source: 'local',
      flags: [
        { name: 'day', kind: 'arg', type: 'plainDate', description: 'Day to recap' },
        { name: 'no-editor', kind: 'flag', type: 'bool', description: 'Leave editor closed' },
      ],
    }))

    const files = new Map<string, string>()
    const createCalls: string[] = []
    const drafts = createAutomationDraftStore(stateDir, path.join(root, 'trash'))
    const buildProposal = (time: string) =>
      proposalFromDraft(
        configureAutomation(
          {
            name: 'weekday-recaps',
            commands: catalog.map((cmd) => ({ run: cmd.name, args: { day: 'yesterday', noEditor: true } })),
            at: [`EVERY-WEEKDAY ${time}`],
            brief: `Prepare yesterday’s recaps on weekdays at ${time}.`,
          },
          { commands: catalog, existingNames: new Set(files.keys()), today: new PlainDate('2025-03-15') },
        ),
      )

    const host: AutomationsRoutesOptions = {
      commands: async () => catalog,
      configuration: async (name) => (files.has(name) ? setupFromCharter(name, files.get(name)!) : null),
      preview: async (setup) =>
        configureAutomation(setup, {
          commands: catalog,
          existingNames: new Set(files.keys()),
          today: new PlainDate('2025-03-15'),
        }),
      drafts,
      setup: async (input) => {
        const latest = input.answers.at(-1)?.answer ?? input.request
        const time = /8:15|08:15/.test(latest) ? '08:15' : '07:00'
        const proposal = buildProposal(time)
        return {
          destination: 'automation',
          understanding: `Run yesterday’s recaps every weekday at ${time}.`,
          reply: time === '08:15' ? 'Updated the weekday schedule to 8:15.' : 'Prepared weekday recaps for 7:00.',
          proposal,
          gaps: [],
          related: [],
          question: null,
          ready: true,
        }
      },
      status: async () => ({
        dir,
        charterErrors: [],
        rows: [...files].map(([name, contents]) => {
          const automation = Automation.fromMarkdown(contents, name)
          return {
            name,
            kind: automation.kind,
            run: automation.run,
            commands: automation.commands,
            trigger: describeTrigger(automation.trigger),
            frame: frameOf(automation.trigger),
            state: automation.status,
            due: false,
            brief: automation.brief,
            unknownKeys: [],
            file: `${name}.md`,
            runs: [],
          }
        }),
      }),
      setStatus: async (name, status) => {
        if (!files.has(name)) return false
        const updated = setAutomationStatus(files.get(name)!, status)
        await writeFile(path.join(dir, `${name}.md`), updated)
        files.set(name, updated)
        return true
      },
      runNow: async () => ({ outcome: 'nothing' }),
      draft: async () => buildProposal('07:00'),
      create: async (name, contents) => {
        createCalls.push(name)
        if (files.has(name)) return { kind: 'exists' }
        await writeFile(path.join(dir, `${name}.md`), contents)
        files.set(name, contents)
        return { kind: 'created' }
      },
      save: async (name, contents) => {
        if (!files.has(name)) return { kind: 'missing' }
        await writeFile(path.join(dir, `${name}.md`), contents)
        files.set(name, contents)
        return { kind: 'saved' }
      },
    }

    const app = createTestHttpApp([dir], {
      automations: host,
      chat: {
        createSession: async () => {
          throw new Error('No chat fixture')
        },
        timeDir: path.join(root, 'time'),
      },
    })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test address')
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
      page.setDefaultTimeout(10000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const base = `http://127.0.0.1:${address.port}`

      await page.goto(`${base}/automations/new`)
      const prompt = page.getByRole('textbox', { name: 'Describe your automation', exact: true })
      const initialHeight = await prompt.evaluate((el) => el.getBoundingClientRect().height)
      await prompt.fill("Prepare yesterday's recaps every weekday at 7am.")
      await prompt.press('Shift+Enter')
      await prompt.type('Keep it quiet when already written.')
      const grownHeight = await prompt.evaluate((el) => el.getBoundingClientRect().height)
      assert({
        given: 'pressing Shift+Enter in the prompt composer',
        should: 'grow the textarea without submitting',
        actual: [grownHeight > initialHeight, page.url()],
        expected: [true, `${base}/automations/new`],
      })

      // Submit with Enter → promotes to durable draft URL at /automations/new/<id>
      await prompt.press('Enter')
      await page.waitForURL(/\/automations\/new\/[0-9a-f-]+$/)
      await page.getByText('Weekdays at 7:00', { exact: true }).waitFor()
      const draftId = page.url().split('/').pop()!
      const beforeList = await drafts.list()
      const firstRevision = beforeList.find((row) => row.id === draftId)!.revision

      // Change the time conversationally → saves a newer revision at 8:15
      const reply = page.getByRole('textbox', { name: 'Reply to Sky', exact: true })
      await reply.fill('Change the time to 8:15 instead.')
      await reply.press('Enter')
      await page.getByText('Weekdays at 8:15', { exact: true }).waitFor()

      // Reload the browser and verify the durable draft + corrected schedule survived
      await page.reload()
      await page.getByText('Weekdays at 8:15', { exact: true }).waitFor()

      // A stale approval referencing the old 7:00 revision must be rejected with 409
      const staleResponse = await fetch(`${base}/automations/_api/drafts/${draftId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: firstRevision }),
      })

      // Simulate a lost response after the server writes the charter on the first click of Turn it on
      let lostOnce = true
      await page.route(`**/automations/_api/drafts/${draftId}/approve`, async (route) => {
        if (lostOnce) {
          lostOnce = false
          const real = await route.fetch()
          if (real.status() !== 200) throw new Error(`Expected 200 before lost response, got ${real.status()}`)
          await route.abort('failed')
          return
        }
        await route.continue()
      })

      await page.getByRole('button', { name: 'Turn it on', exact: true }).click()
      await page.getByRole('alert').waitFor()
      // Retry approval after the lost response → idempotently returns the same saved routine
      await page.getByRole('button', { name: 'Turn it on', exact: true }).click()
      await page.waitForURL('**/automations/weekday-recaps')

      // Post-approval stale attempt still cannot restore 7:00
      const postStaleResponse = await fetch(`${base}/automations/_api/drafts/${draftId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: firstRevision }),
      })

      const diskFiles = await readdir(dir)
      const savedContents = await readFile(path.join(dir, 'weekday-recaps.md'), 'utf8')
      const saved = Automation.fromMarkdown(savedContents, 'weekday-recaps')

      assert({
        given: 'describing weekday recaps, changing the time, reloading, approving, and retrying after a lost response',
        should: 'save exactly one charter at 8:15 and reject stale approvals for 7:00',
        actual: [
          staleResponse.status,
          postStaleResponse.status,
          diskFiles,
          createCalls,
          describeTrigger(saved.trigger),
          await page.title(),
          errors,
        ],
        expected: [
          409,
          409,
          ['weekday-recaps.md'],
          ['weekday-recaps'],
          'EVERY-WEEKDAY 08:15',
          'sky · Weekday recaps',
          [],
        ],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
)

test(
  {
    name: 'Phase 2 proof: safe trial in browser isolates output, preserves first live run, handles quiet runs and lost access, and names untested commands',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 90000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-automations-phase2-browser-'))
    const notebookRoot = path.join(root, 'notebook')
    const dir = path.join(notebookRoot, 'automations')
    const stateDir = path.join(root, 'state')
    await mkdir(dir, { recursive: true })
    await mkdir(path.join(notebookRoot, 'newsletters'), { recursive: true })
    await mkdir(path.join(notebookRoot, 'journal'), { recursive: true })
    await mkdir(stateDir, { recursive: true })

    await writeFile(
      path.join(notebookRoot, 'newsletters/alpha.md'),
      '# Alpha Digest\nNew benchmarks show local-first apps cut interaction latency by 60%.',
    )
    await writeFile(
      path.join(notebookRoot, 'newsletters/beta.md'),
      '# Beta Dispatch\nBuilders replicated the 60% local-first latency improvement.',
    )
    await writeFile(
      path.join(notebookRoot, 'journal/today.md'),
      '# Journal\nPrivate personal reflection that must never appear in any draft.',
    )

    const catalog: AutomationCommand[] = [
      {
        name: AI_TASK_COMMAND,
        description: 'Run a bounded scheduled AI task over permitted sources to filter ideas and draft privately.',
        source: 'core',
        flags: [
          { name: 'sources', kind: 'flag', type: 'stringArray', description: 'Permitted sources' },
          { name: 'exclude', kind: 'flag', type: 'stringArray', description: 'Excluded sources', optional: true },
          { name: 'tools', kind: 'flag', type: 'stringArray', description: 'Permitted tools', optional: true },
          {
            name: 'destination',
            kind: 'flag',
            type: 'string',
            description: 'Private output directory',
            optional: true,
          },
          { name: 'max-duration-sec', kind: 'flag', type: 'number', description: 'Duration limit', optional: true },
          { name: 'max-cost-usd', kind: 'flag', type: 'number', description: 'Cost limit', optional: true },
        ],
      },
      {
        name: 'recap:journal',
        description: 'Recap saved journal entries.',
        source: 'local',
        flags: [{ name: 'day', kind: 'arg', type: 'plainDate', description: 'Day to recap' }],
      },
    ]

    const makeToolStep = (toolName: string, input: Record<string, unknown>, id: string) => ({
      // biome-ignore lint/suspicious/noExplicitAny: AI SDK test stream chunk shape
      stream: simulateReadableStream<any>({
        chunks: [
          { type: 'stream-start', warnings: [] },
          { type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) },
          {
            type: 'finish',
            finishReason: { unified: 'tool-calls', raw: undefined },
            usage: {
              inputTokens: { total: 300, noCache: 300, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 90, text: 90, reasoning: 0 },
            },
          },
        ],
      }),
    })

    const makeIdeaModel = (): ResolvedModel => ({
      model: new MockLanguageModelV3({
        provider: 'anthropic',
        modelId: 'claude-sonnet-5-6',
        doStream: [
          makeToolStep('read_permitted_source', { source: 'newsletters/alpha.md' }, 'c1'),
          makeToolStep('read_permitted_source', { source: 'newsletters/beta.md' }, 'c2'),
          makeToolStep('read_permitted_source', { source: 'journal/today.md' }, 'c3'),
          makeToolStep('list_previously_delivered', {}, 'c4'),
          makeToolStep(
            'finish_task',
            {
              decision: 'deliver',
              reason: 'Two permitted newsletters verified the local-first latency benchmark.',
              items: [
                {
                  key: 'local-first-latency-benchmark',
                  title: 'Why local-first apps feel instant',
                  summary: 'Verified 60% interaction latency drop across two newsletters.',
                  draft: 'Local-first apps cut interaction latency by 60%.\n\nPrivate draft — review before posting.',
                  sourceRefs: ['newsletters/alpha.md', 'newsletters/beta.md'],
                },
              ],
            },
            'c5',
          ),
        ],
      }) as unknown as ResolvedModel['model'],
      providerOptions: {},
    })

    const files = new Map<string, string>()
    const drafts = createAutomationDraftStore(stateDir, path.join(root, 'trash'))
    const deliveryLedger = createAutomationDeliveryLedger(stateDir)
    const sourceReader = createNotebookSourceReader(notebookRoot)
    const now = PlainDateTime.fromString('2025-03-17 08:00')

    // Pre-seed one non-simulatable automation to verify explicit "What Was Not Tested" reporting.
    const recapDraft = configureAutomation(
      {
        name: 'daily-journal-recap',
        commands: [{ run: 'recap:journal', args: { day: 'yesterday' } }],
        at: ['EVERY-DAY 07:00'],
        brief: 'Recap yesterday’s journal.',
      },
      { commands: catalog, existingNames: new Set(), today: new PlainDate('2025-03-17') },
    )
    await writeFile(path.join(dir, 'daily-journal-recap.md'), recapDraft.contents)
    files.set('daily-journal-recap', recapDraft.contents)

    const xIdeaProposal = proposalFromDraft(
      configureAutomation(
        {
          name: 'x-ideas',
          commands: [
            {
              run: AI_TASK_COMMAND,
              args: {
                sources: ['newsletters/alpha.md', 'newsletters/beta.md'],
                exclude: ['journal'],
                tools: ['read-sources', 'write-private-draft'],
                destination: 'notes/automation-drafts/x-ideas',
                maxDurationSec: 120,
                maxCostUsd: 0.5,
              },
            },
          ],
          at: ['EVERY-WEEKDAY 08:00'],
          brief:
            'Find one strong X post idea each morning from chosen newsletters. Leave out journal. Draft privately.',
        },
        { commands: catalog, existingNames: new Set(files.keys()), today: new PlainDate('2025-03-17') },
      ),
    )

    const host: AutomationsRoutesOptions = {
      commands: async () => catalog,
      configuration: async (name) => (files.has(name) ? setupFromCharter(name, files.get(name)!) : null),
      readCharter: async (name) => files.get(name) ?? null,
      preview: async (setup) =>
        configureAutomation(setup, {
          commands: catalog,
          existingNames: new Set(files.keys()),
          today: new PlainDate('2025-03-17'),
        }),
      drafts,
      setup: async () => ({
        destination: 'automation',
        understanding: 'Check the two chosen newsletters each weekday at 8:00, exclude journal, and draft privately.',
        reply: 'Prepared a bounded private drafting task. Try it safely before turning it on.',
        proposal: xIdeaProposal,
        gaps: [],
        related: [],
        question: null,
        ready: true,
      }),
      trial: async (input, signal) =>
        runAutomationTrial(
          input,
          {
            notebookRoot,
            now,
            commands: async () => catalog,
            existingNames: async () => new Set(files.keys()),
            sourceReader,
            deliveryLedger,
            model: makeIdeaModel(),
          },
          signal,
        ),
      status: async () => ({
        dir,
        charterErrors: [],
        rows: [...files].map(([name, contents]) => {
          const automation = Automation.fromMarkdown(contents, name)
          return {
            name,
            kind: automation.kind,
            run: automation.run,
            commands: automation.commands,
            trigger: describeTrigger(automation.trigger),
            frame: frameOf(automation.trigger),
            state: automation.status,
            due: false,
            brief: automation.brief,
            unknownKeys: [],
            file: `${name}.md`,
            runs: [],
          }
        }),
      }),
      setStatus: async (name, status) => {
        if (!files.has(name)) return false
        const updated = setAutomationStatus(files.get(name)!, status)
        await writeFile(path.join(dir, `${name}.md`), updated)
        files.set(name, updated)
        return true
      },
      runNow: async (name) => {
        const contents = files.get(name)
        if (!contents) return null
        const automation = Automation.fromMarkdown(contents, name)
        const result = await runAutomationAiTask({
          automationName: name,
          brief: automation.brief,
          args: automation.commands[0]!.args,
          mode: 'live',
          notebookRoot,
          now,
          sourceReader,
          deliveryLedger,
          model: makeIdeaModel(),
        })
        return { outcome: result.outcome, message: result.message }
      },
      draft: async () => xIdeaProposal,
      create: async (name, contents) => {
        if (files.has(name)) return { kind: 'exists' }
        await writeFile(path.join(dir, `${name}.md`), contents)
        files.set(name, contents)
        return { kind: 'created' }
      },
      save: async (name, contents) => {
        if (!files.has(name)) return { kind: 'missing' }
        await writeFile(path.join(dir, `${name}.md`), contents)
        files.set(name, contents)
        return { kind: 'saved' }
      },
    }

    const app = createTestHttpApp([dir], {
      automations: host,
      chat: {
        createSession: async () => {
          throw new Error('No chat fixture')
        },
        timeDir: path.join(root, 'time'),
      },
    })
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test address')
    let browser
    try {
      browser = await launchSharedBrowser()
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
      page.setDefaultTimeout(10000)
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const base = `http://127.0.0.1:${address.port}`

      // 1. Describe the X idea routine and try it safely TWICE before approval.
      await page.goto(`${base}/automations/new`)
      const prompt = page.getByRole('textbox', { name: 'Describe your automation', exact: true })
      await prompt.fill('Find one strong X post idea each morning from my chosen newsletters. Leave out my journal.')
      await prompt.press('Enter')
      await page.getByRole('button', { name: 'Try it', exact: true }).waitFor()

      await page.getByRole('button', { name: 'Try it', exact: true }).click()
      await page.getByText('Why local-first apps feel instant', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Try it', exact: true }).click()
      await page.getByText('Sample ready', { exact: true }).waitFor()

      const draftsOutDir = path.join(notebookRoot, 'notes/automation-drafts/x-ideas')
      const filesAfterTrials = await readdir(draftsOutDir).catch(() => [])
      const ledgerAfterTrials = await deliveryLedger.list('x-ideas')
      const trialText = await page.getByLabel('Trial Result').innerText()

      // 2. Approve the routine and run it for real once → story is still eligible and drafted privately once.
      await page.getByRole('button', { name: 'Turn it on', exact: true }).click()
      await page.waitForURL('**/automations/x-ideas')
      await page.getByRole('button', { name: 'Run now', exact: true }).click()
      await page.getByText(/ran — Drafted 1 private item/).waitFor()

      const filesAfterRun1 = await readdir(draftsOutDir)
      const draftBody = await readFile(path.join(draftsOutDir, filesAfterRun1[0]!), 'utf8')

      // 3. Second real run with unchanged sources → quiet run, still only 1 draft.
      await page.getByRole('button', { name: 'Run now', exact: true }).click()
      await page.getByText('ran — nothing to do', { exact: true }).waitFor()

      // 4. Lose access to one permitted newsletter → Try it shows an actionable failure naming the missing source.
      await rm(path.join(notebookRoot, 'newsletters/beta.md'))
      await page.getByRole('button', { name: 'Try it', exact: true }).click()
      await page.getByText('Trial stopped', { exact: true }).waitFor()
      const lostAccessText = await page.getByLabel('Trial Result').innerText()

      // 5. Try a non-simulatable command → explicitly shows What Was Not Tested.
      await page.goto(`${base}/automations/daily-journal-recap`)
      await page.getByRole('button', { name: 'Try it', exact: true }).click()
      await page.getByText('What Was Not Tested', { exact: true }).waitFor()
      const untestedText = await page.getByLabel('Trial Result').innerText()

      assert({
        given:
          'trying the X routine safely, approving, running live twice, losing source access, and trying an untested command',
        should:
          'isolate trials, preserve first live delivery, stay quiet on repeats, surface lost access, and report untested steps',
        actual: [
          filesAfterTrials,
          ledgerAfterTrials.length,
          trialText.includes('Protected during trial'),
          trialText.includes('Private personal reflection'),
          filesAfterRun1.length,
          draftBody.includes('published: false'),
          (await readdir(draftsOutDir)).length,
          lostAccessText.includes('newsletters/beta.md'),
          untestedText.includes('recap:journal'),
          errors,
        ],
        expected: [[], 0, true, false, 1, true, 1, true, true, []],
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
)
