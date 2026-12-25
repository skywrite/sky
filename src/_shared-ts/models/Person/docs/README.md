---
created: 2026-08-29
updated: 2026-12-24
---

# Person profiles — what the AI may write, and how it must read

`people/<year>/<xx>/<Name>.md` is the notebook's CRM. Every profile is
hand-authored space. On an `ai:chat` save or a transcript-backed `meeting:new`,
separate model calls read the finished text for ordinary facts and priorities.
This module applies the proposed edits. Nothing else writes
to a profile from the AI side.

Pieces:

- `format.ts` — the format law: the knobs and the line mechanics.
- `names.ts` — the `name:` list order (preferred, optional legal, others) and legal-name rule.
- `write.ts` — the ops, the section surgery, the applier, the 👤 outcomes.
- `subjects.ts` — which profiles ride the prompt (name matching, namesakes).
- `lib/notebook/enrich/distillPersonFacts.ts` — the schema and the prompt.
  It asks; it never writes.
- `lib/notebook/enrich/distillPersonPriorities.ts` extracts stated and inferred priorities and verifies their quotes.

## Model and source evidence

Person curation runs on Opus 5.6 (`OPUS` in `ai/models.ts`), independently of
the `fast` role used by other extractors.
Nobody waits on a save or an import, so it does not run on a speed tier.
Its request timeout is three minutes.

- Chats supply every visible word of every turn, with speaker labels and
  notebook timestamps where available. There is no per-turn or head/tail
  clipping. Classifier and memory packing remain separate.
- Meetings supply the complete corrected transcript returned by the
  pipeline, plus the confirmed attendees, related names, and meeting date.
  The generated write-up is not the profile's evidence.
- The API's context limit still applies. A request that exceeds it abstains
  through the logged model-error path; source text is never silently cut to
  make a profile update fit.

The prompt accepts new chat facts only from user statements, corrections,
or explicit confirmations. Assistant replies are reading context, not
evidence. Meeting opinions and secondhand reports keep their attribution;
possibilities and proposed handoffs never become established facts. Source
dates and qualifications survive. The fact extractor checks the ordinary profile sections for an existing fact.

These are extraction instructions, not semantic guarantees in the writer.
The writer enforces structure, caps, quoted replacements, exact dedupe, and
the concurrency rules below. The reasoning is in
[2026-09-06 — complete sources for person updates](2026-09-06-complete-sources-for-person-updates.md).

## The shape of a profile

Frontmatter, then `# Name`, then `##` sections.

