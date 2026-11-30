// The front matter as an identity line under the title and a rail beside the document: typed
// rows in both views, chips with completion from the notebook, what links here, the outline, the
// raw YAML behind a switch; every change one undo step on the document.

import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { newPersonMarkdown } from '#commands/all/person/lib/create.ts'
import { exists } from '#shared/fs/mod.ts'
import dayAttachmentsDir from '#shared/nbfs/dayAttachmentsDir.ts'
import dayDir from '#shared/nbfs/dayDir.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { PlainDate, ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import {
  modShortcut,
  openEditor,
  placeCaret,
  readMarkdownFromDisk,
  runWysiwygE2e,
  waitForAutosave,
  waitForSettle,
} from './httpWysiwygE2eTestHelpers.ts'

const FRONT = `---
when: 2026-08-05 10:15 - 11:25
who: Jane Doe
medium: meeting
tags: atlas; planning
rel:
  - Jane Doe
attachments:
  - { file: "report.pdf" }
---
`
const DOC = `${FRONT}\n# Atlas sync\n\nHello\n\n## Decisions\n\nLaunch in September.\n`
const DAY = new PlainDate('2026-08-05')
const DAY_DOC = path.posix.join('time', dayDir(DAY), 'meeting_atlas-sync.md')
const PEOPLE = {
  'people/Jane-Doe.md': '---\nname: Jane Doe\norg: Acme\ntitle: Head of Ops\n---\n\nRuns operations.\n',
  'people/Jamal-Reyes.md':
    '---\nname: Jamal Reyes\norg: Atlas\ntitle: Head of Product Partnerships and Customer Strategy\n---\n',
}

test(
  { name: 'rail — a document reads with its identity under the title and the rest in the rail', timeout: 40000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      { initialMarkdown: DOC, tempPrefix: 'wysiwyg-rail-read-', files: PEOPLE, store: true },
      async ({ page, origin, errors }) => {
        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(`${origin}/explorer/notes/preview.md`)
        await page.waitForSelector('.sky-identity[data-readonly]')
        await page.waitForSelector('.sky-identity .sky-prop[data-key="who"] a.sky-prop-chip.link')
        await page.waitForSelector('.sky-rail .sky-rail-sec[data-section="outline"] li')
        const identity = await page.evaluate(() =>
          [...document.querySelectorAll('.sky-identity .sky-prop')].map((row) => row.getAttribute('data-key')),
        )
        const sections = await page.evaluate(() =>
          [...document.querySelectorAll('.sky-rail .sky-rail-sec')].map((section) =>
            section.getAttribute('data-section'),
          ),
        )
        const railRows = await page.evaluate(() =>
          [...document.querySelectorAll('.sky-rail .sky-prop')].map((row) => row.getAttribute('data-key')),
        )
        const who = await page.getAttribute('.sky-identity .sky-prop[data-key="who"] a.sky-prop-chip.link', 'href')
        const file = await page.getAttribute('.sky-rail .sky-prop[data-key="attachments"] a.sky-prop-chip.file', 'href')
        const hint = await page.textContent('.sky-identity .sky-prop[data-key="when"] .sky-prop-hint')
        const outline = await page.evaluate(() =>
          [...document.querySelectorAll('.sky-rail .sky-outline li')].map((li) => [
            li.className,
            li.textContent?.trim(),
          ]),
        )
        const inlinePanel = await page.evaluate(
          () => document.querySelector('.sky-props, details.sky-doc-meta') !== null,
        )
        await page.click('.sky-rail .sky-props-faces button[data-face="yaml"]')
        const yaml = await page.textContent('.sky-rail pre.sky-props-yaml')
        assert({
          given: 'a day capture opened to read on a wide screen, with a person the notebook knows',
          should:
            'put when/who/medium under the title, tags/links/files/document in the rail with the outline, link the person and the file, read the range, and keep the YAML behind the switch',
          actual: [
            identity,
            sections,
            railRows,
            who,
            file,
            hint,
            outline,
            inlinePanel,
            yaml?.includes('who: Jane Doe'),
            errors,
          ],
          expected: [
            ['when', 'who', 'medium'],
            ['tags', 'links', 'files', 'outline', 'document'],
            ['tags', 'rel', 'attachments', 'path'],
            '/explorer/people/Jane-Doe.md',
            '/docs/_api/file/notes/report.pdf',
            'Wed · 1 h 10 min',
            [
              ['l1 on', 'Atlas sync'],
              ['l2', 'Decisions'],
            ],
            false,
            true,
            [],
          ],
        })
      },
    )
  },
)

