import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { chromium, type Page } from 'playwright'
import type { Grammar, GrammarFix } from '#lib/proofread/grammar.ts'
import type { Spelling } from '#lib/proofread/spelling.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { type ReplyTestCall, replyThreadTestHost } from './chat/replyThreadsTestHelpers.ts'
import { createTestHttpApp } from './httpTestHelpers.ts'
import {
  composerText,
  leafTexts,
  modShortcut,
  openEditor,
  placeCaret,
  readMarkdownFromDisk,
  ROOT,
  runWysiwygE2e,
  waitForAutosave,
} from './httpWysiwygE2eTestHelpers.ts'
import type { SettingsData } from './settings/mod.ts'

const MARKDOWN = `# Atlas launch notes

Sam leads the launch. We need a seperate calandar for it. Send the invite today.

- Make it clear the vendor adress is needed first
- Run \`bun instal\` and read [the dcos](https://example.com/dcos)
`

/** The words the scripted check calls misspelled, with the fixes it offers, closest first. */
const MISSPELLED: Record<string, string[]> = {
  calandar: ['colander', 'calendar', 'calendars'],
  seperate: ['separate', 'desperate'],
  adress: ['address'],
  instal: ['install'],
  dcos: ['docs'],
  Thsi: ['This'],
}

/** Stands in for Harper: it marks the words above wherever they are sent, until one is added to the dictionary. */
function scriptedSpelling() {
  const learned: string[] = []
  const spelling: Spelling = {
    check: async (texts) =>
      texts.map((text) =>
        [...text.matchAll(/[A-Za-z]+/g)]
          .filter((match) => MISSPELLED[match[0]] && !learned.includes(match[0]))
          .map((match) => ({
            start: match.index,
            end: match.index + match[0].length,
            suggestions: MISSPELLED[match[0]]!,
          })),
      ),
    addWord: async (word) => {
      learned.push(word)
    },
  }
  return { spelling, learned }
}

/** What the scripted model corrects, wherever it is sent. */
const SLIPS: Array<[RegExp, string]> = [
  [/(?<=team )have\b/g, 'has'],
  [/\bsend\b/g, 'sent'],
  [/\bcalandar\b/g, 'calendar'],
]

/** Stands in for the model: it corrects the slips above, or reports every check skipped, and records what it read. */
function scriptedGrammar(options: { down?: boolean } = {}) {
  const read: string[] = []
  const grammar: Grammar = {
    check: async (text) => {
      read.push(text)
      if (options.down) return null
      const fixes: GrammarFix[] = []
      for (const [slip, replacement] of SLIPS) {
        for (const match of text.matchAll(slip)) {
          fixes.push({ start: match.index, end: match.index + match[0].length, replacement })
        }
      }
      return fixes.toSorted((a, b) => a.start - b.start)
    },
  }
  return { grammar, read }
}

type Kind = 'sky-spelling' | 'sky-grammar'

/** The words under Sky's marks of one kind, sorted. */
function marks(page: Page, kind: Kind = 'sky-spelling'): Promise<string[]> {
  return page.evaluate((name) => {
    const highlight = CSS.highlights.get(name)
    return highlight ? Array.from(highlight, (range) => (range as Range).toString()).toSorted() : []
  }, kind)
}

async function waitForMarks(page: Page, words: string[], kind: Kind = 'sky-spelling') {
  await page.waitForFunction(
    ([name, wanted]) => {
      const highlight = CSS.highlights.get(name!)
      const now = highlight ? Array.from(highlight, (range) => (range as Range).toString()).toSorted() : []
      return JSON.stringify(now) === wanted
    },
    [kind, JSON.stringify(words.toSorted())] as const,
  )
}

/** The middle of a marked word, where a person would click it. */
function middleOf(page: Page, word: string, kind: Kind = 'sky-spelling'): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ([name, wanted]) => {
      const highlight = CSS.highlights.get(name!)!
      const range = Array.from(highlight).find((entry) => (entry as Range).toString() === wanted) as Range
      const box = range.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    },
    [kind, word] as const,
  )
}

const MENU = '.sky-proofread-menu'

