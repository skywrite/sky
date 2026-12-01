---
created: 2026-11-30
updated: 2026-11-30
---

# Proofreading

Every rich text input in the web app is proofread: the chat's input, a journal, a note, a file, a whiteboard's text,
the day's Most Important draft, an import's action items and the prompt editor in Settings.
They all mount the one editor (`web/client/editor/wysiwyg`), and the editor attaches proofreading itself.
A new input that mounts the editor gets it without asking.

Spelling is checked by [Harper](https://github.com/automattic/harper), inside the service.
Grammar is checked by a language model, Qwen on Cerebras, and is skipped whenever that model is down or slow.

## The pieces

- `lib/proofread/spelling.ts` owns the engine: Harper on a thread of its own, the words it is taught, and the rule for
  what is worth marking.
- `lib/proofread/grammar.ts` asks the model for a corrected paragraph, and `fixes.ts` turns the corrected text back
  into the words that changed.
  The prompt is `prompts/grammar.prompt.md`.
- `service/handler/proofread/mod.ts` is the route the page calls: paragraphs in, findings and fixes out, and a word
  added to the dictionary.
- `web/client/editor/proofread/` is the page's side: which blocks to ask about, where the marks are drawn, and the menu
  a marked word opens.

## How a check runs

1. A block changes.
   A third of a second later the page reads it as a reader sees it.
   Stretches the editor already keeps the browser's spell check out of (`spellcheck="false"`: inline code, a link's
   words, code blocks, front matter) are blanked with spaces, so every offset stays where it was.
2. The page posts the texts it has no answer for to `/proofread/_api/spelling`.
   Answers are remembered by text, so an unchanged paragraph is never asked about twice.
3. The service hands them to Harper's thread and drops the findings that are not prose words (`worthMarking`).
4. The page draws a mark under each finding with the CSS Custom Highlight API, as find does.
   Nothing is added to the DOM.
   The editor compares each block's DOM with its own rendering to decide whether to repaint, and an inserted `<span>`
   would read as a change on every keystroke.
5. A click or a right-click on a marked word opens its fixes.
   A fix goes in through the editor's `replaceText`, so it is one undo step and the Markdown around it is untouched.

Grammar runs beside it, on a slower clock:

1. The person types in a block and then rests for 0.9 seconds.
2. The page posts that block's text to `/proofread/_api/grammar`.
   Only blocks typed in since the input opened are ever sent: opening a document sends nothing.
   Code and a link's words are filled with `█`, so the model reads a sentence with something left out and not one
   with a word missing.
3. The service asks the model for the corrected text and compares it with the original word by word (`fixesBetween`).
4. Each changed word is marked in a second color, and its menu offers the model's word and Dismiss.
   Where the model and Harper mark the same word, the word keeps its one spelling mark and the model's fix leads the
   menu: the model read the sentence and the dictionary did not.

## Decisions

### Harper runs in the service

Harper's engine is a 20 MB WebAssembly file, about 7.6 MB compressed, and the package is 96 MB on disk.
In the browser that is a download for every device, the phone included.
In the service it loads once: about 0.4 seconds to start and about 250 MB of memory, measured under Bun 1.4.4.
After that a paragraph checks in about a millisecond and a 3,600-word document in about 100 ms.

The engine has a thread of its own (`spellingWorker.ts`), started by the first check and kept.
With Harper on that thread, the service's own thread never stalled more than 7 ms during a long check.
Nothing a person writes leaves the Mac for spelling.

### Why Harper only spells