test(
  { name: 'rail — Slack recipients open the channel and only names offer to add a person', timeout: 40000 },
  async (t) => {
    const channelHref = 'https://atlas.enterprise.slack.com/archives/C12345678'
    const messageHref = `${channelHref}/p1739447467000000?thread_ts=1739447400.000000&cid=C12345678`
    const doc = `---\nfrom: Jane Doe\nto: ["#atlas-planning", Sam Rivera]\nmedium: Slack\nlink: ${messageHref}\nsummary: Atlas planning\n---\n\n# Atlas planning\n`
    await runWysiwygE2e(
      t,
      { initialMarkdown: doc, tempPrefix: 'wysiwyg-rail-slack-', files: PEOPLE, store: true },
      async ({ page, origin, file, errors }) => {
        const resolvedNames: string[] = []
        await page.route('**/docs/_api/resolve', (route) => {
          resolvedNames.push(...(route.request().postDataJSON() as { names: string[] }).names)
          return route.continue()
        })
        await page.context().route(channelHref, (route) => route.fulfill({ body: 'Atlas channel' }))
        await page.goto(`${origin}/explorer/notes/preview.md`)
        const to = page.locator('.sky-identity [data-key="to"]')
        const channel = to.getByRole('link', { name: '#atlas-planning', exact: true })
        const recipient = to.getByRole('button', { name: 'Add Sam Rivera to People', exact: true })
        await recipient.waitFor()
        const documentTitle = await page.title()
        const offeredWhileReading = await to.locator('.sky-prop-chip-add').count()
        const from = await page.locator('.sky-identity [data-key="from"]').getByRole('link').getAttribute('href')
        const messageLink = await page.locator('.sky-identity [data-key="link"] a').getAttribute('href')
        const openChannel = async (activate: () => Promise<void>) => {
          const popup = page.waitForEvent('popup')
          await activate()
          const opened = await popup
          await opened.waitForURL(channelHref)
          await opened.close()
        }
        await openChannel(() => channel.click())

        await page.getByRole('button', { name: 'Edit', exact: true }).click()
        await page.locator('.sky-identity:not([data-readonly])').waitFor()
        await recipient.waitFor()
        await openChannel(() => channel.press('Enter'))
        assert({
          given: 'a Slack capture with a channel, a message permalink, and person names',
          should: 'open the channel in a new tab, keep the message link and person actions, and preserve the capture',
          actual: {
            documentTitle,
            from,
            messageLink,
            addActions: [offeredWhileReading, await to.locator('.sky-prop-chip-add').count()],
            resolvedNames: [...new Set(resolvedNames)].toSorted(),
            markdown: await readMarkdownFromDisk(file),
            errors,
          },
          expected: {
            documentTitle: 'sky · Atlas planning',
            from: '/explorer/people/Jane-Doe.md',
            messageLink: messageHref,
            addActions: [1, 1],
            resolvedNames: ['Jane Doe', 'Sam Rivera'],
            markdown: doc,
            errors: [],
          },
        })
      },
    )
  },
)

test({ name: 'rail — linked from lists the captures that name a person, newest first', timeout: 40000 }, async (t) => {
  await runWysiwygE2e(
    t,
    { initialMarkdown: DOC, tempPrefix: 'wysiwyg-rail-back-', file: 'library/preview.md', files: PEOPLE, store: true },
    async ({ page, origin, errors }) => {
      await page.setViewportSize({ width: 1400, height: 900 })
      await page.goto(`${origin}/explorer/people/Jane-Doe.md`)
      await page.waitForSelector('.sky-rail .sky-rail-sec[data-section="linked-from"] a.sky-backlink')
      const backlinks = await page.evaluate(() =>
        [...document.querySelectorAll('.sky-rail a.sky-backlink')].map((a) => [
          a.getAttribute('href'),
          a.querySelector('.sky-backlink-label')?.textContent,
        ]),
      )
      const identity = await page.evaluate(() =>
        [...document.querySelectorAll('.sky-identity .sky-prop')].map((row) => row.getAttribute('data-key')),
      )
      assert({
        given: "a person's page, named in a capture's who and rel",
        should: 'list the capture under Linked from, with name, org and title on the identity line',
        actual: [backlinks, identity, errors],
        expected: [[['/explorer/library/preview.md', 'preview']], ['name', 'org', 'title'], []],
      })
    },
  )
})