/** For the tests about spelling alone: a grammar check that finds nothing. */
const quietGrammar: Grammar = { check: async () => [] }

test(
  {
    name: 'proofreading - misspelled prose is marked, and a click on a mark puts the chosen fix in as one undo step',
    timeout: 40000,
  },
  async (t) => {
    const { spelling } = scriptedSpelling()
    await runWysiwygE2e(
      t,
      { tempPrefix: 'proofread-e2e-', initialMarkdown: MARKDOWN, proofread: { spelling, grammar: quietGrammar } },
      async ({ page, origin, file, errors }) => {
        await openEditor(page, origin)
        await waitForMarks(page, ['calandar', 'seperate', 'adress'])

        assert({
          given: 'a document with three misspelled words in its prose, one in inline code and one in a link',
          should:
            'mark the three in prose, leave code and link words alone, and switch the browser’s own spell check off',
          actual: { marked: await marks(page), browserCheck: await page.locator(ROOT).getAttribute('spellcheck') },
          expected: { marked: ['adress', 'calandar', 'seperate'], browserCheck: 'false' },
        })

        const word = await middleOf(page, 'calandar')
        await page.mouse.click(word.x, word.y)
        await page.locator(MENU).waitFor()
        const offered = await page.locator(`${MENU} [role="menuitem"]`).allTextContents()
        await page.locator(`${MENU} .sky-proofread-fix`, { hasText: /^calendar$/ }).click()
        await waitForMarks(page, ['seperate', 'adress'])
        await waitForAutosave(page)

        assert({
          given: 'a click on a marked word, then its second suggestion',
          should:
            'offer the fixes closest first with the dictionary line last, and write the chosen word into the file',
          actual: { offered, menuGone: await page.locator(MENU).count(), saved: await readMarkdownFromDisk(file) },
          expected: {
            offered: ['colander', 'calendar', 'calendars', 'Add “calandar” to dictionary'],
            menuGone: 0,
            saved: MARKDOWN.replace('calandar', 'calendar'),
          },
        })

        await page.keyboard.press(modShortcut('z'))
        await waitForMarks(page, ['calandar', 'seperate', 'adress'])
        await waitForAutosave(page)

        assert({
          given: 'Undo',
          should: 'bring the misspelled word and its mark back, and raise no browser errors',
          actual: { saved: await readMarkdownFromDisk(file), errors },
          expected: { saved: MARKDOWN, errors: [] },
        })
      },
    )
  },
)

test(
  {
    name: 'proofreading - a right-click and the arrow keys fix a word, typing waits its turn, and a word can be added to the dictionary',
    timeout: 40000,
  },
  async (t) => {
    const { spelling, learned } = scriptedSpelling()
    await runWysiwygE2e(
      t,
      { tempPrefix: 'proofread-keys-e2e-', initialMarkdown: MARKDOWN, proofread: { spelling, grammar: quietGrammar } },
      async ({ page, origin, errors }) => {
        await openEditor(page, origin)
        await waitForMarks(page, ['calandar', 'seperate', 'adress'])

        const word = await middleOf(page, 'seperate')
        await page.mouse.click(word.x, word.y, { button: 'right' })
        await page.locator(MENU).waitFor()
        await page.keyboard.press('ArrowDown')
        await page.keyboard.press('Enter')
        await waitForMarks(page, ['calandar', 'adress'])
        const paragraph = page.locator(`${ROOT} p`).first()

        assert({
          given: 'a right-click on a marked word, then Down and Enter',
          should: 'put the first suggestion in the word’s place and close the menu',
          actual: { text: await paragraph.innerText(), menu: await page.locator(MENU).count() },
          expected: {
            text: 'Sam leads the launch. We need a separate calandar for it. Send the invite today.',
            menu: 0,
          },
        })

        await page.keyboard.press('End')
        await page.keyboard.type(' Thsi')
        // Past the check's own delay, and short of the rest after which a finished word is marked anyway.
        await page.waitForTimeout(700)
        const whileTyping = await marks(page)
        await page.keyboard.type(' is new.')
        await waitForMarks(page, ['calandar', 'adress', 'Thsi'])

        assert({
          given: 'a misspelled word typed at the end of the paragraph, then more words after it',
          should: 'leave the word unmarked while the caret is still on it, and mark it once the writing has moved on',
          actual: whileTyping,
          expected: ['adress', 'calandar'],
        })

        const unknown = await middleOf(page, 'adress')
        await page.mouse.click(unknown.x, unknown.y)
        await page.locator(MENU).waitFor()
        await page.getByRole('menuitem', { name: 'Add “adress” to dictionary', exact: true }).click()
        await waitForMarks(page, ['calandar', 'Thsi'])

        assert({
          given: 'Add to dictionary on a marked word',
          should: 'send the word to the dictionary, stop marking it, and raise no browser errors',
          actual: { learned, menu: await page.locator(MENU).count(), errors },
          expected: { learned: ['adress'], menu: 0, errors: [] },
        })
      },
    )
  },
)

