/**
 * Proofreading in the editor, which every rich text input mounts: the chat's input, a journal, a note, a file.
 *
 * Spelling: a block is checked as a reader sees it, a third of a second after it last changed, and the misspelled
 * words in it are marked. Grammar: a block the person has typed in is sent to the model once they rest, and the
 * words it would change are marked in a second color. A click or a right-click on a marked word opens its fixes.
 * The checking itself happens in the service (lib/proofread); this file only decides what to ask and where to draw.
 *
 * - The word still being typed is not marked until the caret leaves it or the person rests.
 * - Code, a link's words and the other places the editor already keeps the browser's spell check out of
 *   (`spellcheck="false"`) are not checked.
 * - Grammar is asked only about blocks typed in since the input opened: a document is never sent off for being
 *   opened.
 * - Once the service has answered, the browser's own spell check is switched off for the input, so a word is never
 *   marked twice. A browser without highlights, or a service that does not answer, leaves the browser's in charge.
 * - Settings has a switch for each check. Nothing is asked until the service has said what they are, and a switch
 *   flipped in Settings reaches every open input at once. With spelling off the browser's own check stays.
 */

import './proofread.css'
import { blockRun, rangeOver, type Run, sourceSpan } from '../find.ts'
import { elementFor, LEAF_SELECTOR } from '../wysiwyg/bookmark.ts'
import type { TextEdit, TextSpan } from '../wysiwyg/mod.ts'
import { addWord, checkGrammar, checkSpelling, type Finding, type Fix, readSwitches, type Switches } from './api.ts'
import { mark, type MarkKind, marksSupported, unmark } from './marks.ts'
import { closeMenu, openMenu } from './menu.ts'
import { onMark, overlaps, proseOf, withoutWordBeingTyped } from './text.ts'

/** What proofreading needs from the editor it is attached to. */
export interface ProofreadEdits {
  /** Rewrites stretches of markdown as one undo step; how many were rewritten. */
  replaceText(edits: TextEdit[], text: string): number
  /** Puts the caret in a block and gives the editor the keys. */
  selectText(span: TextSpan): void
}

/** After the last change to a block: past the editor's own 200 ms repaint, so the block is drawn as it will stay. */
const CHECK_DELAY_MS = 300
/** A person who stops typing this long has finished the word, even with the caret still on it. */
const TYPING_REST_MS = 1200
/** A person who stops typing this long has finished a thought: the paragraph goes to the grammar check. */
const GRAMMAR_REST_MS = 900
/** The service takes this many paragraphs at once. */
const BATCH = 400
/** Checked texts remembered across every editor on the page; past this the memory starts over. */
const REMEMBERED = 2000
/** A service that did not answer is left alone this long, then asked again by the next change. */
const QUIET_AFTER_FAILURE_MS = 30_000
/** What stands in for code and a link's words in the text the grammar check reads (lib/proofread/grammar.ts). */
const LEFT_OUT = '█'
/** The grammar check does not take a paragraph longer than this. */
const GRAMMAR_MAX_CHARS = 2000

const SKIPPED = '[spellcheck="false"]'

/** What the service said about each text it has checked. */
const spellings = new Map<string, Finding[]>()
const grammars = new Map<string, Fix[]>()
/** Grammar suggestions the person waved away, for as long as the page is open. */
const dismissed = new Set<string>()
/** Every editor being proofread, so a word added in one stops being marked in all. */
const attached = new Set<{ root: HTMLElement; recheck(): void; follow(): void }>()
/** True once the service has answered: from then on Sky's marks stand in for the browser's in every editor. */
let working = false
/** The Settings switches; null until the service has said, and until then nothing is checked. */
let switches: Switches | null = null
let asking = false
let listening = false

/** Asks the service for the switches and has every open editor follow them. */
function learnSwitches() {
  if (asking) return
  asking = true
  void readSwitches().then((now) => {
    asking = false
    if (!now) return
    switches = now
    for (const editor of attached) editor.follow()
  })
}

/** A switch flipped on the Settings page, and one flipped in another tab, both reach the editors open here. */
function listenForSwitches() {
  if (listening) return
  listening = true
  window.addEventListener('sky:setting-changed', (event) => {
    const { key, value } = (event as CustomEvent<{ key: string; value: string }>).detail
    if (!switches || (key !== 'proofread.spelling' && key !== 'proofread.grammar')) return
    switches = { ...switches, [key === 'proofread.spelling' ? 'spelling' : 'grammar']: value === 'true' }
    for (const editor of attached) editor.follow()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && attached.size > 0) learnSwitches()
  })
}

/** A marked stretch: where it is drawn, where it sits in its block's visible text, and what would replace it. */
interface Marked {
  kind: MarkKind
  range: Range
  start: number
  end: number
  /** The text as it was marked; a block that has changed under it since is not edited. */
  word: string
  /** Fixes, best first. */
  fixes: string[]
}

