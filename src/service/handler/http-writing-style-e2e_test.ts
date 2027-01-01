import { mkdir, rm } from 'node:fs/promises'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { SAMPLE, voiceFixture } from '#lib/writingVoice/testHelpers.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { createTestHttpApp } from './httpTestHelpers.ts'
import { launchSharedBrowser } from './httpWysiwygE2eTestHelpers.ts'
import { createWritingVoiceRoutes } from './settings/writingVoice.ts'

test(
  {
    name: 'Writing Style settings supports cold-start seeding, Try It, Learning merge preview, Organize & compact, and right-rail History',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const fixture = await voiceFixture()
    const root = fixture.root
    await mkdir(path.join(root, 'time'), { recursive: true })
    let writingProfile = 'default-fable-5.2-high'
    let meVoiceAssignment: { kind: string; value?: string } = { kind: 'parent' }

    const app = new Hono()
    app.route('/settings/_api/writing-voice', createWritingVoiceRoutes(fixture.drafts))
    app.get('/settings/_api/settings', (c) =>
      c.json({
        theme: 'light',
        textSize: 'default',
        writingVoice: {
          profile: writingProfile,
          choices: [
            { value: 'default-fable-5.2-high', label: 'Claude Fable 5.2 - High' },
            { value: 'sample-writer', label: 'Sample writer' },
          ],
        },
        toolAssignments: { me_voice: meVoiceAssignment },
      }),
    )
    app.post('/settings/_api/set', async (c) => {
      const { key, value } = (await c.req.json()) as { key: string; value: string }
      if (key !== 'ai.writingVoiceProfile' || !['default-fable-5.2-high', 'sample-writer'].includes(value))
        return c.json({ message: 'Unknown setting or model' }, 400)
      writingProfile = value
      return c.json({ ok: true })
    })
    app.put('/settings/_api/tools/me_voice', async (c) => {
      meVoiceAssignment = (await c.req.json()) as { kind: string; value?: string }
      return c.json({ ok: true })
    })
    app.route('/', createTestHttpApp([path.join(root, 'time'), path.join(root, 'me')]))

    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
    const browser = await launchSharedBrowser()
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))

    try {
      // 1. Retired /settings/writing-voice normalizes to /settings/me/writing-style with cold-start onboarding.
      await page.goto(`${base}/settings/writing-voice`)
      await page.waitForURL((url) => url.pathname === '/settings/me/writing-style')
      await page.getByRole('heading', { name: 'Start from your real writing', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Paste samples', exact: true }).click()
      await page
        .getByLabel('Paste 2–3 messages you’ve written', { exact: true })
        .fill('Hi Maya, can we move Thursday’s Atlas review to Tuesday at 2pm? Thanks, Alex')
      await page.getByRole('button', { name: 'Suggest rules', exact: true }).click()
      await page.getByText('1 starter rule suggested', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Add to Style Guide', exact: true }).click()
      await page.getByText('Added 1 starter rule to your Style Guide.', { exact: true }).waitFor()

      // 2. Both In Chat and Outside chat model selectors persist across reload.
      await page.getByRole('combobox', { name: 'In Chat model', exact: true }).click()
      const savedChatModel = page.waitForResponse(
        (response) => response.url().endsWith('/settings/_api/tools/me_voice') && response.request().method() === 'PUT',
      )
      await page.getByRole('option', { name: 'Sample writer', exact: true }).click()
      await savedChatModel

      await page.getByRole('combobox', { name: 'Model configuration', exact: true }).click()
      const savedModel = page.waitForResponse(
        (response) => response.url().endsWith('/settings/_api/set') && response.request().method() === 'POST',
      )
      await page.getByRole('option', { name: 'Sample writer', exact: true }).click()
      await savedModel
      await page.reload()
      assert({
        given: 'seeded starter rules and updated model assignments on Style Guide',
        should: 'hide the cold-start banner and persist both model pickers across reload',
        actual: [
          await page.title(),
          await page.getByRole('heading', { name: 'Start from your real writing', exact: true }).count(),
          writingProfile,
          meVoiceAssignment,
        ],
        expected: ['sky · Writing Style', 0, 'sample-writer', { kind: 'preset', value: 'sample-writer' }],
      })

      // 3. Try It tab: draft -> edit to teach -> answer inline inside the sandbox card.
      await page.getByRole('link', { name: 'Try It', exact: true }).click()
      await page.waitForURL((url) => url.pathname === '/settings/me/writing-style/try')
      await page.getByLabel('What do you want to say?', { exact: true }).fill(SAMPLE.original)
      await page.getByRole('button', { name: 'Draft with Ghostwriter', exact: true }).click()
      await page.getByRole('button', { name: 'Edit to teach', exact: true }).click()
      await page.getByLabel('Revise the draft', { exact: true }).fill(`${SAMPLE.revised} Thank you.`)
      await page.getByRole('button', { name: 'Save edit', exact: true }).click()
      await page.getByRole('button', { name: 'Write my own', exact: true }).click()
      await page
        .getByLabel('What would you like Sky to learn?', { exact: true })
        .fill('Use direct openings for short updates.')
      await page.getByRole('button', { name: 'Save answer', exact: true }).click()
      await page.getByText('Use direct openings for short updates.', { exact: true }).waitFor()

      // 4. Learning tab: edit lesson inline, preview merge, and add to Style Guide.
      await page.getByRole('link', { name: /^Learning/ }).click()
      await page.waitForURL((url) => url.pathname === '/settings/me/writing-style/learning')
      const lessonCard = page
        .locator('.sky-writing-example')
        .filter({ hasText: 'Use direct openings for short updates.' })
      await lessonCard.getByRole('button', { name: 'Edit lesson', exact: true }).click()
      await page
        .getByLabel('What Ghostwriter should remember', { exact: true })
        .fill('Use direct openings for short team updates.')
      await page.getByLabel('Applies to', { exact: true }).fill('Email openings')
      await page.getByRole('button', { name: 'Save lesson', exact: true }).click()
      await page.getByRole('button', { name: 'Merge into Style Guide', exact: true }).click()
      await page.getByText('Additions to your Style Guide', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Add to Style Guide', exact: true }).click()
      await page.getByText('1 lesson merged into your Style Guide.', { exact: true }).waitFor()

      // 5. Style Guide tab: Organize & compact review -> switch modes -> apply -> open History.
      await page.getByRole('link', { name: 'Style Guide', exact: true }).click()
      await page.waitForURL((url) => url.pathname === '/settings/me/writing-style')
      await page.getByRole('button', { name: 'Organize & compact', exact: true }).first().click()
      await page.getByRole('region', { name: 'Review organized Style Guide', exact: true }).waitFor()
      await page.getByText('Grouped rules under Core Voice and Email', { exact: true }).waitFor()
      await page.getByText('Full redline', { exact: true }).click()
      await page.getByText('Clean preview', { exact: true }).click()
      await page.getByText('Grouped diff', { exact: true }).click()
      await page.getByRole('button', { name: 'Apply to Style Guide', exact: true }).click()
      await page.getByText('Style Guide organized into', { exact: false }).waitFor()

      // 6. History tab: native right sidebar rail with concrete descriptions, diff viewer, non-destructive restore, and narrow drawer.
      await page.getByRole('link', { name: 'View diff in History →', exact: true }).click()
      await page.waitForURL((url) => url.pathname === '/settings/me/writing-style/history')
      const rail = page.locator('aside.sky-rail.sky-writing-rail')
      await rail.waitFor()
      await rail.getByText('Grouped rules under Core Voice and Email', { exact: true }).waitFor()
      await rail.getByText('Learned rule for Email openings', { exact: true }).waitFor()
      await rail.locator('.sky-writing-rail-ver').nth(1).click()
      await page.getByRole('button', { name: /^Restore v\d+$/ }).click()
      await page.getByText(/^Restored v\d+ as v\d+\.$/).waitFor()
      const versionCount = await rail.locator('.sky-writing-rail-ver').count()

      // Verify narrow screen hides rail until Versions button opens the drawer, with zero horizontal overflow.
      await page.setViewportSize({ width: 390, height: 844 })
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
      await page.getByRole('button', { name: new RegExp(`Versions \\(${versionCount}\\)`) }).click()
      await rail.getByRole('button', { name: 'Done', exact: true }).waitFor()

      assert({
        given: 'a complete Writing Style workflow ending in right-rail History and non-destructive Restore',
        should:
          'show the History title, concrete version descriptions, preserved history count, mobile drawer, and zero errors',
        actual: [await page.title(), versionCount >= 5, overflow, errors],
        expected: ['sky · Writing Style · History', true, false, []],
      })
    } finally {
      await context.close()
      server.close()
      await fixture.dispose()
      await rm(root, { recursive: true, force: true }).catch(() => {})
    }
  },
)
