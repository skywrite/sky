// A "system replace" — a spelling suggestion picked from the menu, a phone's autocorrection —
// reaches the editor as `insertReplacementText`. The browser selects the word first, then fires the
// event with the new text on its dataTransfer, not its data. Automation cannot pick a real
// suggestion, so these tests fire the event as the browser builds it. A replacement that arrives at
// a caret is the browser's to make: the test plays the browser's own edit after the event.

import type { Page } from 'playwright'
import { assert, test } from '#test'
import {
  caretOffset,
  modShortcut,
  openEditor,
  placeCaret,
  readMarkdownFromDisk,
  ROOT,
  runWysiwygE2e,
  waitForAutosave,
  waitForSettle,
} from './httpWysiwygE2eTestHelpers.ts'

const P = `${ROOT} p.end-block`
const UNDO = modShortcut('z')
const REDO = process.platform === 'darwin' ? 'Meta+Shift+Z' : 'Control+Shift+Z'
const shown = () => document.querySelector('.sky-wysiwyg')?.textContent

/**
 * Replaces the first `word` the editor shows the way the system does: the word selected, then a
 * cancelable `insertReplacementText` carrying the new text. With `caret`, only a caret sits after
 * the word and the event names the word as its target range — a desktop autocorrection. A
 * `replacement` of null is an event whose text cannot be read. True when the editor took the
 * event; one it leaves alone is finished as the browser would finish it.
 */
async function systemReplace(page: Page, word: string, replacement: string | null, caret = false): Promise<boolean> {
  return await page.evaluate(
    ({ word, replacement, caret }) => {
      const root = document.querySelector<HTMLElement>('.sky-wysiwyg[contenteditable]')
      if (!root) throw new Error('No editor on the page')
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let range: Range | null = null
      for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
        const at = text.data.indexOf(word)
        if (at < 0) continue
        range = document.createRange()
        range.setStart(text, at)
        range.setEnd(text, at + word.length)
        break
      }
      if (!range) throw new Error(`The editor does not show "${word}"`)
      const selection = document.getSelection()!
      const selected = range.cloneRange()
      if (caret) selected.collapse(false)
      selection.removeAllRanges()
      selection.addRange(selected)
      const before = root.textContent
      const transfer = replacement === null ? null : new DataTransfer()
      if (transfer && replacement !== null) transfer.setData('text/plain', replacement)
      const event = new InputEvent('beforeinput', {
        inputType: 'insertReplacementText',
        data: null,
        dataTransfer: transfer,
        targetRanges: [new StaticRange(range)],
        bubbles: true,
        cancelable: true,
        composed: true,
      })
      root.dispatchEvent(event)
      if (event.defaultPrevented || replacement === null || root.textContent !== before) return event.defaultPrevented
      // The browser's own edit: the target range's text swapped, the caret after it, then `input`.
      range.deleteContents()
      range.insertNode(document.createTextNode(replacement))
      range.collapse(false)
      selection.removeAllRanges()
      selection.addRange(range)
      root.dispatchEvent(new InputEvent('input', { inputType: 'insertReplacementText', bubbles: true }))
      return false
    },
    { word, replacement, caret },
  )
}

test(
  {
    name: 'replace — a suggestion over a selected word swaps the word, leaves the caret after it, and undoes as one step',
    timeout: 30000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      { tempPrefix: 'wysiwyg-replace-word-', initialMarkdown: 'Please recieve teh parcel today\n' },
      async ({ page, origin, file }) => {
        await openEditor(page, origin)
        await page.locator(P).click()
        const taken = await systemReplace(page, 'teh', 'the')
        const replaced = [await page.evaluate(shown), (await caretOffset(page)).offset]
        await page.keyboard.press(UNDO)
        const undone = await page.evaluate(shown)
        await page.keyboard.press(REDO)
        await page.keyboard.type('!')
        await waitForSettle(page)
        await waitForAutosave(page)
        assert({
          given:
            'a misspelled word the browser selected and replaced with a suggestion, then undo, redo and a keystroke',
          should:
            'take the event, show the new word with the caret after it, undo and redo it as one step, and put the keystroke right after the word',
          actual: [taken, replaced, undone, await readMarkdownFromDisk(file)],
          expected: [
            true,
            ['Please recieve the parcel today', 18],
            'Please recieve teh parcel today',
            'Please recieve the! parcel today\n',
          ],
        })
      },
    )
  },
)