test(
  {
    name: 'proofreading - the chat’s input is marked like any other, and Enter still sends while a menu is open',
    timeout: 60000,
  },
  async (t) => {
    const calls: ReplyTestCall[] = []
    const { spelling } = scriptedSpelling()
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Mock composer notebook\n',
        tempPrefix: 'proofread-composer-e2e-',
        chat: (base) => replyThreadTestHost(base, { calls }),
        proofread: { spelling, grammar: quietGrammar },
      },
      async ({ page, origin, errors }) => {
        await page.goto(`${origin}/thread/composer`)
        const input = page.getByRole('textbox', { name: 'Message sky…', exact: true })
        await input.click()
        await page.keyboard.type('We need a seperate calandar today')
        await waitForMarks(page, ['seperate', 'calandar'])

        const word = await middleOf(page, 'calandar')
        await page.mouse.click(word.x, word.y)
        await page.locator(MENU).waitFor()
        await page.locator(`${MENU} .sky-proofread-fix`, { hasText: /^calendar$/ }).click()
        await waitForMarks(page, ['seperate'])
        const fixed = await composerText(input)

        // A menu left open, with nothing chosen in it, must not swallow the Enter that sends.
        const other = await middleOf(page, 'seperate')
        await page.mouse.click(other.x, other.y)
        await page.locator(MENU).waitFor()
        await page.keyboard.press('Enter')
        await page.getByText('All five agreements have been reviewed together.', { exact: true }).waitFor()
        const question = calls[0]?.messages.findLast((message) => message.role === 'user')

        assert({
          given:
            'two misspellings typed into the chat’s input, one fixed from its menu, then Enter with the other’s menu open',
          should:
            'fix the first in place, send the message as it then reads, and leave no menu or browser error behind',
          actual: {
            fixed,
            // The session heads every message with its time; what follows is what was written.
            sent: String(question?.content ?? '').replace(/^\[Time: [^\]]*\]\n/, ''),
            menu: await page.locator(MENU).count(),
            errors,
          },
          expected: {
            fixed: 'We need a seperate calendar today',
            sent: 'We need a seperate calendar today',
            menu: 0,
            errors: [],
          },
        })
      },
    )
  },
)

const GRAMMAR_MARKDOWN = `# Atlas launch notes

The team have not send the first draft.
`

/** Splits after the last top-level paragraph, even when it wraps across several lines. */
async function newParagraph(page: Page) {
  const paragraph = `${ROOT} > p:last-of-type`
  const [text] = await leafTexts(page, paragraph)
  await placeCaret(page, paragraph, text!.length)
  await page.keyboard.press('Enter')
}

