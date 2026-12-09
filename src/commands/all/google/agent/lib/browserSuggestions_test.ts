import type { Page } from 'playwright'
import { assert, test } from '#test'
import {
  editWindow,
  insertSuggestedText,
  suggestedTextHtml,
  suggestionAsListed,
  wrongSuggestion,
} from './browserSuggestions.ts'

test('editWindow', () => {
  assert({
    given: 'a word swap inside shared context',
    should: 'trim the shared prefix and suffix down to the word',
    expected: { caretAdvance: 4, selectCount: 3, typeText: 'dog' },
    actual: editWindow('the cat sat', 'the dog sat'),
  })

  assert({
    given: 'a pure insertion (replacement contains the whole anchor)',
    should: 'select nothing and type only the new text',
    expected: { caretAdvance: 6, selectCount: 0, typeText: 'new ' },
    actual: editWindow('alpha beta', 'alpha new beta'),
  })

  assert({
    given: 'an empty replacement',
    should: 'select the whole anchor and type nothing',
    expected: { caretAdvance: 0, selectCount: 11, typeText: '' },
    actual: editWindow('hello world', ''),
  })

  assert({
    given: 'text appended after the anchor',
    should: 'advance past the whole anchor',
    expected: { caretAdvance: 5, selectCount: 0, typeText: '!' },
    actual: editWindow('Hello', 'Hello!'),
  })

  assert({
    given: 'overlapping repeats',
    should: 'never count the same characters as both prefix and suffix',
    expected: { caretAdvance: 2, selectCount: 1, typeText: '' },
    actual: editWindow('aaa', 'aa'),
  })
})

test('suggestionAsListed', () => {
  assert({
    given: 'a word swap inside shared context',
    should: 'expect the old word deleted and the new one inserted',
    expected: { deletes: 'cat', inserts: 'dog' },
    actual: suggestionAsListed('the cat sat', 'the dog sat'),
  })

  assert({
    given: 'a pure insertion',
    should: 'expect nothing deleted',
    expected: { deletes: '', inserts: 'new ' },
    actual: suggestionAsListed('alpha beta', 'alpha new beta'),
  })

  assert({
    given: 'an empty replacement',
    should: 'expect the whole anchor deleted and nothing inserted',
    expected: { deletes: 'hello world', inserts: '' },
    actual: suggestionAsListed('hello world', ''),
  })
})

test('wrongSuggestion', () => {
  const asked = { deletes: 'quiet', inserts: 'calm and bright' }

  assert({
    given: 'the asked suggestion among the ones that appeared',
    should: 'find nothing wrong',
    expected: null,
    actual: wrongSuggestion(asked, [
      { deletes: 'old', inserts: 'new' },
      { deletes: 'quiet', inserts: 'calm and bright' },
    ]),
  })

  assert({
    given: 'no new suggestion at all',
    should: 'leave that to the caller',
    expected: null,
    actual: wrongSuggestion(asked, []),
  })

  assert({
    given: 'a suggestion that deletes the span but inserts a lone space',
    should: 'say what landed and what was asked',
    expected:
      'the new pending suggestion deletes "quiet" and inserts " "; it should delete "quiet" and insert "calm and bright"',
    actual: wrongSuggestion(asked, [{ deletes: 'quiet', inserts: ' ' }]),
  })

  assert({
    given: 'the right text with its first space missing',
    should: 'report it as wrong',
    expected:
      'the new pending suggestion deletes "" and inserts "and more"; it should delete "" and insert " and more"',
    actual: wrongSuggestion({ deletes: '', inserts: ' and more' }, [{ deletes: '', inserts: 'and more' }]),
  })

  assert({
    given: 'a non-breaking space asked for and an ordinary one landed',
    should: 'find nothing wrong — Docs converts it on paste',
    expected: null,
    actual: wrongSuggestion({ deletes: '', inserts: 'Section 5' }, [{ deletes: '', inserts: 'Section 5' }]),
  })
})

test('suggestedTextHtml', () => {
  const wrap = (inner: string) => `<meta charset="utf-8"><span style="white-space:pre-wrap;">${inner}</span>`

  assert({
    given: 'text with markup characters, quotes and a double space',
    should: 'escape the markup and leave everything else as written',
    expected: wrap(`a &#60;b&#62; &#38; "c"  it's`),
    actual: suggestedTextHtml(`a <b> & "c"  it's`),
  })

  assert({
    given: 'text that opens and ends with a space',
    should: 'guard the opening space — Docs drops an ordinary one there — and keep the closing one',
    expected: wrap('&nbsp;and more '),
    actual: suggestedTextHtml(' and more '),
  })

  assert({
    given: 'a lone space',
    should: 'guard it',
    expected: wrap('&nbsp;'),
    actual: suggestedTextHtml(' '),
  })

  assert({
    given: 'lines with spaces on both sides of each break',
    should: 'guard the space before and after every line break',
    expected: wrap('one&nbsp;<br>&nbsp; two&nbsp;<br><br>&nbsp;three '),
    actual: suggestedTextHtml('one \n  two \n\n three '),
  })
})

test('insertSuggestedText pastes once and types nothing after it', async () => {
  const typed: string[] = []
  const pasted: unknown[] = []
  const keyboard = new Proxy(
    {},
    {
      get: (_target, method) => async (text: string) => {
        typed.push(`${String(method)}: ${text}`)
      },
    },
  )
  // An editor that takes a paste without preventDefault reports nothing back.
  const page = {
    evaluate: async (_fn: unknown, flavors: unknown) => {
      pasted.push(flavors)
    },
    keyboard,
  } as unknown as Page

  await insertSuggestedText(page, " and 'more'")

  assert({
    given: 'an editor that does not say whether it took the paste',
    should: 'hand it the text once, as plain text and HTML, and never type it a second time',
    expected: {
      pasted: [{ plain: " and 'more'", html: suggestedTextHtml(" and 'more'") }],
      typed: [],
    },
    actual: { pasted, typed },
  })
})
