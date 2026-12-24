import * as path from 'node:path'
import { readTextFile } from '#shared/fs/mod.ts'
import ChatDocument from '#shared/models/Chat/document/mod.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { REPLY_TEST_DAY, replyThreadTestHost } from './chat/replyThreadsTestHelpers.ts'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

test(
  {
    name: 'chat sidebar starts folded, progressive enrichment never blocks input, reconciles on save, and saved chats open in the Chat view',
    timeout: 60000,
  },
  async (t) => {
    const title = 'Atlas Rollout Review'
    let releaseFirstEnrich: (() => void) | null = null
    let enrichCalls = 0
    let savedRelPath = ''
    let notebookDir = ''

    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'sky-chat-sidebar-e2e-',
        file: path.join('time', dayFile(REPLY_TEST_DAY)),
        initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n\n## Professional Complete\n\n-\n',
        day: true,
        store: true,
        now: new ZonedDateTime({ date: REPLY_TEST_DAY.ymd, time: '10:30', timezone: 'UTC' }),
        files: {
          'projects/open/Atlas/_project/overview.md': '---\nname: Atlas\n---\n\nAtlas API v2 rollout plan.\n',
          'people/Jane-Doe.md': '---\nname: Jane Doe\n---\n\nLeads Atlas engineering.\n',
          'orgs/Northwind-Labs.md': '---\nname: Northwind Labs\n---\n\nLaunch partner.\n',
        },
        chat: (base) => {
          notebookDir = base
          const host = replyThreadTestHost(base)
          host.liveEnrich = async () => {
            enrichCalls++
            if (enrichCalls === 1) {
              // Hold the first enrichment open so we can verify the user can still send turn 2 immediately.
              await new Promise<void>((resolve) => {
                releaseFirstEnrich = resolve
              })
            }
            return {
              tags: ['product/launch', 'ephemeral-pick'],
              rel: ['projects/Atlas', 'Jane Doe'],
            }
          }
          host.endDefaults = {
            ...host.endDefaults,
            autoTag: true,
            autoRel: true,
            writeSummary: true,
            enricher: {
              ...host.endDefaults!.enricher!,
              chooseTags: async () => 'product/launch; release-management',
              chooseRel: async () => ['projects/Atlas'],
              writeSummary: async () => ({
                title,
                text: '- Reviewed Atlas rollout milestones with Jane Doe.\n- Confirmed Tuesday cutover target.',
              }),
            },
          }
          return host
        },
      },
      async ({ page, origin, errors }) => {
        await page.setViewportSize({ width: 1440, height: 960 })
        await page.goto(`${origin}/thread/sidebar-flow`)

        const showSidebar = page.getByRole('button', { name: 'Show sidebar', exact: true })
        await showSidebar.waitFor()
        assert({
          given: 'a new live chat',
          should: 'start with the right rail hidden, Show sidebar visible, and no floating search pill',
          actual: [
            await page.locator('.sky-chat-rail').count(),
            await showSidebar.isVisible(),
            await page.locator('.sky-search-corner').count(),
          ],
          expected: [0, true, 0],
        })

        // Open the two-tab sidebar (`About` | `Context`) and verify tabs sit cleanly in the top row.
        await showSidebar.click()
        const rail = page.locator('.sky-chat-rail')
        await rail.waitFor()
        const aboutTab = rail.getByRole('tab', { name: 'About', exact: true })
        const contextTab = rail.getByRole('tab', { name: /^Context/ })
        assert({
          given: 'the chat sidebar opened',
          should: 'show About selected alongside Context in the rail header',
          actual: [
            await aboutTab.getAttribute('aria-selected'),
            await contextTab.getAttribute('aria-selected'),
            await showSidebar.count(),
          ],
          expected: ['true', 'false', 0],
        })

        // Add a manual tag before the first message so we verify manual additions always survive final reconciliation.
        const tagInput = rail.getByRole('textbox', { name: 'Tags' })
        await tagInput.fill('my-manual-tag')
        await tagInput.press('Enter')
        await rail.getByText('my-manual-tag', { exact: true }).waitFor()

        // Send turn 1. Enrichment starts in the background and stays paused (`releaseFirstEnrich`).
        const composer = page.getByRole('textbox', { name: 'Message sky…', exact: true })
        await composer.fill('Review the Atlas rollout with Jane Doe.')
        await composer.press('Enter')
        await page.getByText('All five agreements have been reviewed together.', { exact: true }).waitFor()
        await rail.getByText('Updating…', { exact: true }).waitFor()

        // While turn 1's live enrichment is still running, immediately send turn 2 — composer MUST NOT be blocked.
        await composer.fill('What about Northwind Labs timing?')
        await composer.press('Enter')
        await page
          .locator('.sky-turn[data-speaker="You"]')
          .getByText('What about Northwind Labs timing?', { exact: true })
          .waitFor()
        await page.waitForFunction(() => document.querySelectorAll('.sky-turn[data-speaker="Sky"]').length === 2)
        // Release turn 1's stale enricher; turn 2's live enrichment should populate tags and links cleanly.
        releaseFirstEnrich?.()
        await rail.getByText('product/launch', { exact: true }).waitFor()
        await rail.getByText('ephemeral-pick', { exact: true }).waitFor()
        await rail.locator('[data-section="links"]').getByText('Atlas').waitFor()

        // Switch to Context tab and back to About tab.
        await contextTab.click()
        await rail.getByText('— Not reading your notebook for this thread. —', { exact: true }).waitFor()
        await aboutTab.click()

        // Save & close runs reasoning reconciliation: drops `ephemeral-pick`, keeps `my-manual-tag`, adds `release-management`.
        await page.getByRole('button', { name: 'Save & close', exact: true }).click()
        await page.locator('.sky-chat-close-toast [role="status"]').waitFor()
        const dayChatRow = page.locator('.sky-day-chat').filter({ hasText: title }).first()
        await dayChatRow.waitFor()
        const dayTitle = await page.title()

        // Clicking the saved chat title on Today opens `/<day>/chats/<slug>` — NOT `/explorer/...`!
        const chatLink = dayChatRow.locator('a.sky-day-chat-open')
        const href = await chatLink.getAttribute('href')
        assert({
          given: 'a saved chat row on the day page',
          should: 'link to the dedicated /<day>/chats/<slug> view rather than Explorer',
          actual: Boolean(href && href.startsWith(`/${REPLY_TEST_DAY.ymd}/chats/`)),
          expected: true,
        })
        await chatLink.click()
        await page.waitForURL(`**/${REPLY_TEST_DAY.ymd}/chats/**`)
        await page.waitForFunction((label) => document.title === `sky:chat - ${label}`, title)

        // Verify saved-chat view renders Summary card, keeps rail closed by default, and does NOT make the chat live.
        await page.locator('.sky-saved-summary').waitFor()
        const liveThreads = (await page.evaluate(async () => (await fetch('/chat')).json())) as {
          threads: unknown[]
        }
        assert({
          given: 'a saved chat opened in the Chat view',
          should: 'display Summary, keep sidebar folded by default, and stay closed (not live)',
          actual: [
            await page.locator('.sky-saved-summary').isVisible(),
            await page.locator('.sky-chat-rail').count(),
            liveThreads.threads.length,
          ],
          expected: [true, 0, 0],
        })

        // Open the sidebar on the saved chat: verify reconciled tags (`my-manual-tag`, `product/launch`, `release-management`; no `ephemeral-pick`).
        await page.getByRole('button', { name: 'Show sidebar', exact: true }).click()
        await rail.waitFor()
        const savedTagTexts = await rail.locator('[data-section="tags"] .mantine-Pill-label').allTextContents()
        assert({
          given: 'final reasoning reconciliation at Save & close',
          should: 'keep manually added tags, include reconciled tags, and drop weak untouched live picks',
          actual: {
            hasManual: savedTagTexts.includes('my-manual-tag'),
            hasReconciled: savedTagTexts.includes('release-management') && savedTagTexts.includes('product/launch'),
            droppedWeak: !savedTagTexts.includes('ephemeral-pick'),
          },
          expected: { hasManual: true, hasReconciled: true, droppedWeak: true },
        })

        // Select text in the Summary card and confirm it survives an unrelated re-render (`RenderedHtml`).
        const summarySelected = await page.locator('.sky-saved-summary-body').evaluate((element) => {
          const items = element.querySelectorAll('li')
          const range = document.createRange()
          range.setStart(items[0]!.firstChild!, 2)
          range.setEnd(items[1]!.firstChild!, 18)
          const selection = window.getSelection()!
          selection.removeAllRanges()
          selection.addRange(range)
          return selection.toString()
        })
        await page.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate')))
        await page.waitForTimeout(100)
        assert({
          given: 'text selected across lines in the saved chat Summary card during unrelated re-renders',
          should: 'preserve the browser text selection',
          actual: await page.evaluate(() => window.getSelection()?.toString()),
          expected: summarySelected,
        })

        // Edit tags directly on the saved chat and verify it writes straight to disk without activating a live thread.
        const savedTagInput = rail.getByRole('textbox', { name: 'Tags' })
        await savedTagInput.fill('post-save-tag')
        await savedTagInput.press('Enter')
        await rail.getByText('post-save-tag', { exact: true }).waitFor()
        const stillClosed = (await page.evaluate(async () => (await fetch('/chat')).json())) as {
          threads: unknown[]
        }
        // Verify saved markdown on disk carries `post-save-tag` and `my-manual-tag`.
        const savedMeta = (await page.evaluate(async () => {
          const url = new URL(window.location.href)
          const [, ymd, , ...rest] = url.pathname.split('/')
          const slug = rest.map(decodeURIComponent).join('/')
          return (await fetch(`/chat/saved?day=${encodeURIComponent(ymd!)}&slug=${encodeURIComponent(slug)}`)).json()
        })) as { path: string }
        savedRelPath = savedMeta.path
        const onDisk = ChatDocument.fromMarkdown(await readTextFile(path.join(notebookDir, savedRelPath)))
        assert({
          given: 'tags edited directly in the saved-chat sidebar',
          should: 'save to YAML frontmatter immediately without creating a live thread',
          actual: [
            stillClosed.threads.length,
            onDisk.tags.has('post-save-tag'),
            onDisk.tags.has('my-manual-tag'),
            !onDisk.tags.has('ephemeral-pick'),
          ],
          expected: [0, true, true, true],
        })

        // Verify `⋯ → Open in Explorer` navigates to `/explorer/...`, and Back returns to the saved chat with its title intact.
        await page.getByRole('button', { name: 'More', exact: true }).last().click()
        await page.getByRole('menuitem', { name: 'Open in Explorer', exact: true }).click()
        await page.waitForURL(`**/explorer/**`)
        await page.goBack()
        await page.waitForURL(`**/${REPLY_TEST_DAY.ymd}/chats/**`)
        await page.waitForFunction((label) => document.title === `sky:chat - ${label}`, title)

        // Browser Back to Today and Forward back to saved chat keeps titles accurate.
        await page.goBack()
        await page.waitForFunction((label) => document.title === label, dayTitle)
        await page.goForward()
        await page.waitForFunction((label) => document.title === `sky:chat - ${label}`, title)

        // Typing into "Continue this chat…" transitions smoothly to a live `/thread/:id` and sends the follow-up right away.
        const continueInput = page.getByRole('textbox', { name: 'Continue this chat…', exact: true })
        await continueInput.fill('Add Sam Rivera to the rollout checklist.')
        await continueInput.press('Enter')
        await page.waitForURL('**/thread/**')
        await page
          .locator('.sky-turn[data-speaker="You"]')
          .getByText('Add Sam Rivera to the rollout checklist.', { exact: true })
          .waitFor()
        await page.waitForFunction(() => document.querySelectorAll('.sky-turn[data-speaker="Sky"]').length === 3)

        assert({
          given: 'the complete live sidebar, enrichment, saved-chat, and continuation flow',
          should: 'produce no browser errors',
          actual: errors,
          expected: [],
        })
      },
    )
  },
)