test(
  {
    name: 'proofreading - grammar marks the paragraph a person typed in once they rest, and a mark is fixed or dismissed',
    timeout: 40000,
  },
  async (t) => {
    const { spelling } = scriptedSpelling()
    const { grammar, read } = scriptedGrammar()
    await runWysiwygE2e(
      t,
      { tempPrefix: 'proofread-grammar-e2e-', initialMarkdown: GRAMMAR_MARKDOWN, proofread: { spelling, grammar } },
      async ({ page, origin, file, errors }) => {
        await openEditor(page, origin)
        await newParagraph(page)
        await page.keyboard.type('Today the team have not send the plan')
        await waitForMarks(page, ['have', 'send'], 'sky-grammar')

        assert({
          given:
            'a document that already holds a paragraph with two slips, and the same two typed into a new paragraph',
          should: 'send the model only the paragraph that was typed in, and mark its two slips in the grammar color',
          actual: { read, grammar: await marks(page, 'sky-grammar'), spelling: await marks(page) },
          expected: { read: ['Today the team have not send the plan'], grammar: ['have', 'send'], spelling: [] },
        })

        const slip = await middleOf(page, 'have', 'sky-grammar')
        await page.mouse.click(slip.x, slip.y)
        await page.locator(MENU).waitFor()
        const offered = await page.locator(`${MENU} [role="menuitem"]`).allTextContents()
        await page.locator(`${MENU} .sky-proofread-fix`, { hasText: 'has' }).click()
        await waitForMarks(page, ['send'], 'sky-grammar')

        const other = await middleOf(page, 'send', 'sky-grammar')
        await page.mouse.click(other.x, other.y)
        await page.locator(MENU).waitFor()
        await page.getByRole('menuitem', { name: 'Dismiss', exact: true }).click()
        await waitForMarks(page, [], 'sky-grammar')
        // The click left the caret inside the word; the writing goes on at the end of the line.
        await page.keyboard.press('End')
        await page.keyboard.type(' again')
        // Past the rest after which the paragraph is read again: the dismissed suggestion must not come back.
        await page.waitForTimeout(1600)
        await waitForAutosave(page)

        assert({
          given: 'the fix taken for one slip, the other dismissed, then more typing in the same paragraph',
          should:
            'offer the fix with Dismiss under it, write the fix into the file, and keep the dismissed slip unmarked',
          actual: {
            offered,
            grammar: await marks(page, 'sky-grammar'),
            saved: await readMarkdownFromDisk(file),
            readAgain: read.length > 1,
            errors,
          },
          expected: {
            offered: ['has', 'Dismiss'],
            grammar: [],
            saved: `${GRAMMAR_MARKDOWN}\nToday the team has not send the plan again\n`,
            readAgain: true,
            errors: [],
          },
        })
      },
    )
  },
)

test(
  {
    name: 'proofreading - the model’s fix leads a misspelled word’s menu, and a model that is down marks nothing',
    timeout: 60000,
  },
  async (t) => {
    const { spelling } = scriptedSpelling()
    const { grammar } = scriptedGrammar()
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'proofread-both-e2e-',
        initialMarkdown: '# Atlas launch notes\n\nNotes.\n',
        proofread: { spelling, grammar },
      },
      async ({ page, origin, errors }) => {
        await openEditor(page, origin)
        await newParagraph(page)
        await page.keyboard.type('We need a calandar for it')
        await waitForMarks(page, ['calandar'])
        // The dictionary answers first; the model's answer arrives after the rest and reorders the menu.
        await page.waitForTimeout(1600)
        const word = await middleOf(page, 'calandar')
        await page.mouse.click(word.x, word.y)
        await page.locator(MENU).waitFor()

        assert({
          given: 'a word both the dictionary and the model would fix, the dictionary offering the right word second',
          should: 'keep the one spelling mark, with no grammar mark over it, and list the model’s fix first',
          actual: {
            spelling: await marks(page),
            grammar: await marks(page, 'sky-grammar'),
            offered: await page.locator(`${MENU} [role="menuitem"]`).allTextContents(),
            errors,
          },
          expected: {
            spelling: ['calandar'],
            grammar: [],
            offered: ['calendar', 'colander', 'calendars', 'Add “calandar” to dictionary'],
            errors: [],
          },
        })
      },
    )

    const down = scriptedGrammar({ down: true })
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'proofread-down-e2e-',
        initialMarkdown: '# Atlas launch notes\n\nNotes.\n',
        proofread: { spelling: scriptedSpelling().spelling, grammar: down.grammar },
      },
      async ({ page, origin, errors }) => {
        await openEditor(page, origin)
        await newParagraph(page)
        await page.keyboard.type('The team have not send a calandar')
        await waitForMarks(page, ['calandar'])
        await page.waitForTimeout(1600)

        assert({
          given: 'a model that reports every check skipped',
          should: 'ask it once, mark no grammar, keep the spelling mark, and raise no browser errors',
          actual: {
            asked: down.read.length,
            grammar: await marks(page, 'sky-grammar'),
            spelling: await marks(page),
            errors,
          },
          expected: { asked: 1, grammar: [], spelling: ['calandar'], errors: [] },
        })
      },
    )
  },
)