Every Harper rule is off except `SpellCheck`.
Its grammar rules were tried on five made-up sentences holding 21 planted mistakes and caught 7.
Agreement errors such as "the team have not send the report" passed untouched.
Its other rules are style advice ("ok" should be "okay", spell out "asap"), which is noise in a note or a chat.
Grammar belongs to a language model; see [Grammar goes to Qwen on Cerebras](#grammar-goes-to-qwen-on-cerebras).

With only `SpellCheck` on, the smaller engine file (`harper.js/slimBinary`) gives the same findings as the full one in
about 70 MB less memory, so that is the one loaded.

### What counts as a known word

Harper is taught three lists when it starts, through `importWords`:

- the words inside the notebook's names: its people, organizations and projects, read again every five minutes;
- everyday shorthand its dictionary lacks in lowercase (`everydayWords.ts`): it knows `OK` and `API`, and marks `ok`
  and `api`;
- the words the person added from an editor, kept in `state/proofread/words.json` under the user-data directory.
  They are a feature's record, so they live in state and never in the notebook.

A capitalized word never excuses its lowercase twin.
After `Zephyrnet` is taught, `zephyrnet` is still marked, with `Zephyrnet` as its first fix.

### What is never marked

Harper reads plain text, so it also marks the pieces of things that are not words.
`worthMarking` drops a finding with a digit in it, one in capitals, one glued to a dot (`notes.md`), a slash or an
underscore, and one after `@` or `#`.
Words in capitals are left alone as word processors leave them: they are mostly acronyms no dictionary has met.

### Fixes are picked, never applied

Harper ranks fixes by letter distance and by how common a word is, without reading the sentence.
The intended word is usually first and sometimes second, so the menu shows the top three and the person picks.

### Grammar goes to Qwen on Cerebras

The owner chose Qwen on Cerebras for its speed, and ruled that when it is down the check is skipped (2026-11-30).
There is no second model to fall back to.
A failed call, a missing key and an answer slower than 2 seconds all end the same way: nothing is marked, nothing is
retried, and the page leaves the service alone for 30 seconds.

The call runs at `medium` thinking, not the preset's `high`.
Measured on ten made-up sentences, 30 calls a level:

| Thinking | Fully right | Typical | Slowest |
| --- | --- | --- | --- |
| none | 19 of 30 | 0.17 s | 1.4 s |
| low | 26 of 30 | 0.28 s | 1.6 s |
| medium | 29 of 30 | 0.34 s | 1.0 s |
| high | 27 of 30 | 0.29 s | 3.4 s |

At `high` one answer in ten took over 1.8 seconds, because the model thinks for up to 2,500 tokens about a sentence.
With thinking off it left mistakes in a third of its answers.
The preset itself is not changed, and neither is the table of effort levels the chat's picker reads
(`universal/ai/effort.ts`): `grammar.ts` copies the preset and sets the level on its own copy.

The model returns the whole corrected paragraph, which is what it does most reliably.
`fixesBetween` then finds the words that differ.

- Each changed word is its own fix, so a misspelling can be taken without the grammar beside it.
- Punctuation and spacing changes are not fixes.
- A change of capitals alone is dropped (`worthOffering`): casual writing starts sentences small on purpose.
- When more than four words in ten changed, the model rewrote the text, and nothing is offered.

With the prompt as shipped, seven made-up sentences each got the same answer three runs out of three, in 0.2 to 1
second, and a clean casual line ("ok so what's the plan for tomorrow? lmk asap") came back untouched.
The model is conservative: it leaves "the team have", which British English accepts.

### Each check has a switch

Settings › Me › Spelling & grammar holds two switches, saved as `proofread.spelling` and `proofread.grammar` in the
config file.
Both start on.

- The page asks `/proofread/_api/settings` before it checks anything, and checks nothing until it has the answer.
- With spelling off the page asks for no findings and leaves `spellcheck` alone, so the browser's own check stays.
- With grammar off the route answers "skipped" without calling the model, whatever a page asks.
  The promise that nothing is sent lives in the service, not in the page.
- A switch saved in Settings announces itself with the app's `sky:setting-changed` event, and every open input
  follows at once.
  A tab that was in the background asks again when it comes back.

Grammar needs a Cerebras key.
Without one every check is skipped, and the Settings page says so beside the switch with a way to add the key.

### The browser's own check steps aside

Once the service has answered, the page sets `spellcheck="false"` on the input, so a word is not marked twice.
A browser without the Highlight API, or a service that has not answered, leaves the browser's check in charge.

The word still being typed is not marked until the caret leaves it or the person rests for 1.2 seconds.
The browser's own check waits for the end of a word in the same way.

## Notes

- 2026-11-30: the two switches added to Settings.
- 2026-11-30: grammar added, on Qwen 3.8 at Cerebras.
- 2026-11-30: built on Harper 3.2.0.
  With only `SpellCheck` on, the slim and full engine files gave identical findings on a 3,660-word document.