| Part | Owner | What the AI may do |
| --- | --- | --- |
| `## Overview` | AI | Rewrite wholesale when unchanged since discovery. Bullets, 6 lines at most. Identity and established relationship or engagement changes. |
| `## Background` | hand + AI | Append a bullet. Replace one quoted line. |
| `## Family` | hand + AI | Same. |
| `## Info` | hand + AI | Same. |
| `## What This Person Cares About` | hand + AI | Append or correct a stated or inferred priority, with a short quotation of its evidence. |
| `## Notes` | hand | Nothing. The People page files notes here under a `### YYYY-MM-DD` heading per day, newest day first. |
| Lead prose under `# Name`, `###` sub-sections, dated or one-off sections | hand | Nothing. Passes through verbatim. |
| `location`, `title`, `org` | hand + AI | Fill when empty. Never overwrite. A location is written only as a saved place's reference; one that names no saved place is skipped. |
| `sites:` | hand + AI | Add a URL, deduped. |
| `email:`, `phone:` | hand | Nothing. A value, a list, or `personal:` and `business:` lines holding either. Captures match a sender's address or number against them, so a message from that number is filed under this record's name on every network (`lib/beeper/senders.ts`). |
| `name:` list | hand + AI | Ordered `[preferred, legal, ...others]`; see [Name order](#name-order). Move a name to index 0 on explicit "goes by" evidence while keeping the legal name at index 1. Drop nothing. |
| `updated:` | AI | Stamped with today when any op applies. |

New person files include the priorities heading.
An older file gains it when a meeting or saved chat first supplies evidence of a priority.
For example, repeated questions about rolling back a launch can suggest that recoverability matters to someone.
Sky marks that reading **Inferred**. A later explicit confirmation can replace it with a **Stated** entry.
Both carry a short quotation checked against the user's chat turns or the corrected meeting transcript.

Priorities use a separate model call and a separate allowance for edits.
The ordinary fact extractor receives its usual profile sections with the priorities section omitted.
It can still record a career change or a standing preference from the same passage and apply it before priorities finish.

## Name order

A profile's `name:` list follows a positional order (`names.ts`):

1. **Preferred name** (index 0): what people call them, written as a full name (for example, `Matt Bell`).
   Sky uses it as the profile title and writes it into tagged notes.
2. **Legal name** (index 1, optional): their full legal name when different (for example, `Matthew James Bell`).
3. **Everything else** (index 2+): nicknames and initials (`MB`), accent or punctuation variants (`Jose Ruiz`), and
   titled forms (`Dr Ann Bell`).

When a profile holds only one name, it serves as both preferred and legal.
Because slot 1 is positional and many profiles have no separate legal name, `isLegalName` treats index 1 as a legal
name only when it has two or more words, is not the preferred name spelled differently (ignoring accents, case, and
punctuation), is at least as long as the preferred name, has no title (`Dr`, `Mr`, `Mrs`, `Ms`), and does not end in
a single initial (`Ann B`).
Entries that fail any check remain in the other names list.

Reordering via the `preferred-name` op or the editor's "Make preferred" action moves the chosen name to index 0 while
keeping an existing legal name at index 1 (or moving a qualifying outgoing preferred name into index 1).

## The format law

Why: a profile is read by a human with a short attention span. A 200-word
paragraph is not a profile. Ruled 2026-08-29; the narrative is in
`2026-08-29-profiles-read-as-walls.md`.

The rules. Enforced in `format.ts` and `write.ts`, not only asked for in
the prompt:

- One fact per line, written as a bullet.
- At most `MAX_WORDS_PER_LINE` (15) words per line. Counted on whitespace.
- `## Overview` holds at most `MAX_OVERVIEW_LINES` (6) lines.
- Ordinary facts are normalized before the cap check (`toFactLines`). Heading
  lines drop. A line that is only a section name drops (a heading echo).
  List markers strip. Each line splits on `; ` and on sentence ends.
  Abbreviations do not split: `Dr.`, `St.`, `Jan.`, `U.S.`, `e.g.`, single
  initials. Splitting never rewords, with one exception: a cut piece that
  starts with two lowercase letters gets a capital (`iPhone` stays).
- A priority keeps its label, interpretation and supporting quote together on one line under the same word cap.
- A line over the cap is refused, never trimmed. For an Overview the whole
  op is refused and the current Overview stays. For a note or a replace,
  that op is refused.
- Every refusal is visible. The 👤 line says `skipped: over 15 words: "…"`
  or `skipped: 7 lines, cap 6`.

To tweak:

- A cap: change the constant in `format.ts`. The schema descriptions, the
  prompt, and the applier all read it.
- What counts as a sentence end or an abbreviation: `SENTENCE_END` and
  `ABBREVIATIONS` in `format.ts`.
- The prompt's wording: `personFactsPrompt` in the distiller.

Asked for in the prompt but not enforced: no em-dash chains (splitting on
dashes would mangle names and asides), tense, plain words.

## Dedupe and replace

Line key: list marker off, trailing period or bang off, lowercased,
trimmed. Two lines with the same key are the same line.

- `note`: each resulting line dedupes against every line in the section,
  sub-sections included. All duplicates → `skipped: already noted`.
- `replace`: `old` must key-match one whole existing line in the named
  section. No match → `skipped: old line not found`. A heading →
  `skipped: old line is a heading`. Same text → `skipped: unchanged`. The
  new line lands as a bullet where the old one stood.
- `overview`: an identical section body skips as unchanged, without a save
  or an `updated:` bump.

## Where new lines go

- `overview`: replaces the section body. Created as the first section when
  missing.
- `note`: inside the section's own body, above the first `###` sub-heading.
  Consecutive bullets stay one list. After prose, a blank line separates.
- A section that does not exist yet is created at the end.

## Cleanups on touch

Value-preserving, and only when at least one op applied. A save where
every op skips writes nothing.

- Heading canonicalization: `Family / Relationships` → `Family`, `Contact`
  or `Links` → `Info`, `About` → `Background`. Same-named sections merge,
  later content appended to earlier.
- Heading echo: a section whose first line is just its own heading name
  loses that line.
- Frontmatter re-serialized in the standard field order. `who:` → `name:`.
  Tags normalized to the `;` string.
- Blank-line spacing between sections normalized. Line content passes
  through verbatim.

## Guarantees and their limits

- Outside Overview, a replaced line must be quoted. Heading echoes also
  disappear during normalization on touch.
- The Overview rewrite is asked to carry every still-true fact. That is a
  prompt promise, not a code check. If preserving those facts would exceed
  the cap, the prompt asks for no rewrite. Meeting agendas, metrics,
  deadlines, and one-off tasks stay in their source records.
- Hand content is never reformatted. Old paragraph lines stay paragraphs.
  New lines are bullets. A section can hold both.

## Caps and conflicts

- Each pass allows 8 people per save and 10 ops per person. The fact pass also allows
  6 unlisted lines (the excess folds into one line). Past a cap, ops skip visibly. The per-person cap sits
  above a rich conversation's honest count: overview, three field fills,
  two replaces, a note, a rename is eight.
- Writes go through the service (`DocumentIO`), version-checked. Discovery
  carries the profile text the model saw. An Overview changed since that
  read skips, both before the first write and on retry. Independent safe
  ops re-apply once against fresh content, then yield on a second conflict.

## Who rides the prompt

`subjects.ts` decides which profiles the model sees. Two modes.

Chat (`ai:chat`). The user is the speaker.

- A full name in the text pins its profile.
- A bare first name first checks the records the chat read. When exactly
  one namesake is named in full in the `who:`/`from:`/`to:` of a document
  the context shipped, that one rides alone, whatever the scores say. A
  bare name on a record names no one, and the records never add a profile
  the text doesn't mention. Added 2026-10-11, after a chat about the
  previous night's dinner with Sam put the user's top-scored Sam on the
  table instead of the Sam who was there.
- Otherwise a bare first name resolves by interaction score. The leader
  rides alone when it scores `SCORE_DOMINANCE` (3×) the runner-up. Below
  that the top `PER_HANDLE_LIMIT` (2) ride and the model judges.
- A 0-score namesake never rides beside a scored one. A new profile does
  not change a bare name's resolution until it earns a score.
- A handle counts only capitalized, and not when the text also uses it in
  lowercase.

Meeting (`meeting:new`). The transcript pipeline already matched names
against the contacts list, and the user confirmed the who/rel lists at the
corrections prompt. Those lists are the anchors.

- A full name in who/rel pins its profile, whether or not the summary
  repeats it. `profilesPinnedBy` is the rule: two or more words, every
  word in the alias.
- A bare name in who/rel pins nothing. Not by score. Not as the only
  namesake. Not as an explicit alias.
- A full name in the corrected transcript still rides.
- The pipeline's metadata box prints `Profiles:` (what will be written to)
  and `No match:` (bare or unknown names) before the corrections prompt.
  Retyping the list with a full name pins: `rel: Sam Rivera, Jordan` —
  read verbatim in code (`audio/transcript/lib/typedNameLists.ts`, since
  2026-08-31), never through the model.

Why the split: the score is a prior on the user's own bare names. In a
meeting a bare name usually lives in the attendee's world. Ruled
2026-08-30; the narrative is `2026-08-30-namesake-from-the-other-side.md`.

To tweak: `SCORE_DOMINANCE`, `PER_HANDLE_LIMIT`, `DEFAULT_LIMIT`,
`MIN_NAME_CHARS` in `subjects.ts`. The pin rule is `profilesPinnedBy`; the
pipeline's box reads it too, so the two never disagree.

## Hosts

`ai:chat` (`Chat/ChatStore/save.ts`) and `meeting:new`. Both print the 👤
lines through `formatPersonOpLine`. The chat's context log records the
outcomes. `meeting:new` passes the confirmed who/rel as anchors; the chat
passes none, only the full names on the records its context shipped
(`contextNames`) — the same list its rel resolves bare names against.

## Open

- Pruning and corpus-wide normalize: deferred by ruling. Organize-on-touch
  only.
- AI-written paragraphs from before 2026-08-29 (walls, heading echoes)
  self-heal on the next applied op to that file. A one-off pass over the
  rest is a separate command with its own go.
- `replace` cannot target the lead prose under `# Name` or a dated section.
- Chat discovery keeps the score prior when no record the chat read names
  a namesake. A bare name the user types about someone else's world ("her
  fiancé Sam") still resolves to the user's top-scored Sam unless such a
  record names the right Sam in full.
- A typed `who:`/`rel:` line replaces the whole list — deliberate, and the
  hint says so. There is no add-or-remove-one syntax.
- The unlisted lane screens a bare name against every namesake, so a
  fiancée named Sam reports `profile exists: Sam Rivera` — a dim hint, no
  write.