test(
  {
    name: 'proofreading - a check switched off in Settings marks nothing, and a switch flipped reaches an open input',
    timeout: 40000,
  },
  async (t) => {
    const { spelling } = scriptedSpelling()
    const { grammar, read } = scriptedGrammar()
    const switches = { spelling: false, grammar: false }
    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'proofread-switches-e2e-',
        initialMarkdown: MARKDOWN,
        proofread: { spelling, grammar, settings: () => switches },
      },
      async ({ page, origin, errors }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        await openEditor(page, origin)
        await newParagraph(page)
        await page.keyboard.type('Today the team have not send it')
        // Past both rests: with the switches off there is nothing to wait for but time.
        await page.waitForTimeout(1800)

        assert({
          given: 'both switches off, a document with misspellings, and a slip typed into it',
          should: 'mark nothing, send the model nothing, and leave the browser’s own spell check on',
          actual: {
            spelling: await marks(page),
            grammar: await marks(page, 'sky-grammar'),
            read,
            browserCheck: await page.locator(ROOT).getAttribute('spellcheck'),
          },
          expected: { spelling: [], grammar: [], read: [], browserCheck: 'true' },
        })

        // What Settings does when a switch is saved: the service reads the new value, and the page is told.
        const flip = (on: boolean) => {
          switches.spelling = on
          return page.evaluate((detail) => window.dispatchEvent(new CustomEvent('sky:setting-changed', { detail })), {
            key: 'proofread.spelling',
            value: String(on),
          })
        }
        await flip(true)
        await waitForMarks(page, ['calandar', 'seperate', 'adress'])
        const on = await page.locator(ROOT).getAttribute('spellcheck')
        await flip(false)
        await waitForMarks(page, [])

        assert({
          given: 'spelling switched on in Settings while the input is open, then off again',
          should: 'mark the misspellings and take over from the browser’s check, then hand back to it',
          actual: { on, off: await page.locator(ROOT).getAttribute('spellcheck'), errors },
          expected: { on: 'false', off: 'true', errors: [] },
        })
      },
    )
  },
)