/** A dismissed suggestion is one word in one block and what was offered for it, whatever else the block comes to say. */
const dismissal = (id: string, word: string, replacement: string) => `${id}\n${word}\n${replacement}`

/** A block's text to check, with what is not prose filled in; null for a block that holds no prose. */
function proseIn(leaf: HTMLElement, run: Run, filler: string): string | null {
  if (leaf.matches(SKIPPED)) return null
  const notProse = run.nodes.map((node) => {
    const skipped = node.parentElement?.closest(SKIPPED)
    return skipped !== null && skipped !== undefined && leaf.contains(skipped)
  })
  return proseOf(run.text, run.pieces, notProse, ' ').trim() === ''
    ? null
    : proseOf(run.text, run.pieces, notProse, filler)
}

export function attachProofreading(root: HTMLElement, edits: ProofreadEdits): { detach(): void } {
  if (!marksSupported()) return { detach() {} }

  const marked = new Map<string, Marked[]>()
  const changed = new Set<HTMLElement>()
  const asked = new Set<string>()
  /** Blocks the person has typed in, by id: the only ones grammar is asked about. */
  const typedIn = new Set<string>()
  const grammarAsked = new Set<string>()
  let everything = true
  let timer: number | null = null
  let typing: { id: string; end: number } | null = null
  let rest: number | null = null
  let grammarRest: number | null = null
  let quietUntil = 0
  let grammarQuietUntil = 0
  let detached = false

  const leaves = () => [...root.querySelectorAll<HTMLElement>(`${LEAF_SELECTOR}[data-node]`)]

  function clear(id: string, kind?: MarkKind) {
    const kept: Marked[] = []
    for (const entry of marked.get(id) ?? []) {
      if (kind === undefined || entry.kind === kind) unmark(entry.kind, entry.range)
      else kept.push(entry)
    }
    if (kept.length > 0) marked.set(id, kept)
    else marked.delete(id)
  }

  /**
   * Draws one kind of mark for a block. A stretch with hidden syntax inside it could not be replaced without
   * breaking the syntax, so it is not offered.
   */
  function draw(leaf: HTMLElement, run: Run, kind: MarkKind, found: Array<Omit<Marked, 'kind' | 'range' | 'word'>>) {
    const id = leaf.dataset.node!
    clear(id, kind)
    const next = marked.get(id) ?? []
    for (const entry of withoutWordBeingTyped(found, typing?.id === id ? typing.end : null)) {
      if (entry.end > run.text.length || !sourceSpan(run.pieces, entry.start, entry.end)) continue
      const range = rangeOver(run, entry.start, entry.end)
      mark(kind, range)
      next.push({ ...entry, kind, range, word: run.text.slice(entry.start, entry.end) })
    }
    if (next.length > 0) marked.set(id, next)
  }

  /**
   * Draws a block's grammar marks from an answer. Where the grammar fix and a misspelling are the same word, the
   * word keeps its one spelling mark and the grammar fix leads its menu: the model read the sentence, the
   * dictionary did not.
   */
  function drawGrammar(leaf: HTMLElement, run: Run, prose: string, fixes: Fix[], misspelled: Finding[]) {
    const id = leaf.dataset.node!
    const shown = fixes.filter((fix) => !dismissed.has(dismissal(id, prose.slice(fix.start, fix.end), fix.replacement)))
    draw(
      leaf,
      run,
      'grammar',
      shown
        .filter((fix) => !misspelled.some((finding) => overlaps(finding, fix)))
        .map((fix) => ({ start: fix.start, end: fix.end, fixes: [fix.replacement] })),
    )
    draw(
      leaf,
      run,
      'spelling',
      misspelled.map((finding) => {
        const better = shown.find((fix) => fix.start === finding.start && fix.end === finding.end)?.replacement
        const others = finding.suggestions.filter((suggestion) => suggestion !== better)
        return { start: finding.start, end: finding.end, fixes: better ? [better, ...others] : others }
      }),
    )
  }

  /** Draws what is known and asks about the rest. Marks already drawn stay until their block's answer arrives. */
  function check() {
    timer = null
    if (detached || !switches) return
    const { spelling, grammar } = switches
    const all = everything
    const targets = all ? leaves() : [...changed].filter((leaf) => leaf.isConnected && root.contains(leaf))
    everything = false
    changed.clear()
    if (all) {
      const present = new Set(targets.map((leaf) => leaf.dataset.node!))
      for (const id of Array.from(marked.keys())) if (!present.has(id)) clear(id)
    }
    const unknown: string[] = []
    for (const leaf of targets) {
      const id = leaf.dataset.node!
      const run = blockRun(leaf)
      const prose = proseIn(leaf, run, ' ')
      if (prose === null) {
        clear(id)
        continue
      }
      // With Sky's spelling off there is nothing to ask: the browser's own check marks the words.
      const findings = spelling ? spellings.get(prose) : []
      if (!findings) {
        if (!asked.has(prose)) unknown.push(prose)
        continue
      }
      const read = proseIn(leaf, run, LEFT_OUT)!
      const fixes = grammar ? grammars.get(read) : undefined
      if (fixes) drawGrammar(leaf, run, read, fixes, findings)
      else {
        // No grammar answer for this text: an edit made the old one stale, unless one is on its way.
        if (!grammar || !typedIn.has(id) || performance.now() < grammarQuietUntil) clear(id, 'grammar')
        draw(
          leaf,
          run,
          'spelling',
          findings.map((finding) => ({ start: finding.start, end: finding.end, fixes: finding.suggestions })),
        )
      }
    }
    if (unknown.length > 0 && performance.now() >= quietUntil) void ask([...new Set(unknown)])
  }

  async function ask(texts: string[]) {
    for (const text of texts) asked.add(text)
    let heard = false
    for (let at = 0; at < texts.length; at += BATCH) {
      const batch = texts.slice(at, at + BATCH)
      const findings = await checkSpelling(batch)
      for (const text of batch) asked.delete(text)
      if (detached) return
      if (!findings) {
        // No answer: the marks stay as they are, and the service is not asked again on every keystroke.
        quietUntil = performance.now() + QUIET_AFTER_FAILURE_MS
        for (const text of texts.slice(at + BATCH)) asked.delete(text)
        break
      }
      heard = true
      if (spellings.size > REMEMBERED) spellings.clear()
      for (const [index, text] of batch.entries()) spellings.set(text, findings[index] ?? [])
    }
    if (!heard) return
    if (!working) {
      working = true
      // Sky's marks are up: the browser's own would mark the same words a second time.
      if (switches?.spelling) for (const editor of attached) editor.root.spellcheck = false
    }
    // The blocks may have changed while the service was asked; draw the ones that still read as they did.
    everything = true
    schedule(0)
  }

  /** Sends each block the person typed in to the grammar check, unless its text already has an answer. */
  function checkGrammarNow() {
    grammarRest = null
    if (detached || !switches?.grammar || performance.now() < grammarQuietUntil) return
    for (const id of typedIn) {
      const leaf = elementFor(root, id)
      if (!leaf) {
        typedIn.delete(id)
        continue
      }
      const read = proseIn(leaf, blockRun(leaf), LEFT_OUT)
      if (read === null || read.length > GRAMMAR_MAX_CHARS || grammars.has(read) || grammarAsked.has(read)) continue
      void askGrammar(leaf, read)
    }
  }

  async function askGrammar(leaf: HTMLElement, read: string) {
    grammarAsked.add(read)
    const fixes = await checkGrammar(read)
    grammarAsked.delete(read)
    if (detached) return
    if (fixes) {
      if (grammars.size > REMEMBERED) grammars.clear()
      grammars.set(read, fixes)
    } else {
      // Skipped, or no answer: nothing is marked, and the next pause in this block asks again after a while.
      grammarQuietUntil = performance.now() + QUIET_AFTER_FAILURE_MS
    }
    changed.add(leaf)
    schedule(0)
  }

  function schedule(delay: number) {
    if (timer !== null) window.clearTimeout(timer)
    timer = window.setTimeout(check, delay)
  }

  function restForGrammar() {
    if (grammarRest !== null) window.clearTimeout(grammarRest)
    grammarRest = window.setTimeout(checkGrammarNow, GRAMMAR_REST_MS)
  }

  /** The collapsed caret as an offset in its block's visible text. */
  function caret(): { leaf: HTMLElement; id: string; end: number } | null {
    const selection = document.getSelection()
    if (!selection || !selection.isCollapsed || selection.rangeCount === 0) return null
    const node = selection.anchorNode
    if (!(node instanceof Text) || !root.contains(node)) return null
    const leaf = node.parentElement?.closest<HTMLElement>(LEAF_SELECTOR)
    if (!leaf?.dataset.node || !root.contains(leaf)) return null
    const run = blockRun(leaf)
    const at = run.nodes.indexOf(node)
    return at === -1 ? null : { leaf, id: leaf.dataset.node, end: run.pieces[at]!.at + selection.anchorOffset }
  }

  /** The word being typed is finished: draw its block again, now with every finding. */
  function settle() {
    if (rest !== null) window.clearTimeout(rest)
    rest = null
    if (!typing) return
    const leaf = elementFor(root, typing.id)
    typing = null
    if (leaf) changed.add(leaf)
    schedule(0)
  }

  const onInput = () => {
    const now = caret()
    typing = now ? { id: now.id, end: now.end } : null
    if (rest !== null) window.clearTimeout(rest)
    rest = typing ? window.setTimeout(settle, TYPING_REST_MS) : null
    if (now) typedIn.add(now.id)
    restForGrammar()
  }

  const onSelection = () => {
    if (!typing) return
    const now = caret()
    if (!now || now.id !== typing.id || now.end !== typing.end) settle()
  }

  function at(x: number, y: number): { id: string; entry: Marked } | null {
    for (const [id, entries] of marked) {
      for (const entry of entries) if (onMark(entry.range.getClientRects(), x, y)) return { id, entry }
    }
    return null
  }

  function fix(id: string, entry: Marked, replacement: string) {
    const leaf = elementFor(root, id)
    if (!leaf) return
    const run = blockRun(leaf)
    const span = sourceSpan(run.pieces, entry.start, entry.end)
    // The block was rewritten since the word was marked: its next check marks what is there now.
    if (!span || run.text.slice(entry.start, entry.end) !== entry.word) return
    const edit = { blockId: id, ...span, expect: run.markdown.slice(span.start, span.end) }
    if (edits.replaceText([edit], replacement) === 0) return
    const after = span.start + replacement.length
    edits.selectText({ blockId: id, start: after, end: after })
    // A fix is the person's writing too: the paragraph as it now reads gets its own grammar check.
    typedIn.add(id)
    restForGrammar()
  }

  async function learn(word: string): Promise<string | null> {
    const why = await addWord(word)
    if (why !== null) return why
    spellings.clear()
    for (const editor of attached) editor.recheck()
    return null
  }

  function open(hit: { id: string; entry: Marked }) {
    const { id, entry } = hit
    const grammar = entry.kind === 'grammar'
    openMenu(entry.range.getBoundingClientRect(), {
      label: `${grammar ? 'Grammar' : 'Spelling'}: ${entry.word.trim()}`,
      fixes: entry.fixes.map((replacement) => ({
        label: replacement === '' ? `Remove “${entry.word.trim()}”` : replacement,
        apply: () => fix(id, entry, replacement),
      })),
      other: grammar
        ? {
            label: 'Dismiss',
            run: async () => {
              const [replacement] = entry.fixes
              if (replacement !== undefined) dismissed.add(dismissal(id, entry.word, replacement))
              for (const editor of attached) editor.recheck()
              return null
            },
          }
        : { label: `Add “${entry.word}” to dictionary`, run: () => learn(entry.word) },
    })
  }

  const onClick = (event: MouseEvent) => {
    const hit = at(event.clientX, event.clientY)
    if (hit) open(hit)
  }

  const onContextMenu = (event: MouseEvent) => {
    const hit = at(event.clientX, event.clientY)
    if (!hit) return
    // On a marked word the fixes take the place of the browser's menu, as its own spell check did.
    event.preventDefault()
    open(hit)
  }

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const element = record.target instanceof Element ? record.target : record.target.parentElement
      const leaf = element?.closest<HTMLElement>(LEAF_SELECTOR)
      // A change inside a block is that block's; anything else added, removed or redrew whole blocks.
      if (leaf && root.contains(leaf)) changed.add(leaf)
      else everything = true
    }
    schedule(CHECK_DELAY_MS)
  })
  observer.observe(root, { subtree: true, childList: true, characterData: true })

  const self = {
    root,
    recheck() {
      everything = true
      schedule(0)
    },
    /** The switches are known, or one was flipped: drop the marks of a check that is off, and check again. */
    follow() {
      for (const id of Array.from(marked.keys())) {
        if (!switches?.spelling) clear(id, 'spelling')
        if (!switches?.grammar) clear(id, 'grammar')
      }
      // With Sky's spelling off the browser's own check is the only one, so it comes back.
      root.spellcheck = !(working && switches?.spelling)
      everything = true
      schedule(0)
    },
  }
  attached.add(self)
  listenForSwitches()
  if (switches) self.follow()
  else learnSwitches()
  root.addEventListener('input', onInput)
  root.addEventListener('click', onClick)
  root.addEventListener('contextmenu', onContextMenu)
  document.addEventListener('selectionchange', onSelection)
  schedule(0)

  return {
    detach() {
      if (detached) return
      detached = true
      observer.disconnect()
      attached.delete(self)
      root.removeEventListener('input', onInput)
      root.removeEventListener('click', onClick)
      root.removeEventListener('contextmenu', onContextMenu)
      document.removeEventListener('selectionchange', onSelection)
      if (timer !== null) window.clearTimeout(timer)
      if (rest !== null) window.clearTimeout(rest)
      if (grammarRest !== null) window.clearTimeout(grammarRest)
      for (const id of Array.from(marked.keys())) clear(id)
      closeMenu()
      root.spellcheck = true
    },
  }
}
