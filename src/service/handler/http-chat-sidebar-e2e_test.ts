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
        await rail.getByText('Not reading your notebook for this thread.', { exact: true }).waitFor()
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

test(
  {
    name: 'chat Context tab groups Pinned files in a dedicated card, supports fuzzy pinning, steering, Left Out, and Turn History',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'sky-chat-context-e2e-',
        file: path.join('time', dayFile(REPLY_TEST_DAY)),
        initialMarkdown: '---\nstarted: 08:00\ntz: UTC\n---\n',
        day: true,
        store: true,
        now: new ZonedDateTime({ date: REPLY_TEST_DAY.ymd, time: '10:30', timezone: 'UTC' }),
        files: {
          'projects/open/Atlas/_project/overview.md': '---\nname: Atlas Q4 Renewal\n---\n\nOverview.\n',
          'projects/open/Atlas/Guardrails.md': '---\ntitle: Board Approval Guardrails\n---\n\nGuardrails.\n',
          'people/Jane-Doe.md': '---\nname: Jane Doe\norg: Northwind Labs\n---\n\nEngineering lead.\n',
          'orgs/Northwind-Labs.md': '---\nname: Northwind Labs\n---\n\nPartner.\n',
          'goals/2026.md': '---\ntitle: 2026 Goals\n---\n\nShip Atlas.\n',
        },
        chat: (base) => replyThreadTestHost(base),
      },
      async ({ page, origin, errors }) => {
        await page.setViewportSize({ width: 1440, height: 960 })

        // 1. Pre-turn empty state + pinning via fuzzy notebook search before Turn 1
        await page.goto(`${origin}/thread/ctx-empty`)
        await page.getByRole('button', { name: 'Show sidebar', exact: true }).click()
        const rail = page.locator('.sky-chat-rail')
        await rail.getByRole('tab', { name: /^Context/ }).click()
        await rail.getByText('No notebook files gathered yet', { exact: true }).waitFor()

        await rail.getByRole('button', { name: 'Pin file before starting' }).click()
        const prePicker = rail.getByRole('textbox', { name: 'Search notebook files to pin' })
        await prePicker.fill('Jane')
        await rail.getByRole('option', { name: /Jane Doe/ }).click()
        const prePinnedCard = rail.locator('[data-section="pinned"]')
        await prePinnedCard.getByText('Jane Doe', { exact: true }).waitFor()
        assert({
          given: 'a file pinned before the first message',
          should: 'appear in the pronounced Pinned card and update the Context tab badge',
          actual: [await prePinnedCard.isVisible(), await rail.getByRole('tab', { name: /^Context/ }).textContent()],
          expected: [true, 'Context1'],
        })

        // 2. Active chat with pronounced Pinned card (user pin + core goal), Gathered by Sky, Left Out, and Turn History
        interface MockContextDoc {
          path: string
          tokens: number
          pinned?: true
          userPinned?: true
          cut?: string
          title: string
          kind: string
          subtitle: string
        }
        const state: {
          turn: number
          documents: number
          stats: { kept: number; pruned: number; excluded: number; docTokens: number; budget: number }
          kept: MockContextDoc[]
          cut: MockContextDoc[]
          log: Array<Record<string, unknown>>
        } = {
          turn: 3,
          documents: 4,
          stats: { kept: 3, pruned: 1, excluded: 0, docTokens: 13600, budget: 120000 },
          kept: [
            {
              path: 'projects/open/Atlas/_project/overview.md',
              tokens: 6400,
              pinned: true,
              userPinned: true,
              title: 'Atlas Q4 Renewal',
              kind: 'project',
              subtitle: 'Project',
            },
            {
              path: 'goals/2026.md',
              tokens: 1200,
              pinned: true,
              title: '2026 Goals',
              kind: 'note',
              subtitle: 'Goal',
            },
            {
              path: 'people/Jane-Doe.md',
              tokens: 6000,
              title: 'Jane Doe',
              kind: 'person',
              subtitle: 'Person · Northwind Labs',
            },
          ],
          cut: [
            {
              path: 'orgs/Northwind-Labs.md',
              tokens: 9400,
              cut: 'budget',
              title: 'Northwind Labs',
              kind: 'org',
              subtitle: 'Organization',
            },
          ],
          log: [
            {
              turn: 1,
              when: '10:12',
              kind: 'seed',
              searches: 1,
              queries: ['{ documents(where: { rel: "Atlas" }) { path } }'],
              stats: { kept: 3, pruned: 1, excluded: 0, docTokens: 13600, budget: 120000 },
              found: 4,
              added: [],
              pushedOut: [],
              tools: [],
              errors: [],
            },
            {
              turn: 2,
              when: '10:16',
              kind: 'same',
              searches: 0,
              queries: [],
              stats: { kept: 3, pruned: 1, excluded: 0, docTokens: 13600, budget: 120000, reused: true },
              added: [],
              pushedOut: [],
              tools: [],
              errors: [],
            },
            {
              turn: 3,
              when: '10:19',
              kind: 'same',
              searches: 0,
              queries: [],
              stats: { kept: 3, pruned: 1, excluded: 0, docTokens: 13600, budget: 120000, reused: true },
              added: [],
              pushedOut: [],
              tools: [],
              errors: [],
            },
          ],
        }

        await page.route('**/chat/ctx-active', (route) =>
          route.fulfill({
            json: {
              busy: false,
              documents: state.kept.length,
              turns: [
                { role: 'user', content: 'Summarize Atlas renewal.' },
                { role: 'assistant', content: 'Atlas renewal is on track.' },
              ],
            },
          }),
        )
        await page.route('**/chat/ctx-active/context', async (route) => {
          if (route.request().method() === 'POST') {
            const { action, path: target } = route.request().postDataJSON() as { action: string; path: string }
            if (action === 'pin') {
              const fromCut = state.cut.find((d) => d.path === target)
              const fromKept = state.kept.find((d) => d.path === target)
              if (fromCut) {
                state.cut = state.cut.filter((d) => d.path !== target)
                state.kept = [...state.kept, { ...fromCut, cut: undefined, pinned: true, userPinned: true }]
              } else if (fromKept) {
                state.kept = state.kept.map((d) => (d.path === target ? { ...d, pinned: true, userPinned: true } : d))
              } else {
                state.kept = [
                  ...state.kept,
                  {
                    path: target,
                    tokens: 3800,
                    pinned: true,
                    userPinned: true,
                    title: 'Board Approval Guardrails',
                    kind: 'note',
                    subtitle: 'Project · Atlas',
                  },
                ]
              }
            } else if (action === 'exclude') {
              const doc = state.kept.find((d) => d.path === target)
              if (doc) {
                state.kept = state.kept.filter((d) => d.path !== target)
                state.cut = [{ ...doc, pinned: undefined, userPinned: undefined, cut: 'excluded by you' }, ...state.cut]
              }
            } else if (action === 'release') {
              const fromCut = state.cut.find((d) => d.path === target)
              if (fromCut) {
                state.cut = state.cut.filter((d) => d.path !== target)
                state.kept = [...state.kept, { ...fromCut, cut: undefined }]
              } else {
                state.kept = state.kept.map((d) =>
                  d.path === target ? { ...d, pinned: undefined, userPinned: undefined } : d,
                )
              }
            }
            const docTokens = state.kept.reduce((sum, d) => sum + d.tokens, 0)
            state.stats = { ...state.stats, kept: state.kept.length, docTokens }
            return route.fulfill({ json: state })
          }
          return route.fulfill({ json: state })
        })

        await page.goto(`${origin}/thread/ctx-active`)
        await page.getByRole('button', { name: 'Show sidebar', exact: true }).click()
        await rail.getByRole('tab', { name: /^Context/ }).click()

        const pinnedCard = rail.locator('[data-section="pinned"]')
        const gatheredSec = rail.locator('[data-section="in-context"]')
        await pinnedCard.waitFor()
        await gatheredSec.waitFor()

        assert({
          given: 'an active chat with pinned and gathered context documents',
          should: 'render the pronounced Pinned card with Core divider and Gathered by Sky open by default',
          actual: {
            pinnedHasAtlas: await pinnedCard.getByText('Atlas Q4 Renewal', { exact: true }).isVisible(),
            pinnedHasCoreDivider: await pinnedCard.getByText('Core · always kept', { exact: true }).isVisible(),
            pinnedHasGoal: await pinnedCard.getByText('2026 Goals', { exact: true }).isVisible(),
            gatheredHasJane: await gatheredSec.getByText('Jane Doe', { exact: true }).isVisible(),
            hasBudgetLegend: await rail.locator('.sky-ctx-budget-legend').isVisible(),
          },
          expected: {
            pinnedHasAtlas: true,
            pinnedHasCoreDivider: true,
            pinnedHasGoal: true,
            gatheredHasJane: true,
            hasBudgetLegend: true,
          },
        })

        // Drop Jane Doe from Gathered by Sky -> moves to Left Out and auto-expands Left Out with Dropped by you pill.
        const janeRow = gatheredSec.locator('.sky-ctx-doc-row', { hasText: 'Jane Doe' })
        await janeRow.hover()
        await janeRow.getByRole('button', { name: 'Drop Jane Doe from context' }).click()
        const leftOut = rail.locator('[data-section="left-out"]')
        await leftOut.getByText('Dropped by you', { exact: true }).waitFor()
        await leftOut.getByText('Jane Doe', { exact: true }).waitFor()

        // Pin Guardrails via fuzzy picker inside the Pinned card.
        await pinnedCard.getByRole('button', { name: 'Pin file', exact: true }).click()
        const pickerInput = pinnedCard.getByRole('textbox', { name: 'Search notebook files to pin' })
        await pickerInput.fill('Guardrails')
        await pinnedCard.getByRole('option', { name: /Board Approval Guardrails/ }).click()
        await pinnedCard.getByText('Board Approval Guardrails', { exact: true }).waitFor()

        // Expand Turn History and verify grouped quiet turns + GraphQL queries inside turn 1.
        await rail.locator('[data-section="turn-history"] .sky-ctx-disclosure-btn').click()
        await rail.getByText('Turns 2–3 · No new files read', { exact: true }).waitFor()
        await rail.locator('.sky-tl').getByRole('button', { name: 'GraphQL queries' }).click()
        await rail.locator('.sky-tl .sky-gql-string').getByText('"Atlas"').waitFor()

        assert({
          given: 'Context sidebar pin, drop, picker, and turn history interactions',
          should: 'produce no browser errors',
          actual: errors,
          expected: [],
        })
      },
    )
  },
)