test(
  {
    name: 'Settings - Spelling & grammar has a switch for each check and says when grammar has no key',
    ignore: env.get('SKY_BROWSER_TESTS') !== '1',
    timeout: 60000,
  },
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sky-proofread-settings-'))
    await mkdir(path.join(root, 'journal'))
    const settings: SettingsData = {
      transcription: { value: 'openai/gpt-transcribe', choices: [] },
      calendar: { classifyEvents: false },
      theme: 'light',
      // The Experimental switches are not this page's subject, so the sample names none beyond the first.
      experimental: { contextPreflight: false } as SettingsData['experimental'],
      textSize: 'default',
      voice: { current: 'marin', groups: { male: ['ash'], female: ['marin'] } },
      models: [{ role: 'reasoning', label: 'Reasoning', value: 'Sample model', profile: 'sample' }],
      profiles: [{ name: 'sample', provider: 'ollama', model: 'sample-model', builtin: true, roles: ['Reasoning'] }],
      writingVoice: { profile: 'sample', choices: [{ value: 'sample', label: 'Sample model' }] },
      providers: ['ollama'],
      memoryNotes: 0,
      notebook: {
        dir: '/Notebook',
        userDataDir: '/Notebook-Data',
        inputDir: '/Input',
        outputDir: '/Output',
        editor: 'code',
        editors: ['code'],
        openSavedIn: 'browser',
      },
      about: { version: 'sample', date: '2026-01-15' },
      advanced: { path: '/Config/config.jsonc', exists: true, version: 1, sections: [] },
    }
    const saved: Array<{ key: string; value: string }> = []
    let cerebrasKey: 'keychain' | null = null
    const app = new Hono()
    app.get('/settings/_api/settings', (c) => c.json(settings))
    app.post('/settings/_api/set', async (c) => {
      const input = (await c.req.json()) as { key: string; value: string }
      saved.push(input)
      const now = { spelling: true, grammar: true, ...settings.proofread }
      if (input.key === 'proofread.spelling') settings.proofread = { ...now, spelling: input.value === 'true' }
      if (input.key === 'proofread.grammar') settings.proofread = { ...now, grammar: input.value === 'true' }
      return c.json({ ok: true })
    })
    app.get('/settings/_api/keys/cerebras', (c) => c.json({ source: cerebrasKey }))
    app.route('/', createTestHttpApp([path.join(root, 'journal')]))
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test address')
    let browser
    try {
      browser = await chromium.launch({
        headless: true,
        executablePath: env.get('SKY_BROWSER_EXECUTABLE') || undefined,
      })
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const base = `http://127.0.0.1:${address.port}`
      const flip = async (check: 'Check spelling' | 'Check grammar', to: 'On' | 'Off') => {
        const write = page.waitForResponse(
          (response) => response.url().endsWith('/settings/_api/set') && response.request().method() === 'POST',
        )
        await page.locator(`[aria-label="${check}"]`).getByText(to, { exact: true }).click()
        await write
      }
      const needsKey = page.getByText('there is no Cerebras key yet', { exact: false })

      await page.goto(`${base}/settings/me/spelling-grammar`)
      await page.getByRole('heading', { name: 'Spelling & grammar', exact: true }).waitFor()
      await needsKey.waitFor()

      assert({
        given: 'the Spelling & grammar page on a notebook with no switches saved and no Cerebras key',
        should: 'name the page in the tab, list it under Me, show both checks on, and say grammar needs a key',
        actual: {
          title: await page.title(),
          listed: await page
            .locator('.sky-settings-nav')
            .getByRole('button', { name: 'Spelling & grammar', exact: true })
            .getAttribute('aria-current'),
          spelling: await page.locator('[aria-label="Check spelling"] input:checked').getAttribute('value'),
          grammar: await page.locator('[aria-label="Check grammar"] input:checked').getAttribute('value'),
          needsKey: await needsKey.isVisible(),
        },
        expected: { title: 'sky · Spelling & grammar', listed: 'page', spelling: 'on', grammar: 'on', needsKey: true },
      })

      await flip('Check grammar', 'Off')
      const hiddenWhenOff = await needsKey.count()
      await flip('Check spelling', 'Off')
      await flip('Check grammar', 'On')
      await page.getByRole('button', { name: 'Add a Cerebras key', exact: true }).click()
      await page.waitForFunction(() => location.pathname === '/settings/connections/cerebras')

      assert({
        given: 'grammar switched off, spelling switched off, grammar switched back on, then Add a Cerebras key',
        should:
          'save each switch as true or false, drop the key note while grammar is off, and open the Cerebras key page',
        actual: { saved, hiddenWhenOff, opened: new URL(page.url()).pathname, errors },
        expected: {
          saved: [
            { key: 'proofread.grammar', value: 'false' },
            { key: 'proofread.spelling', value: 'false' },
            { key: 'proofread.grammar', value: 'true' },
          ],
          hiddenWhenOff: 0,
          opened: '/settings/connections/cerebras',
          errors: [],
        },
      })

      cerebrasKey = 'keychain'
      await page.goto(`${base}/settings/me/spelling-grammar`)
      await page.getByRole('heading', { name: 'Spelling & grammar', exact: true }).waitFor()
      await page.locator('[aria-label="Check grammar"] input:checked').waitFor({ state: 'attached' })
      await page.waitForTimeout(400)

      assert({
        given: 'the page again once a Cerebras key is saved',
        should: 'show the switches as they were left and no note about a missing key',
        actual: {
          spelling: await page.locator('[aria-label="Check spelling"] input:checked').getAttribute('value'),
          grammar: await page.locator('[aria-label="Check grammar"] input:checked').getAttribute('value'),
          needsKey: await needsKey.count(),
        },
        expected: { spelling: 'off', grammar: 'on', needsKey: 0 },
      })
    } finally {
      await browser?.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
)