test({ name: 'rail — add the first tag to a plain day file', timeout: 40000 }, async (t) => {
  const markdown = '# Sample day\n\nReview the Atlas plan.\n'
  await runWysiwygE2e(
    t,
    {
      initialMarkdown: markdown,
      tempPrefix: 'wysiwyg-rail-first-tag-',
      file: path.posix.join('time', dayDir(DAY), 'day.md'),
      store: true,
    },
    async ({ page, origin, file, relativePath, errors }) => {
      await page.setViewportSize({ width: 1400, height: 900 })
      await openEditor(page, origin, relativePath)
      const tags = page.locator('.sky-rail [data-section="tags"]')
      const input = tags.getByLabel('Tags', { exact: true })
      await input.fill('Planning', { timeout: 5000 })
      const saved = page.waitForResponse(
        (response) =>
          response.url().endsWith(`/docs/_api/content/${relativePath}`) && response.request().method() === 'PUT',
      )
      await input.press('Enter')
      const keptFocus = await input.evaluate((field) => document.activeElement === field)
      await saved
      await page.getByRole('button', { name: 'Done', exact: true }).click()
      const tag = tags.getByText('Planning', { exact: true })
      await tag.waitFor()
      assert({
        given: 'a plain day file with no front matter, edited in Explorer',
        should: 'save the first tag in front matter, keep the tag field focused, and show the tag when reading',
        actual: [await readMarkdownFromDisk(file), keptFocus, await page.title(), errors],
        expected: [`---\ntags: Planning\n---\n\n${markdown}`, true, 'sky · day', []],
      })

      const directory = path.posix.dirname(relativePath)
      const folderTitle = `sky · ${path.posix.basename(directory).replaceAll('-', ' ')}`
      const listing = page.locator('.sky-dir').getByRole('link', { name: 'day', exact: true })
      await page.locator(`.sky-crumb[href="/explorer/${directory}"]`).click()
      await listing.waitFor()
      const directoryTitle = await page.title()
      await page.goBack()
      await tag.waitFor()
      const dayTitle = await page.title()
      await page.goForward()
      await listing.waitFor()
      assert({
        given: 'navigation to the containing folder, then browser back and forward',
        should: 'show the saved tag on return and name the current view in the tab',
        actual: [directoryTitle, dayTitle, await page.title(), errors],
        expected: [folderTitle, 'sky · day', folderTitle, []],
      })
    },
  )
})

test(
  {
    name: 'rail — chips complete from the notebook in both places, write the shapes, and undo as one step',
    timeout: 40000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      { initialMarkdown: DOC, tempPrefix: 'wysiwyg-rail-edit-', files: PEOPLE, store: true },
      async ({ page, origin, file, errors }) => {
        await page.setViewportSize({ width: 1400, height: 900 })
        await openEditor(page, origin)
        await page.waitForSelector('.sky-identity:not([data-readonly])')
        const hiddenBlock = await page.evaluate(() => document.querySelector('.sky-wysiwyg pre.frontmatter') === null)
        await page.click('.sky-identity .sky-prop[data-key="who"] input')
        await page.keyboard.type('jam')
        await page.getByRole('option', { name: /Jamal Reyes/ }).waitFor()
        const optionHeight = await page.evaluate(
          () => document.querySelector('[role="option"]')?.getBoundingClientRect().height ?? 0,
        )
        await page.keyboard.press('Enter')
        await waitForAutosave(page)
        const withPerson = await readMarkdownFromDisk(file)
        await page.click('.sky-rail .sky-prop[data-key="tags"] input')
        await page.keyboard.type('q3')
        await page.keyboard.press('Enter')
        await waitForAutosave(page)
        const withTag = await readMarkdownFromDisk(file)
        await placeCaret(page, '.sky-wysiwyg h1', 0)
        await page.keyboard.press('ArrowUp')
        const upIntoIdentity = await page.evaluate(() => document.activeElement?.closest('.sky-identity') !== null)
        await placeCaret(page, '.sky-wysiwyg h1', 0)
        await page.keyboard.press('Backspace')
        await page.keyboard.press(modShortcut('z'))
        await waitForSettle(page)
        await waitForAutosave(page)
        const undone = await readMarkdownFromDisk(file)
        assert({
          given:
            'a person picked on the identity line, a tag typed in the rail, Up from the start of the body, Backspace there and one undo',
          should:
            'write people on one line and tags on one, take Up into the identity line, leave the body alone, and undo the tag',
          actual: [hiddenBlock, optionHeight <= 64, upIntoIdentity, withPerson, withTag, undone, errors],
          expected: [
            true,
            true,
            true,
            DOC.replace('who: Jane Doe', 'who: Jane Doe, Jamal Reyes'),
            DOC.replace('who: Jane Doe', 'who: Jane Doe, Jamal Reyes').replace(
              'tags: atlas; planning',
              'tags: atlas; planning; q3',
            ),
            DOC.replace('who: Jane Doe', 'who: Jane Doe, Jamal Reyes'),
            [],
          ],
        })
      },
    )
  },
)