test({ name: 'replace — a replaced word keeps the formatting and the block around it', timeout: 30000 }, async (t) => {
  const before = [
    'say **teh** now',
    'see [teh](https://example.com/page) too',
    '# Read teh title',
    '- fix teh item',
    '| A   | B   |\n| --- | --- |\n| teh | two |',
    '```\nconst teh = 1\n```',
  ]
  await runWysiwygE2e(
    t,
    { tempPrefix: 'wysiwyg-replace-format-', initialMarkdown: `${before.join('\n\n')}\n` },
    async ({ page, origin, file }) => {
      await openEditor(page, origin)
      const taken: boolean[] = []
      // One block at a time, top to bottom: each call replaces the first misspelling still shown.
      for (let index = 0; index < before.length; index++) taken.push(await systemReplace(page, 'teh', 'the'))
      await waitForSettle(page)
      await waitForAutosave(page)
      assert({
        given: 'a misspelled word in bold, in link text, in a heading, a list item, a table cell and a code block',
        should: 'take every event and swap only the word: the markers, the link, and each block stay as they were',
        actual: [taken, await readMarkdownFromDisk(file)],
        expected: [before.map(() => true), `${before.join('\n\n').replaceAll('teh', 'the')}\n`],
      })
    },
  )
})

test(
  { name: 'replace — a word typed a moment ago is replaced before the editor has repainted it', timeout: 30000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      { tempPrefix: 'wysiwyg-replace-typed-', initialMarkdown: 'Please recieve\n' },
      async ({ page, origin, file }) => {
        await openEditor(page, origin)
        await placeCaret(page, P, 14)
        await page.keyboard.type(' teh')
        const taken = await systemReplace(page, 'teh', 'the')
        await page.keyboard.type(' parcel')
        await waitForSettle(page)
        await waitForAutosave(page)
        assert({
          given: 'a word typed and autocorrected at once, as a phone does on the space after it, then more typing',
          should: 'take the event, keep the corrected word, and go on typing after it',
          actual: [taken, await readMarkdownFromDisk(file)],
          expected: [true, 'Please recieve the parcel\n'],
        })
      },
    )
  },
)

test(
  { name: 'replace — a replacement whose text cannot be read leaves the word as it was', timeout: 30000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      { tempPrefix: 'wysiwyg-replace-unread-', initialMarkdown: 'Please recieve teh parcel today\n' },
      async ({ page, origin, file }) => {
        await openEditor(page, origin)
        await page.locator(P).click()
        const taken = await systemReplace(page, 'teh', null)
        await waitForSettle(page)
        await waitForAutosave(page)
        assert({
          given: 'a replacement over a selected word that carries no text',
          should: 'take the event and delete nothing',
          actual: [taken, await page.evaluate(shown), await readMarkdownFromDisk(file)],
          expected: [true, 'Please recieve teh parcel today', 'Please recieve teh parcel today\n'],
        })
      },
    )
  },
)

test(
  {
    name: 'replace — a replacement that arrives at a caret is left to the browser and its result kept',
    timeout: 30000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      { tempPrefix: 'wysiwyg-replace-caret-', initialMarkdown: 'Please recieve teh parcel today\n' },
      async ({ page, origin, file }) => {
        await openEditor(page, origin)
        await page.locator(P).click()
        const taken = await systemReplace(page, 'teh', 'the', true)
        await waitForSettle(page)
        await waitForAutosave(page)
        assert({
          given: 'a replacement that names the word as its target while only a caret sits after it',
          should: 'leave the event to the browser, then read and save the word the browser put in',
          actual: [taken, await readMarkdownFromDisk(file)],
          expected: [false, 'Please recieve the parcel today\n'],
        })
      },
    )
  },
)
