// Explorer overview, directory browser, note creation, and polished sidebar tree end-to-end tests.

import { readdir } from 'node:fs/promises'
import * as path from 'node:path'
import { assert, test } from '#test'
import { maybeScreenshot, readMarkdownFromDisk, ROOT, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const FIXTURE_FILES: Record<string, string> = {
  'projects/open/Atlas/overview.md':
    '---\ntitle: Atlas Brief\ntags: atlas; planning\n---\n\n# Atlas Brief\n\nOverview.\n',
  'projects/open/Atlas/2026-08-05_101500_Launch-Checklist.md':
    '---\ntitle: Atlas Launch Checklist\ntags: launch\n---\n\n# Atlas Launch Checklist\n\nReady to ship.\n',
  'projects/2026-08-04_090000_Q3-Index.md': '---\ntitle: Q3 Roadmap Index\n---\n\n# Q3 Roadmap Index\n',
  'people/Jane-Doe.md': '---\nname: Jane Doe\nrole: Design Lead\norg: Acme Labs\n---\n\nCollaborator.\n',
  'automations/daily-brief.md': '---\ntitle: Daily Brief\n---\n\n# Daily Brief\n',
  'decisions/2026-08-03_120000_Plaintext-Storage.md':
    '---\ntitle: Adopt Plaintext Storage\ntags: architecture\n---\n\n# Adopt Plaintext Storage\n',
}

test(
  {
    name: 'explorer - root overview, unified folder cards/list, subfolder browsing, new note, and sidebar tree',
    timeout: 45000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: FIXTURE_FILES['projects/open/Atlas/overview.md']!,
        tempPrefix: 'explorer-browse-e2e-',
        file: 'projects/open/Atlas/overview.md',
        files: FIXTURE_FILES,
        store: true,
      },
      async ({ page, origin, file, errors }) => {
        const base = path.resolve(path.dirname(file), '..', '..', '..')
        const shot = (name: string) =>
          maybeScreenshot(page, `${name}.png`, { animations: 'disabled', envVar: 'SKY_EXPLORER_SCREENSHOTS' })

        await page.setViewportSize({ width: 1360, height: 900 })
        await page.goto(`${origin}/explorer`)
        await page.getByRole('heading', { name: 'Explorer', exact: true }).waitFor()
        await page.locator('.sky-exp-folder-card').first().waitFor()
        await shot('explorer-overview-cards')

        // Root overview renders unified Folders (no "System & Data" heading) and Recently Updated.
        const rootTitle = await page.title()
        const folderLabels = await page.locator('.sky-exp-folder-card .sky-exp-folder-name').allTextContents()
        const recentCount = await page.locator('.sky-exp-recent-card').count()
        const hasSystemHeading = (await page.getByRole('heading', { name: /system & data/i }).count()) > 0

        assert({
          given: 'loading /explorer with indexed notebook folders',
          should: 'show Explorer title, recently updated notes, and one unified folder grid',
          actual: {
            rootTitle,
            hasAutomations: folderLabels.includes('Automations'),
            hasProjects: folderLabels.includes('Projects'),
            hasPeople: folderLabels.includes('People'),
            hasRecent: recentCount > 0,
            hasSystemHeading,
          },
          expected: {
            rootTitle: 'sky · Explorer',
            hasAutomations: true,
            hasProjects: true,
            hasPeople: true,
            hasRecent: true,
            hasSystemHeading: false,
          },
        })

        // Switch Cards → List and verify filter narrows folders live.
        await page.getByRole('button', { name: 'List', exact: true }).click()
        await page.locator('.sky-exp-list').waitFor()
        await shot('explorer-overview-list')
        await page.getByRole('textbox', { name: 'Filter folders and recent notes' }).fill('people')
        const filteredFolders = await page.locator('.sky-exp-list .sky-dir-row').allTextContents()
        await page.getByRole('button', { name: 'Clear filter', exact: true }).click()
        await page.getByRole('button', { name: 'Cards', exact: true }).click()

        assert({
          given: 'filtering the root overview by "people" in List view',
          should: 'show only matching folders',
          actual: filteredFolders,
          expected: ['People'],
        })

        // Open Projects → open → Atlas via folder cards/rows and verify titles + raw filenames.
        await page.locator('.sky-exp-folder-card', { hasText: 'Projects' }).click()
        await page.getByRole('heading', { name: 'Projects', exact: true }).waitFor()
        const projectsTitle = await page.title()

        await page.locator('.sky-dir-row', { hasText: 'open' }).click()
        await page.getByRole('heading', { name: 'open', exact: true }).waitFor()
        await page.locator('.sky-dir-row', { hasText: 'Atlas' }).click()
        await page.getByRole('heading', { name: 'Atlas', exact: true }).waitFor()
        await shot('explorer-folder-atlas')

        const atlasLinks = await page.locator('.sky-dir .sky-dir-row').allTextContents()
        const rawFilenames = await page.locator('.sky-exp-filename').allTextContents()
        const sidebarActive = await page.locator('.sky-tree-row[data-active="true"] .sky-tree-name').textContent()

        assert({
          given: 'navigating into projects/open/Atlas',
          should: 'update tab title, display frontmatter titles with raw filenames, and highlight Atlas in the tree',
          actual: {
            projectsTitle,
            atlasTitle: await page.title(),
            atlasLinks,
            hasLaunchFilename: rawFilenames.includes('2026-08-05_101500_Launch-Checklist.md'),
            sidebarActive,
          },
          expected: {
            projectsTitle: 'sky · Projects',
            atlasTitle: 'sky · Atlas',
            atlasLinks: ['Atlas Brief', 'Atlas Launch Checklist'],
            hasLaunchFilename: true,
            sidebarActive: 'Atlas',
          },
        })

        // Create a new note from the folder's New note modal and verify it opens in edit mode.
        await page.getByRole('button', { name: 'New note', exact: true }).click()
        await page.getByRole('textbox', { name: 'Title' }).fill('Widget V2 Sync')
        const created = page.waitForResponse(
          (res) => res.url().endsWith('/explorer/_api/create') && res.request().method() === 'POST',
        )
        await page.getByRole('button', { name: 'Create note', exact: true }).click()
        await created
        await page.locator(ROOT).waitFor()
        const atlasFiles = await readdir(path.join(base, 'projects', 'open', 'Atlas'))
        const createdFile = atlasFiles.find((name) => name.endsWith('_Widget-V2-Sync.md'))

        assert({
          given: 'creating a new note from the folder header modal',
          should: 'create a timestamped markdown file on disk and open it in the editor',
          actual: {
            createdExists: Boolean(createdFile),
            inEditUrl: page.url().includes('?edit'),
            inAtlasPath: new URL(page.url()).pathname.startsWith('/explorer/projects/open/Atlas/'),
          },
          expected: {
            createdExists: true,
            inEditUrl: true,
            inAtlasPath: true,
          },
        })

        // Sidebar tree: filter tree, click a folder directly, and Collapse all.
        await page.getByRole('textbox', { name: 'Filter folder tree' }).fill('decisions')
        const treeFiltered = await page.locator('.sky-tree-row[data-kind="dir"] .sky-tree-name').allTextContents()
        await page.getByRole('button', { name: 'Clear tree filter', exact: true }).click()
        await page.locator('.sky-tree-link', { hasText: 'decisions' }).click()
        await page.getByRole('heading', { name: 'Decisions', exact: true }).waitFor()
        await page.getByRole('button', { name: 'Collapse all folders', exact: true }).click()
        const openAfterCollapse = await page.locator('.sky-tree-row[data-open="true"]').count()

        assert({
          given: 'filtering the tree, clicking a folder link, and clicking Collapse all',
          should: 'narrow the tree, navigate to Decisions, and collapse every expanded branch',
          actual: { treeFiltered, openAfterCollapse, url: new URL(page.url()).pathname },
          expected: { treeFiltered: ['decisions'], openAfterCollapse: 0, url: '/explorer/decisions' },
        })

        // Narrow phone viewport: sidebar hides cleanly and overview stays usable without horizontal overflow.
        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto(`${origin}/explorer`)
        await page.getByRole('heading', { name: 'Explorer', exact: true }).waitFor()
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        )

        assert({
          given: 'viewing /explorer on a 390px phone viewport',
          should: 'render without horizontal overflow or browser errors',
          actual: { overflow, errors },
          expected: { overflow: false, errors: [] },
        })
      },
    )
  },
)