test(
  {
    name: 'rail — a name with no profile is added to People in one press, reading or editing',
    timeout: 40000,
  },
  async (t) => {
    const doc = DOC.replace('who: Jane Doe', 'who: Jane Doe, Priya Nair, Sam Rivera, sam@example.com')
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: doc,
        tempPrefix: 'wysiwyg-rail-add-person-',
        files: PEOPLE,
        store: true,
        people: true,
        now: new ZonedDateTime('2026-08-05 12:00', 'America/Chicago'),
      },
      async ({ page, origin, file, errors }) => {
        const notebook = path.dirname(path.dirname(file))
        const shots = env.get('SKY_EXPLORER_SCREENSHOTS')
        const shot = async (name: string) => {
          if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' })
        }
        const who = '.sky-identity .sky-prop[data-key="who"]'
        const added = () =>
          page.waitForResponse(
            (response) => response.url().endsWith('/people/_api/profile') && response.request().method() === 'POST',
          )
        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(`${origin}/explorer/notes/preview.md`)
        await page.waitForSelector(`${who} .sky-prop-chip.new`)
        const offered = await page
          .locator(`${who} .sky-prop-chip-add`)
          .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))
        await shot('add-person-reading')
        const first = added()
        await page.getByRole('button', { name: 'Add Priya Nair to People', exact: true }).click()
        await first
        await page.locator(`${who} a.sky-prop-chip.link`, { hasText: 'Priya Nair' }).waitFor()
        await shot('add-person-reading-added')
        const reading = {
          href: await page.locator(`${who} a.sky-prop-chip.link`, { hasText: 'Priya Nair' }).getAttribute('href'),
          stillOffered: await page.locator(`${who} .sky-prop-chip-add`).count(),
          file: await readMarkdownFromDisk(path.join(notebook, 'people/2026/pr/Priya-Nair.md')),
        }

        await openEditor(page, origin)
        await page.waitForSelector('.sky-identity:not([data-readonly])')
        const pill = page.locator(`${who} .mantine-Pill-root`, { hasText: 'Sam Rivera' })
        await pill.locator('.sky-prop-chip-add').waitFor()
        const marks = () =>
          page
            .locator(`${who} .mantine-Pill-root`)
            .evaluateAll((pills) => pills.map((pill) => pill.textContent?.replace('Add', '').trim()))
        const before = await marks()
        await shot('add-person-editing')
        // The first press meets a service that cannot save yet; the second one goes through.
        await page.route('**/people/_api/profile', (route) =>
          route.fulfill({ status: 503, json: { message: 'Your notebook is still loading. Try again in a moment.' } }),
        )
        await page.getByRole('button', { name: 'Add Sam Rivera to People', exact: true }).click()
        const refused = await page.locator(`${who} .sky-prop-problem`).textContent()
        await shot('add-person-editing-refused')
        await page.unroute('**/people/_api/profile')
        const second = added()
        await page.getByRole('button', { name: 'Add Sam Rivera to People', exact: true }).click()
        await second
        await pill.locator('.sky-prop-chip-add').waitFor({ state: 'detached' })
        await shot('add-person-editing-added')
        await waitForAutosave(page)

        assert({
          given:
            'two names with no profile and an address in who, one added while reading and one while editing after a refused press',
          should:
            'offer the names and not the address, make each person as person:new does, point the chip at the new file, say why a refused press added no one, and leave the document as it was',
          actual: {
            offered,
            reading,
            before,
            refused,
            problems: await page.locator(`${who} .sky-prop-problem`).count(),
            after: await marks(),
            sam: await readMarkdownFromDisk(path.join(notebook, 'people/2026/sa/Sam-Rivera.md')),
            doc: await readMarkdownFromDisk(file),
            errors,
          },
          expected: {
            offered: ['Add Priya Nair to People', 'Add Sam Rivera to People'],
            reading: {
              href: '/explorer/people/2026/pr/Priya-Nair.md',
              stillOffered: 1,
              file: newPersonMarkdown({ name: 'Priya Nair', met: '2026-08-05', created: '2026-08-05' }),
            },
            before: ['◉Jane Doe', '◉Priya Nair', '?Sam Rivera', '?sam@example.com'],
            refused: 'Sam Rivera was not added. Your notebook is still loading. Try again in a moment.',
            problems: 0,
            after: ['◉Jane Doe', '◉Priya Nair', '◉Sam Rivera', '?sam@example.com'],
            sam: newPersonMarkdown({ name: 'Sam Rivera', met: '2026-08-05', created: '2026-08-05' }),
            doc,
            // The browser's own line for the refused press; nothing else went wrong
            errors: [
              'console: Failed to load resource: the server responded with a status of 503 (Service Unavailable)',
            ],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'rail — a name with no profile offers who it likely means, and takes the pick reading or editing',
    timeout: 40000,
  },
  async (t) => {
    const doc = DOC.replace('who: Jane Doe', 'who: Jamal, Priya Nair\nfrom: Jnae Doe')
    await runWysiwygE2e(
      t,
      { initialMarkdown: doc, tempPrefix: 'wysiwyg-rail-did-you-mean-', files: PEOPLE, store: true },
      async ({ page, origin, file, errors }) => {
        const shots = env.get('SKY_EXPLORER_SCREENSHOTS')
        const shot = async (name: string) => {
          if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' })
        }
        const who = '.sky-identity .sky-prop[data-key="who"]'
        const from = '.sky-identity .sky-prop[data-key="from"]'
        const lines = () =>
          page.locator('.sky-identity .sky-prop-meant').evaluateAll((ps) => ps.map((p) => p.textContent))
        await page.setViewportSize({ width: 1400, height: 900 })
        await page.goto(`${origin}/explorer/notes/preview.md`)
        await page.locator(`${from} .sky-prop-meant`).waitFor()
        await page.locator(`${who} .sky-prop-meant`).waitFor()
        const reading = {
          lines: await lines(),
          added: await page
            .locator(`${who} .sky-prop-chip-add`)
            .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label'))),
        }
        await shot('did-you-mean-reading')
        const saved = page.waitForResponse(
          (response) => response.url().includes('/docs/_api/content/') && response.request().method() === 'PUT',
        )
        await page.getByRole('button', { name: 'Change Jamal to Jamal Reyes', exact: true }).click()
        await saved
        await page.locator(`${who} a.sky-prop-chip.link`, { hasText: 'Jamal Reyes' }).waitFor()
        await shot('did-you-mean-reading-taken')
        const taken = {
          href: await page.locator(`${who} a.sky-prop-chip.link`, { hasText: 'Jamal Reyes' }).getAttribute('href'),
          lines: await lines(),
          doc: await readMarkdownFromDisk(file),
        }

        await openEditor(page, origin)
        await page.waitForSelector('.sky-identity:not([data-readonly])')
        await page.locator(`${from} .sky-prop-meant`).waitFor()
        await shot('did-you-mean-editing')
        await page.getByRole('button', { name: 'Change Jnae Doe to Jane Doe', exact: true }).click()
        await page.locator(`${from} .mantine-Pill-root`, { hasText: 'Jane Doe' }).waitFor()
        await waitForAutosave(page)

        assert({
          given:
            'a first name one person has and a misspelled full name, with no profile under either, picked once reading and once editing',
          should:
            'offer the person each likely means with their org beside Add, write the pick into the file from either view, and link the chip',
          actual: { reading, taken, editing: await lines(), doc: await readMarkdownFromDisk(file), errors },
          expected: {
            reading: {
              lines: ['Jamal: did you mean Jamal Reyes (Atlas)?', 'Did you mean Jane Doe (Acme)?'],
              added: ['Add Jamal to People', 'Add Priya Nair to People'],
            },
            taken: {
              href: '/explorer/people/Jamal-Reyes.md',
              lines: ['Did you mean Jane Doe (Acme)?'],
              doc: doc.replace('who: Jamal,', 'who: Jamal Reyes,'),
            },
            editing: [],
            doc: doc.replace('who: Jamal,', 'who: Jamal Reyes,').replace('from: Jnae Doe', 'from: Jane Doe'),
            errors: [],
          },
        })
      },
    )
  },
)

test({ name: 'rail — Links offers the open projects and saves a working link', timeout: 40000 }, async (t) => {
  const projectPath = 'projects/open/Widget-V2/_project/overview.md'
  await runWysiwygE2e(
    t,
    {
      initialMarkdown: DOC,
      tempPrefix: 'wysiwyg-rail-project-',
      files: {
        ...PEOPLE,
        [projectPath]: '---\nname: Team Survey\nstatus: open\n---\n',
        'projects/completed/2025/Atlas/_project/overview.md': '---\nname: Atlas\nstatus: completed\n---\n',
        'projects/hold/Held-Atlas/_project/overview.md': '---\nname: Held Atlas\nstatus: hold\n---\n',
        'projects/open/.Hidden-Atlas/_project/overview.md': '---\nname: Hidden Atlas\nstatus: open\n---\n',
      },
      store: true,
    },
    async ({ page, origin, file, errors }) => {
      await page.setViewportSize({ width: 1400, height: 900 })
      await openEditor(page, origin)
      await page.getByRole('button', { name: '+ Add link', exact: true }).click()
      await page.getByRole('checkbox', { name: 'Include Projects', exact: true }).check()
      const choice = page.getByRole('checkbox', { name: 'Select Widget-V2', exact: true })
      await choice.waitFor()
      const offered = await page.locator('.sky-link-title').allTextContents()
      await page.getByLabel('Search notebook links').fill('widget')
      await choice.check()
      await page.getByRole('button', { name: 'Add 1 link', exact: true }).click()
      await waitForAutosave(page)
      const saved = await readMarkdownFromDisk(file)
      await page.goto(`${origin}/explorer/notes/preview.md`)
      const link = page.locator('.sky-rail .sky-prop[data-key="rel"] a').filter({ hasText: 'Widget-V2' })
      await link.waitFor()
      assert({
        given: 'the Links picker showing projects, then a partial project name searched and its record added',
        should: 'offer only the visible open folder, save projects/Folder, and link to its overview after reload',
        actual: [offered, saved, await link.getAttribute('href'), errors],
        expected: [
          ['Widget-V2'],
          DOC.replace('  - Jane Doe\n', '  - Jane Doe\n  - projects/Widget-V2\n'),
          `/explorer/${projectPath}`,
          [],
        ],
      })
    },
  )
})

test({ name: 'rail — a web address saved in Links opens that page under its title', timeout: 40000 }, async (t) => {
  const address = 'https://docs.example.com/document/d/abc_DEF-123/edit?x=1'
  await runWysiwygE2e(
    t,
    {
      initialMarkdown: DOC.replace('  - Jane Doe\n', `  - Jane Doe\n  - "[Atlas plan (Google Docs)](${address})"\n`),
      tempPrefix: 'wysiwyg-rail-web-link-',
      files: PEOPLE,
      store: true,
    },
    async ({ page, origin, errors }) => {
      await page.setViewportSize({ width: 1400, height: 900 })
      await page.goto(`${origin}/explorer/notes/preview.md`)
      const links = page.locator('.sky-rail .sky-prop[data-key="rel"] .sky-linked-label a')
      await links.filter({ hasText: 'Jane Doe' }).waitFor()
      const web = links.filter({ hasText: 'Atlas plan' })
      assert({
        given: 'a document whose links hold a person and a titled web address',
        should: 'name the address by its title and open the page in a new tab',
        actual: [
          await links.allTextContents(),
          await web.getAttribute('href'),
          await web.getAttribute('target'),
          errors,
        ],
        expected: [['Jane Doe', 'Atlas plan (Google Docs)'], address, '_blank', []],
      })
    },
  )
})

test(
  { name: 'rail — add a property, pick a value, remove a key, and edit the YAML face', timeout: 40000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      { initialMarkdown: DOC, tempPrefix: 'wysiwyg-rail-keys-', files: PEOPLE, store: true },
      async ({ page, origin, file, errors }) => {
        await page.setViewportSize({ width: 1400, height: 900 })
        await openEditor(page, origin)
        await page.waitForSelector('.sky-rail:not([data-readonly])')
        await page.click('.sky-rail .sky-props-add input')
        await page.keyboard.type('where')
        await page.keyboard.press('Enter')
        await page.waitForSelector('.sky-identity .sky-prop[data-key="where"] input')
        await page.keyboard.type('Lisbon')
        await page.keyboard.press('Enter')
        await waitForAutosave(page)
        const added = await readMarkdownFromDisk(file)
        await page.click('.sky-identity button[aria-label="Remove medium"]')
        await waitForAutosave(page)
        const removed = await readMarkdownFromDisk(file)
        await page.click('.sky-rail .sky-props-faces button[data-face="yaml"]')
        const textarea = page.locator('.sky-rail .sky-props-yaml-input textarea')
        await textarea.fill(`${await textarea.inputValue()}\nsummary: Quick sync`)
        await page.click('.sky-rail .sky-props-faces button[data-face="properties"]')
        await waitForAutosave(page)
        const yamlEdited = await readMarkdownFromDisk(file)
        const summaryHome = await page.evaluate(
          () => document.querySelector('.sky-identity-below .sky-prop[data-key="summary"]') !== null,
        )
        assert({
          given:
            'a property added from the rail and filled on the identity line, a key removed, and a line typed into the YAML face',
          should:
            'append the key, drop the key, take the line as written, and show the summary under the identity line',
          actual: [added, removed, yamlEdited, summaryHome, errors],
          expected: [
            DOC.replace('  - { file: "report.pdf" }\n', '  - { file: "report.pdf" }\nwhere: Lisbon\n'),
            DOC.replace('medium: meeting\n', '').replace(
              '  - { file: "report.pdf" }\n',
              '  - { file: "report.pdf" }\nwhere: Lisbon\n',
            ),
            DOC.replace('medium: meeting\n', '').replace(
              '  - { file: "report.pdf" }\n',
              '  - { file: "report.pdf" }\nwhere: Lisbon\nsummary: Quick sync\n',
            ),
            true,
            [],
          ],
        })
      },
    )
  },
)

