import type { Page } from 'playwright'
import { openGooglePage, withGoogleBrowser } from '#lib/google/browserSession.ts'
import { docsCommentUrl, focusDocsCanvas } from './browserComments.ts'
import { selectDocMatch } from './findBar.ts'

// Real suggested edits (tracked changes), which the Docs API cannot create —
// batchUpdate always applies edits directly, and Suggesting mode exists only
// in the editor UI: drive the actual editor instead, exactly like anchored
// comments. The flow cannot see what it typed, so the caller reads the pending
// suggestions back from the API (listDocSuggestions) and compares what landed
// with suggestionAsListed.

/**
 * A suggested edit as the keyboard makes it: from the start of the found
 * anchor, walk right past the unchanged prefix, select the doomed span, and
 * type its replacement. Trimming the shared prefix/suffix keeps the recorded
 * suggestion minimal — a pure insertion strikes nothing out, a one-word swap
 * touches one word.
 */
export interface EditWindow {
  /** ArrowRight presses from the anchor start to the first differing character. */
  caretAdvance: number
  /** Shift+ArrowRight presses — the span the suggestion deletes (0 for pure insertions). */
  selectCount: number
  /** What the suggestion inserts there ('' for pure deletions). */
  typeText: string
}

export function editWindow(searchText: string, replacement: string): EditWindow {
  const shorter = Math.min(searchText.length, replacement.length)
  let prefix = 0
  while (prefix < shorter && searchText[prefix] === replacement[prefix]) prefix++
  let suffix = 0
  while (
    suffix < shorter - prefix &&
    searchText[searchText.length - 1 - suffix] === replacement[replacement.length - 1 - suffix]
  ) {
    suffix++
  }
  return {
    caretAdvance: prefix,
    selectCount: searchText.length - prefix - suffix,
    typeText: replacement.slice(prefix, replacement.length - suffix),
  }
}

/** A pending suggestion as the Docs API lists it: the text it strikes out and the text it adds. */
export interface ListedSuggestion {
  deletes: string
  inserts: string
}

/** What a suggestion typed through its edit window reads as once it is pending. */
export function suggestionAsListed(searchText: string, replacement: string): ListedSuggestion {
  const window = editWindow(searchText, replacement)
  return {
    deletes: searchText.slice(window.caretAdvance, window.caretAdvance + window.selectCount),
    inserts: window.typeText,
  }
}

/** Text quoted for a tool message: whole when short, both ends when long. */
function quoted(text: string): string {
  if (text.length <= 160) return JSON.stringify(text)
  return `${JSON.stringify(`${text.slice(0, 100)}…${text.slice(-40)}`)} (${text.length} characters)`
}

/** Docs turns a pasted non-breaking space into an ordinary one, so the two read the same in inserted text. */
function plainSpaces(text: string): string {
  return text.replaceAll(' ', ' ')
}

/**
 * Judge a suggest flow by the pending suggestions that appeared during it.
 * Null when one of them is the one asked for, and when none appeared (the
 * caller reports that separately). Otherwise the editor recorded something
 * else, and this says what: that suggestion is now pending in a real
 * document, where accepting it would corrupt the text.
 */
export function wrongSuggestion(asked: ListedSuggestion, appeared: ListedSuggestion[]): string | null {
  if (appeared.length === 0) return null
  const wanted = plainSpaces(asked.inserts)
  if (appeared.some((s) => s.deletes === asked.deletes && plainSpaces(s.inserts) === wanted)) return null
  const landed = appeared
    .map((s) => `deletes ${quoted(s.deletes)} and inserts ${quoted(s.inserts)}`)
    .join(', and another ')
  return `the new pending suggestion ${landed}; it should delete ${quoted(asked.deletes)} and insert ${quoted(asked.inserts)}`
}

/**
 * The HTML half of a pasted suggestion: the text alone, in a span whose only
 * style is white-space: pre-wrap. Docs then keeps tabs, line breaks and runs
 * of spaces, and gives the text the formatting around the caret. It still
 * drops one ordinary space that opens a line or sits right before a line
 * break; a non-breaking space there lands as an ordinary one — the same guard
 * browsers put on an edge space they copy.
 */