test(
  {
    name: 'explorer - clicking task checkboxes in read mode saves straight to disk and reverts on failure',
    timeout: 45000,
  },
  async (t) => {
    const checklistPath = 'projects/open/Atlas/checklist.md'
    const initial = [
      '---',
      'title: Launch Checklist',
      '---',
      '',
      '# Launch Checklist',
      '',
      '- [ ] Confirm rollout plan',
      '- [x] Notify Jane Doe',
      '  - [ ] Share timeline',
      '',
      '```md',
      '- [ ] Example inside fence',
      '```',
      '',
    ].join('\n')

    await runWysiwygE2e(
      t,
      {
        initialMarkdown: initial,
        tempPrefix: 'explorer-checkbox-e2e-',
        file: checklistPath,
        store: true,
      },
      async ({ page, origin, file, errors }) => {
        await page.setViewportSize({ width: 1360, height: 900 })
        await page.goto(`${origin}/explorer/${checklistPath}`)

        const first = page.getByRole('checkbox', { name: 'Confirm rollout plan', exact: true })
        const second = page.getByRole('checkbox', { name: 'Notify Jane Doe', exact: true })
        const nested = page.getByRole('checkbox', { name: 'Share timeline', exact: true })
        await first.waitFor()

        // Click two boxes back-to-back in read mode; saves serialize and persist both toggles.
        let putCount = 0
        const twoSaves = new Promise<void>((resolve) => {
          page.on('response', (res) => {
            if (res.url().includes('/docs/_api/content/') && res.request().method() === 'PUT' && res.ok()) {
              putCount += 1
              if (putCount === 2) resolve()
            }
          })
        })
        await first.click()
        await nested.click()
        await twoSaves

        const savedAfterTwo = await readMarkdownFromDisk(file)

        // Reload and verify checked state matches disk, then uncheck the second item.
        await page.reload()
        await first.waitFor()
        const afterReload = [await first.isChecked(), await second.isChecked(), await nested.isChecked()]

        const uncheckSave = page.waitForResponse(
          (res) => res.url().includes('/docs/_api/content/') && res.request().method() === 'PUT' && res.ok(),
        )
        await second.click()
        await uncheckSave
        const savedAfterUncheck = await readMarkdownFromDisk(file)
        const errorsBeforeRefusal = [...errors]

        // A failed PUT reverts the checkbox and explains why in the header status.
        await page.route('**/docs/_api/content/**', (route) => {
          if (route.request().method() === 'PUT') {
            return route.fulfill({
              status: 403,
              json: { message: 'The owner notebook is read-only. No changes were saved.' },
            })
          }
          return route.continue()
        })
        await second.click()
        await page.getByText('The owner notebook is read-only. No changes were saved.').waitFor()
        const revertedChecked = await second.isChecked()
        await page.unroute('**/docs/_api/content/**')

        const expectedTwo = initial
          .replace('- [ ] Confirm rollout plan', '- [x] Confirm rollout plan')
          .replace('  - [ ] Share timeline', '  - [x] Share timeline')
        const expectedUnchecked = expectedTwo.replace('- [x] Notify Jane Doe', '- [ ] Notify Jane Doe')

        assert({
          given:
            'a markdown checklist opened in read mode, toggled rapidly, reloaded, and tested against a 403 refusal',
          should:
            'persist every toggle cleanly without touching code fences, survive reload, and revert with a clear message on failure',
          actual: {
            savedAfterTwo,
            afterReload,
            savedAfterUncheck,
            revertedChecked,
            errorsBeforeRefusal,
          },
          expected: {
            savedAfterTwo: expectedTwo,
            afterReload: [true, true, true],
            savedAfterUncheck: expectedUnchecked,
            revertedChecked: false,
            errorsBeforeRefusal: [],
          },
        })
      },
    )
  },
)