test(
  {
    name: 'rail — narrow screens get the rail as an overlay from the chevron; a phone never scrolls sideways',
    timeout: 40000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      { initialMarkdown: DOC, tempPrefix: 'wysiwyg-rail-narrow-', files: PEOPLE, store: true },
      async ({ page, origin, errors }) => {
        await page.setViewportSize({ width: 1000, height: 800 })
        await page.goto(`${origin}/explorer/notes/preview.md`)
        await page.waitForSelector('.sky-identity[data-readonly]')
        const hiddenAtFirst = await page.evaluate(() => document.querySelector('.sky-rail') === null)
        await page.getByRole('button', { name: 'Show details', exact: true }).click()
        await page.waitForSelector('.sky-rail')
        const overlay = await page.evaluate(() => {
          const rail = document.querySelector('.sky-rail')!
          const box = rail.getBoundingClientRect()
          return getComputedStyle(rail).position === 'absolute' && box.right <= document.documentElement.clientWidth
        })
        await page.keyboard.press('Escape')
        await page.waitForSelector('.sky-rail', { state: 'detached' })
        await page.setViewportSize({ width: 390, height: 844 })
        await page.getByRole('button', { name: 'Show details', exact: true }).click()
        await page.waitForSelector('.sky-rail')
        const phone = await page.evaluate(() => {
          const root = document.documentElement
          const rail = document.querySelector('.sky-rail')!.getBoundingClientRect()
          return {
            overflow: root.scrollWidth > root.clientWidth,
            railFits: rail.left >= 0 && rail.right <= root.clientWidth,
          }
        })
        await page.getByRole('button', { name: 'Hide details', exact: true }).click()
        await page.waitForSelector('.sky-rail', { state: 'detached' })
        await openEditor(page, origin)
        const phoneEdit = await page.evaluate(() => {
          const root = document.documentElement
          const key = document
            .querySelector('.sky-identity .sky-prop[data-key="who"] .sky-prop-key')
            ?.getBoundingClientRect()
          const value = document
            .querySelector('.sky-identity .sky-prop[data-key="who"] .sky-prop-value')
            ?.getBoundingClientRect()
          return {
            overflow: root.scrollWidth > root.clientWidth,
            stacked: key !== undefined && value !== undefined && value.top >= key.top + key.height - 1,
          }
        })
        assert({
          given: 'a 1000px window, then a 390px one, reading and editing',
          should:
            'hide the rail until Show details, show it as an overlay that Esc closes, fit the phone, and stack the identity fields',
          actual: [hiddenAtFirst, overlay, phone, phoneEdit, errors],
          expected: [true, true, { overflow: false, railFits: true }, { overflow: false, stacked: true }, []],
        })
      },
    )
  },
)