export function suggestedTextHtml(text: string): string {
  const lines = text.split('\n')
  const html = lines.map((line, index) => {
    let escaped = line.replace(/[&<>]/g, (char) => `&#${char.charCodeAt(0)};`)
    if (escaped.startsWith(' ')) escaped = `&nbsp;${escaped.slice(1)}`
    if (index < lines.length - 1 && escaped.endsWith(' ')) escaped = `${escaped.slice(0, -1)}&nbsp;`
    return escaped
  })
  return `<meta charset="utf-8"><span style="white-space:pre-wrap;">${html.join('<br>')}</span>`
}

/**
 * Enter replacement text as one paste event handed to the focused editor
 * target (Docs listens on its hidden text-event iframe). No system clipboard:
 * connected Brave shares the person's macOS pasteboard. No per-character
 * keystrokes: they trigger smart-quote/dash autocorrect.
 *
 * The paste carries the text as plain text and as HTML. Docs takes the HTML,
 * which lands exactly; a plain-only paste loses a space at either end.
 *
 * Nothing types after the paste, whatever the event reports. Docs applies a
 * paste it did not preventDefault as well, and text entered on top of one
 * turns the whole edit into a single space. Only the API read-back knows what
 * landed (docs/2026-12-09-a-suggested-edit-is-one-paste.md).
 */
export async function insertSuggestedText(page: Page, text: string): Promise<void> {
  await page.evaluate(
    ({ plain, html }) => {
      let doc: Document = document
      while (doc.activeElement?.tagName === 'IFRAME') {
        const inner = (doc.activeElement as HTMLIFrameElement).contentDocument
        if (!inner) break
        doc = inner
      }
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', plain)
      clipboardData.setData('text/html', html)
      const target = doc.activeElement ?? doc.body
      target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
    },
    { plain: text, html: suggestedTextHtml(text) },
  )
}

/**
 * Suggested edit anchored to text in a Doc: the editor's own find selects the
 * requested occurrence of searchText (which stays selected after the find bar
 * closes), then the caret walks to the edit window and types — in Suggesting
 * mode, so the keystrokes record as one Accept/Reject-able suggestion instead
 * of an edit. Callers pre-verify that searchText occurs in the document at
 * least occurrence times: on a find miss the caret is unanchored, and typing
 * there would suggest text at a random spot.
 */
export async function suggestDocsEdit(options: {
  documentId: string
  searchText: string
  replacement: string
  /** 1-based match to edit in reading order (default: the first). */
  occurrence?: number
  /** Multi-tab docs: the tab holding searchText — the editor opens on it. */
  tabId?: string
  account?: string
}): Promise<void> {
  const occurrence = options.occurrence ?? 1
  const window = editWindow(options.searchText, options.replacement)
  await withGoogleBrowser({ headless: true }, async (session) => {
    const targetUrl = docsCommentUrl(options.documentId, options.tabId, options.account)
    const alreadyOpen =
      !session.page.isClosed() &&
      session.page.url().includes(`/document/d/${encodeURIComponent(options.documentId)}/edit`)
    const page = await openGooglePage(session, targetUrl, {
      account: options.account,
      reuseLoadedDoc: true,
    })
    if (!alreadyOpen) {
      await page.waitForTimeout(4000)
    } else {
      await page.keyboard.press('Escape').catch(() => undefined)
      await page.waitForTimeout(400)
    }
    await focusDocsCanvas(page)
    // Cmd+Option+Shift+X: Suggesting mode, before any caret work — every
    // keystroke from here must record as a suggestion. A no-op under
    // commenter access, where the editor is suggest-only anyway.
    await page.keyboard.press('Meta+Alt+Shift+KeyX')
    await page.waitForTimeout(800)
    await selectDocMatch(page, options.searchText, occurrence, options.tabId)
    // Collapse to the anchor start, then walk to the edit window.
    await page.keyboard.press('ArrowLeft')
    for (let i = 0; i < window.caretAdvance; i++) await page.keyboard.press('ArrowRight')
    for (let i = 0; i < window.selectCount; i++) await page.keyboard.press('Shift+ArrowRight')
    if (window.typeText) {
      await insertSuggestedText(page, window.typeText)
    } else if (window.selectCount > 0) {
      await page.keyboard.press('Backspace')
    }
    // Let the edit sync to Drive before the browser closes or navigates away.
    await page.waitForTimeout(2500)
    // Cmd+Option+Shift+Z: back to Editing mode. The mode sticks per
    // user+document across sessions, and this profile is a real person's
    // account — left in Suggesting mode, their own later edits would
    // silently become suggestions.
    await page.keyboard.press('Meta+Alt+Shift+KeyZ')
    await page.waitForTimeout(600)
  })
}
