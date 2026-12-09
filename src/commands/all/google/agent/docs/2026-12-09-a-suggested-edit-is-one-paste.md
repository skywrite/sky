---
created: 2026-12-09
updated: 2026-12-09
---

# A suggested edit is one paste

Every replacement `suggest_doc_edit` made struck the old text and proposed a single space in its place.
The tool answered `suggested: true` each time.
It was the first real use since 2026-11-22, when text entry moved off the system clipboard: four edits in one
mission, all four wrong, found only by the agent's own `list_doc_suggestions` check at the end.

## What went wrong

- The flow handed Docs the text in a paste event built inside the page, so the person's clipboard is never touched.
  It then read whether Docs had called `preventDefault` to decide whether the paste was taken.
  When it had not, the flow entered the text a second time with CDP `Input.insertText`.
- Docs takes a plain-text paste without calling `preventDefault`.
  So both ran every time.
  Text entered on top of a paste Docs is still applying leaves the selection struck and one space inserted.
- The tool's proof of success was a new pending-suggestion id.
  A wrong suggestion has a new id too.
- The browser test for the paste used a mock editor whose listener calls `preventDefault`.
  It tested the assumption, never Docs.

## What Docs does with entered text

Measured on throwaway documents through the connected browser, suggesting over a selected word.
Each row was read back with `documents.get`.

| How the text is entered | What lands |
|---|---|
| Plain-text paste event, then `Input.insertText` (the shipped path) | Selection struck, one space inserted |
| Plain-text paste event alone | Exact, minus one space at each end; a lone space lands as nothing |
| Paste with `text/plain` and `text/html`, a bare span | Line breaks and runs of spaces collapse to one space |
| The same with `white-space: pre-wrap` on the span | Exact, minus one space opening a line or right before a line break |
| The same with a non-breaking space standing in for those spaces | Exact |
| `Input.insertText` alone | The selection is not struck; a 506-character text lost two characters |
| `keyboard.type` | Autocorrected: curly quotes, an en dash for `--`, © for `(c)` |
| `execCommand('insertText')` in the editor iframe | Nothing |

More that the runs showed:

- Docs calls `preventDefault` on a paste that carries HTML and not on a plain-text one.
  It applies both, so the event's outcome says nothing about whether the text landed.
- The guarded paste was exact for tabs, line breaks, runs of spaces, straight quotes, double hyphens, `<` `>` `&`,
  a lone space, and a 1,280-character text.
- Pasted text takes the formatting around the caret: font, size, weight and color matched the neighboring text.
- A non-breaking space lands as an ordinary one wherever it sits, which is why it works as the guard.
  A suggestion cannot add a real non-breaking space this way.
- One `<p>` per line moved the breaks; `<br>` and a literal newline inside the pre-wrap span both kept them.
- Suggestions one word apart each get their own id.
  Nothing merges, so "the new id" identifies the suggestion a flow made.

## The fix

- `insertSuggestedText` dispatches one paste carrying both flavors (`suggestedTextHtml` builds the HTML) and
  never types after it.
- `suggest_doc_edit` reads the new pending suggestions back and compares their deleted and inserted text with what
  was asked (`suggestionAsListed`, `wrongSuggestion`).
  A mismatch is an error that quotes what landed and what was asked.
  It tells the agent to stop suggesting in that document, name the suggestion so the owner can reject it, and leave
  the remaining changes as comments.
  A non-breaking space asked for and an ordinary one landed counts as a match.

## Rejected

- **The real clipboard.**
  The connected browser shares the person's pasteboard; a suggestion would overwrite what they copied.
- **Deciding by `preventDefault`.**
  That signal is what caused the double entry.
  Only the API read-back knows what landed.
- **`Input.insertText` for everything.**
  It leaves a selection in place, so a replacement would need a separate deletion.
- **Widening the edit so typed text never opens with a space.**
  It lands exactly, but most edits open with a space, and each would strike and retype an unchanged character.
- **Undoing a wrong suggestion from the flow.**
  The flow cannot tell how many undo steps a wrong entry took, and one too many removes an earlier good suggestion.

## Seen, not changed

The editor's find does not match an anchor that includes text a pending suggestion strikes.
The tool's anchor pre-check keeps struck text, so such an anchor passes it and then fails in the browser with
`0 match(es)`; nothing is typed when that happens.

## Verified

- `browserSuggestions_test.ts` — the HTML guards the spaces Docs drops; no text is typed after the paste; a
  suggestion that deleted the span and inserted a lone space is reported as wrong.
- `tools_test.ts` — `suggest_doc_edit` over a stand-in editor: the same wrong suggestion returns the error, and one
  that landed as written returns `suggested: true`.
- `service/handler/http-google-browser-sign-in-e2e_test.ts` — in a real browser, an editor that takes the paste
  without `preventDefault` receives it once and nothing is typed on top.
- `browserSuggestions_e2e_test.ts` (`SKY_GOOGLE_E2E=1`) — three concurrent suggestions on a throwaway document land
  exactly, one of them opening with a space.
- The real tool on a throwaway document: a mid-sentence rewrite, a two-sentence replacement, a bracketed
  placeholder swap and a pure deletion all answered `suggested: true` and read back exactly.
  The first call took about 17 seconds, each later one about 8.