test(
  {
    name: 'rail — files join the list from the dialog: brought in from this Mac, picked from beside the document, copied, unlisted',
    timeout: 40000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      { initialMarkdown: DOC, tempPrefix: 'wysiwyg-rail-files-', file: DAY_DOC, files: PEOPLE, store: true, day: true },
      async ({ page, origin, file, relativePath, userDataDir, downloads, errors }) => {
        await page.setViewportSize({ width: 1400, height: 900 })
        await openEditor(page, origin, relativePath)
        await page.waitForSelector('.sky-rail:not([data-readonly]) .sky-rail-pad')
        const chip = (name: string) =>
          `.sky-rail .sky-prop[data-key="attachments"] a.sky-prop-chip.file[href$="/${name}"]`
        const dialogRows = async () => {
          await page.click('.sky-rail-choose')
          await page.waitForSelector('.sky-attach-dialog .sky-attach-row')
          return await page.evaluate(() =>
            [...document.querySelectorAll('.sky-attach-row')].map((row) => [
              row.querySelector('.sky-attach-name')?.textContent,
              row.hasAttribute('data-listed'),
            ]),
          )
        }
        // A file the day holds that the document does not list yet.
        const dayFilesDir = path.join(userDataDir, 'attachments', dayAttachmentsDir(DAY))
        await mkdir(dayFilesDir, { recursive: true })
        await writeFile(path.join(dayFilesDir, 'chart.png'), 'PNG bytes')
        const rowsBefore = await dialogRows()
        // Brought in from this Mac: a real file, so the browser reports its modified time and the look finds it.
        const original = path.join(downloads, 'deck.pdf')
        await writeFile(original, '%PDF-1.4 deck')
        await page.setInputFiles('.sky-attach-dialog input[type="file"]', original)
        await page.waitForSelector(chip('deck.pdf'))
        const note = await page.textContent('.sky-rail-note span')
        const undoOffered = await page.isVisible('.sky-rail-undo')
        await waitForAutosave(page)
        const afterMove = await readMarkdownFromDisk(file)
        const movedOut = !(await exists(original))
        // Picked from beside the document: the one the day held all along.
        const rowsAfter = await dialogRows()
        await page.click('.sky-attach-row:not([data-listed]) input[type="checkbox"]')
        await page.getByRole('button', { name: 'Add', exact: true }).click()
        await page.waitForSelector(chip('chart.png'))
        const pickNote = await page.textContent('.sky-rail-note span')
        await waitForAutosave(page)
        const afterPick = await readMarkdownFromDisk(file)
        // Bytes with no original anywhere land as a copy.
        await page.click('.sky-rail-choose')
        await page.waitForSelector('.sky-attach-dialog')
        await page.setInputFiles('.sky-attach-dialog input[type="file"]', {
          name: 'notes.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('a few notes'),
        })
        await page.waitForSelector(chip('notes.txt'))
        const copyNote = await page.textContent('.sky-rail-note span')
        await waitForAutosave(page)
        const afterCopy = await readMarkdownFromDisk(file)
        await page.click('.sky-rail .sky-prop[data-key="attachments"] button[aria-label="Remove deck.pdf"]')
        await waitForAutosave(page)
        const afterRemove = await readMarkdownFromDisk(file)
        const listed = (files: string) => `  - { file: "report.pdf" }\n${files}`
        const deck = '  - { file: "deck.pdf" }\n'
        const chart = '  - { file: "chart.png" }\n'
        const notes = '  - { file: "notes.txt" }\n'
        assert({
          given:
            'the dialog over a day holding one unlisted file; a file chosen from the stand-in Downloads; that file ticked; bytes from nowhere; Remove on the moved one',
          should:
            'list the directory with the listed marked; move the original in and note it with Undo; add the ticked one and note it; copy the bytes; and unlist the first while its file stays',
          actual: [
            rowsBefore,
            note,
            undoOffered,
            movedOut,
            afterMove,
            rowsAfter,
            pickNote,
            afterPick,
            copyNote,
            afterCopy,
            afterRemove,
            errors,
          ],
          expected: [
            [['chart.png', false]],
            'Moved “deck.pdf” here from Downloads',
            true,
            true,
            DOC.replace(listed(''), listed(deck)),
            [
              ['chart.png', false],
              ['deck.pdf', true],
            ],
            'Listed “chart.png”',
            DOC.replace(listed(''), listed(deck + chart)),
            'Kept a copy of “notes.txt” here',
            DOC.replace(listed(''), listed(deck + chart + notes)),
            DOC.replace(listed(''), listed(chart + notes)),
            [],
          ],
        })
      },
    )
  },
)

test(
  {
    name: 'rail — attachment groups use every note in the day, while selection belongs to this document',
    timeout: 40000,
  },
  async (t) => {
    const otherNote = path.posix.join(path.posix.dirname(DAY_DOC), 'notes', 'review.md')
    const nextDayNote = path.posix.join('time', dayDir(new PlainDate('2026-08-06')), 'review.md')
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: DOC,
        tempPrefix: 'wysiwyg-rail-file-groups-',
        file: DAY_DOC,
        files: {
          [otherNote]: '---\nattachments:\n  - file: a-other.pdf\n---\n\n# Budget review\n',
          [nextDayNote]: '---\nattachments:\n  - file: z-other-day.png\n---\n\n# Next review\n',
        },
        store: true,
        day: true,
      },
      async ({ page, origin, relativePath, userDataDir, errors }) => {
        const dayFilesDir = path.join(userDataDir, 'attachments', dayAttachmentsDir(DAY))
        await mkdir(dayFilesDir, { recursive: true })
        for (const name of ['a-other.pdf', 'report.pdf', 'z-other-day.png', 'z-recording.mp4']) {
          await writeFile(path.join(dayFilesDir, name), `Mock bytes for ${name}`)
        }
        await page.setViewportSize({ width: 1400, height: 900 })
        await openEditor(page, origin, relativePath)
        const openPicker = async () => {
          await page.click('.sky-rail-choose')
          await page.waitForSelector('.sky-attach-row')
        }
        await openPicker()
        const groups = await page.evaluate(() =>
          [...document.querySelectorAll('.sky-attach-group')].map((group) => ({
            title: group.getAttribute('aria-label'),
            count: group.querySelector('.sky-attach-count')?.textContent,
            files: [...group.querySelectorAll('.sky-attach-row')].map((row) => {
              const input = row.querySelector('input')!
              return {
                name: row.querySelector('.sky-attach-name')?.textContent,
                note: row.querySelector('.sky-attach-note')?.textContent ?? null,
                checked: input.checked,
                disabled: input.disabled,
              }
            }),
          })),
        )
        assert({
          given:
            'a current attachment, one referenced by a nested note today, two loose files, and a reference tomorrow',
          should: 'put files no note today references first, and allow selecting the file attached to another note',
          actual: groups,
          expected: [
            {
              title: 'Not Attached',
              count: '2',
              files: [
                { name: 'z-other-day.png', note: null, checked: false, disabled: false },
                { name: 'z-recording.mp4', note: null, checked: false, disabled: false },
              ],
            },
            {
              title: 'Attached',
              count: '2',
              files: [
                { name: 'a-other.pdf', note: 'Attached to Budget review', checked: false, disabled: false },
                { name: 'report.pdf', note: null, checked: true, disabled: true },
              ],
            },
          ],
        })
        await page.getByRole('checkbox', { name: 'a-other.pdf', exact: true }).check()
        await page.getByRole('checkbox', { name: 'z-recording.mp4', exact: true }).check()
        await page.getByRole('button', { name: 'Add 2 files', exact: true }).click()
        await waitForAutosave(page)
        await openPicker()
        const counts = await page.locator('.sky-attach-count').allTextContents()
        const attached = await page.locator('.sky-attach-row[data-listed] .sky-attach-name').allTextContents()
        assert({
          given: 'a loose recording and a file attached to another note added to this document',
          should: 'leave the remaining loose file first and mark all three current attachments checked and disabled',
          actual: [counts, attached, await page.locator('.sky-attach-row input:checked:disabled').count(), errors],
          expected: [['1', '3'], ['a-other.pdf', 'report.pdf', 'z-recording.mp4'], 3, []],
        })
      },
    )
  },
)
