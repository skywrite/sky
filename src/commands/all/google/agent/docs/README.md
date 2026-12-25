---
created: 2026-08-09
updated: 2026-12-25
---

# google:agent — the mission loop and its reliability ladder

A mission is one `streamText` run (`mod.ts`): `MISSION_PROFILE` — GPT 6.1 Sol
on the Ultrafast tier (`default-gpt-6.1-sol-ultrafast`) at medium effort — with
the agent tools, up to `MAX_STEPS = 48` steps, final text = the report.
`--ai-reasoning` selects another profile, inheriting its effort;
`--ai-effort` overrides effort for the run (`default` inherits the selected
profile's effort, including high for the shipped Ultrafast profile).
Visual reviews of Docs, individual slides, and whole decks use that same
resolved model, effort, and service tier in separate calls with fresh review
context; they do not resolve the shared `vision` role.
A mission executes a brief the chat model already wrote. Measured on one
three-tab brief on 2026-09-06: Opus 5 at xhigh, the default until then,
took 19m28s for 25 steps, 19m05s of it thinking, and built the doc right;
Qwen 3.8 on Cerebras, the default on trial from
[2026-09-03](../../../../../_shared-ts/ai/docs/2026-09-03-cerebras-provider.md),
took 4m49s, probed request formats against the live document one request
per batch, emptied two of three tabs, and ended on a narration that passed
for a report. A create-only mission — including an import — runs without a go, and so does a
read-only one (`--read-only`): `lib/missionWorkspace.ts` withholds every tool
that changes a file, and one the model names anyway refuses. Any other
mission on an existing file asks once per file (`lib/approval.ts`). A mission runs as the account that can open its
target file, or as the work account when it makes something new; one whose
account cannot be resolved stops before it asks
([the account is looked up, not asked](../../docs/2026-10-01-the-account-is-looked-up-not-asked.md)).
Two properties of that loop are non-obvious and load-bearing:

- **A text-only turn ends the mission.** The loop continues only after tool
  calls; prose with no call is taken as the final report. The agent prompt's
  Discipline section bans "narrating a next step" for exactly this reason —
  a model that writes "Let me read the rest" instead of calling the tool has
  just ended its own mission.
- **Deep thinking is visibly silent.** During long thinks the API streams no
  visible parts for minutes — only keep-alive pings prove the transport is
  alive. Anything that equates "no visible parts" with "dead" will execute
  healthy missions (see the [2026-08-09 shakedown](2026-08-09-contract-review-shakedown.md)).
- **Every step replays the whole mission.** The cache breakpoint moves to
  the step's last message before each model call (`prepareStep:
  cacheTailStep`), so the replay is a cache read; without it a mission's
  input grows with the square of its step count
  ([2026-09-03](../../../../../_shared-ts/ai/docs/2026-09-03-cache-tail-every-step.md)).

## Workspace tools and prompts

`lib/missionWorkspace.ts` scopes each model request to shared Drive tools and
the requested Workspace formats. It infers explicit outputs from the opening
instruction, excluding titles, topics and supplied content; an otherwise
unspecified request uses the target file's native or conversion format.
Shared `read_file` can read a source of another format without loading that
format's editing tools. An ambiguous request starts with shared tools only.
This selection is local and adds no classification model call.

`load_workspace_tools` lets the mission enable another format when it actually
needs one, such as Sheets for a native linked chart in Slides. Ordinary deck
text, numbers and diagrams do not create a companion spreadsheet. Prompt
loading completes before a format becomes enabled. The next `prepareStep`
adds both its tool definitions and its instructions; already-loaded prompt
segments remain the same prefix. Failed loads preserve the previous scope.
Unloaded tools also refuse execution if the model guesses their names.

The full tool registry stays local for execution, but the SDK's `activeTools`
filters what reaches the model. Every tool declares its owning format or
shared status, so adding one cannot silently enlarge every request. The
common `agent.prompt.md` is joined only with selected `docs.prompt.md`,
`slides.prompt.md`, `sheets.prompt.md` and `script.prompt.md`. Slide design tokens accompany Slides
only. These files use the normal prompt library and its notebook overrides.
Format-specific instructions belong in their format's prompt.

### Presentation design

The Slides prompt includes `presentation-design.prompt.md` through the prompt library.
It teaches how to choose evidence and composition. The target deck and brief supply the visual identity.
The palettes, typography and page grid in `lib/google/design.ts` fill gaps.

The written guide works by itself.
To opt in to visual examples, map short lowercase technique IDs to paths relative to the media files directory
in the notebook's `ai/slide-examples.json`, for example `{"value-gap": "library/Atlas/comparison.png"}`.
Only include images suitable to send to the mission's model.
Slides loads the index on activation. The model sees IDs and can request up to three previews per mission
with `view_slide_examples`. The tool reads only indexed PNGs under `library/` (no symlinks, up to 8 MiB and
16 million pixels each). It removes metadata and sends previews directly to the model.
These examples never go through Drive staging. Keep them separate from images intended for placement.

## The timeout ladder

Every layer must give up **before** the layer above it loses patience, and
each converts a hang into a typed failure the layer above can route around.
Changing any constant means re-checking the ordering:

| Bound | Where | Converts |
|---|---|---|
| 60s launch (`LAUNCH_TIMEOUT_MS`) | `#lib/google/browserSession.ts` | a wedged persistent-profile launch → flow error |
| 60s warm-browser idle (`WARM_IDLE_MS`) | `#lib/google/browserSession.ts` | a parked browser → closed, owned tab or profile lease released |
| 90s stream idle × 3 (`STREAM_IDLE_MS`) | `#shared/ai/llm/anthropicProvider.ts` → `idleGuardFetch.ts` | a wedged model request → invisible in-place retry (pre-response) or a fast stream error (mid-body) |
| 120s lock wait (`LOCK_WAIT_MS`) | `#lib/google/browserSession.ts` → `#lib/browser/signIn/profile.ts` | another process's turn → `BrowserProfileError`, not a silent queue |
| 120s review budget (`SLIDE_REVIEW_BUDGET_MS`) | `lib/slideReview.ts` | slow slide reviews after a write → those slides reported as not looked at, the write's result intact |
| 150s flow deadline (`FLOW_DEADLINE_MS`) | `#lib/google/browserSession.ts` | a wedged page operation → browser closed under it, queue advances |
| 180s tool timer (`TOOL_TIMEOUT_MS`) | `lib/tools.ts` | any hung tool → an error string the agent routes around |
| 360s stream watchdog (`STREAM_STALL_MS`) | `mod.ts` | a truly dead stream → mission aborted with a files-touched report |

Invariants behind the ordering:

- **flow deadline < tool timer** — a wedged browser flow surfaces as one
  failed tool call, and the closed browser frees the queue; before this,
  one wedge made every queued browser call time out in turn.
- **review budget < tool timer** — a slide write and its reviews answer as
  one tool call. Were the timer to fire with the write already landed, its
  message would invite the agent to send the write again.
- **tool timer < watchdog** — every tool call answers within its window, so
  watchdog-level silence can only mean the model stream itself.
- **idle guard total (≈270s) < watchdog** — the transport gives up, retries,
  and errors before the mission-level abort ever has to fire.
- **warm idle ≤ lock wait** — a process waiting on the profile lock always
  outlasts the idle close that frees it.
- The watchdog counts **raw SSE frames** (`includeRawChunks: true`), so
  pings re-arm it through silent thinks; it starves only when even pings
  stop. A heartbeat line ("Still working — model thinking") prints every
  2 minutes of visible quiet so a long think doesn't read as a hang.

## The warm browser

Browser-hands calls (anchored comments, suggested edits) run through
`withGoogleBrowser`, which shares Sky's core browser connection: an owned
background tab in the connected Brave profile when configured in Settings →
Browser Automation, or Sky's persistent `~/.sky/browser/private-profile/`
under `acquireBrowserProfile` otherwise. One connection stays **warm between
flows** across a mission (`retainGoogleBrowser` folds it when the mission ends,
with a 60s idle bound as backup), avoiding per-comment connection churn.
Editor URLs carry `authuser` for the mission's resolved Google account, and
suggested edits insert text without touching the system clipboard.

## A suggested edit is one paste, read back

`suggest_doc_edit` selects the text it replaces and hands the editor the new text in a single paste event.
The paste carries the text as plain text and as HTML; Docs takes the HTML, which keeps spacing, line breaks and
the formatting around the caret.
Nothing is typed after the paste: Docs applies a paste whether or not it calls `preventDefault`, and text entered
on top of one corrupts the edit.

The flow cannot see what it typed.
The tool reads the new pending suggestion back from the API and compares the text it deletes and inserts with
what was asked.
A suggestion that landed differently is returned as an error that quotes both, never as `suggested: true`
([2026-12-09](2026-12-09-a-suggested-edit-is-one-paste.md)).

## Reading long files

`read_file` returns 40k-char pages; a truncated page ends with a
self-directing marker naming the next offset and, for Docs, the version.
The model passes both when continuing, so pages cannot silently mix revisions.
Reads and outlines reuse the shared [document snapshot](../../docs/README.md#document-snapshots).
`read_file` can include the outline from that same snapshot with
`includeOutline: true`, so content and editing positions need no separate
tool round. The outline covers all tabs even on a single-tab content read;
continuation pages and content-only reads omit it by default.

### Spreadsheet inspection

The first-tab CSV is a preview. For a review use the outline, including hidden tabs, then `get_values` for
bulk reads and `inspect_cells` for the evidence behind an output.
One Sheets grid request keeps the formula or literal, computed value and displayed text together.
An effective value alone can come from a spill or pivot. Treating it as a hardcoded input would misstate the model.

Live Sheets and chat's `inspect_workbook` share the cell representation and range cursor in `lib/spreadsheets/inspection.ts`.
The cursor counts every requested position, including blanks omitted from the result.
Cell references identify direct A1 operands. The agent follows them and verifies which branches apply.
Local XLSX results are cached at export time. The reader checks the worksheet XML because SheetJS can
supply a zero when the file contains a formula without a saved result.

### Apps Script revisions

An `/exec` URL runs code and identifies a deployment.
The Apps Script API needs both the deployment ID and the project ID to identify the published version.
Without an explicit project, Sky checks deployment metadata for up to 20 recent standalone Drive projects.
Bound projects require their editor link or Script ID. A Sheet ID cannot stand in for it.
Google's Apps Script API must be enabled in the Cloud project and in the user's Apps Script settings.
Existing connections need a new grant for the two read-only script scopes.

The agent pins reads to the verified numbered version and labels a separate editor HEAD snapshot for comparison.
Falling back to HEAD could attribute an unpublished change to the running app.
The mission caches source in memory and sends requested excerpts to its model with common credentials masked.
Masking is best effort. The parser inspects syntax without executing project code.

## Document verification

The prompt chooses verification by the change's likely effect. Small text
edits use a guarded write and content read-back; the final batch can return
that read directly with `readBack: "content"` or `"contentAndOutline"`.
The read uses the shared snapshot path after write invalidation finishes,
preserving pagination, edit revisions and the complete notebook copy.
An acknowledged write stays recorded as applied when its follow-up read
fails: the result names `readBackError` and directs recovery to a read,
never a repeated write. New documents and changes that could affect layout
also receive a PDF review. The final content read
serves as the audience read and can include structural verification. Planned
writing and styling finish before these checks, which can run together.
Further reviews follow fixes that affect what was checked. These are agent
workflow instructions, not tool restrictions: explicit visual investigations
can inspect an existing document before editing. Keeping the checks tied to
the change avoids redundant model turns without treating every edit as safe
to verify from text alone.

`create_doc` applies a standard starting style before returning. The preset
in `lib/createDocStyle.ts` combines typography, heading spacing and margins
in guarded batches, preserving content and emphasis. Custom-formatting
missions can opt out with `stylePreset: "none"`. A style failure returns the
already-created file and an incomplete-style warning so recovery cannot
mistake it for a failed creation and make a duplicate. The preset does not
replace the final visual review or apply automatically to existing files.

## A deck is described, then built by code

A new deck is one `compose_slides` call.
The agent describes every slide as a short list of elements: where each sits in points, which named style it
wears, what it says.
`#lib/google/slidesCompose.ts` expands that into the Slides requests and sends them in one write.
The tool adds the speaker notes and returns each slide reviewed.
A slide sent again under its id replaces the old one where it sits, so a fix is the corrected slide and nothing else.

Every position, size, color and word is still the agent's choice; nothing is templated.
What moved to code is the translation: units, field masks, object ids, the order of requests, the notes boxes.
Tables and linked charts are outside the description and go through `batch_update_slides`,
as does a change to a deck that already exists.

A mistake in the description is reported by element before anything is sent.
When Google refuses a write, each slide is sent alone, so the accepted ones land and each refused one names the
element at fault ([2026-12-06](2026-12-06-a-deck-is-described-then-built-by-code.md)).

## Slides are looked at with the write

A slide is looked at by the call that wrote it.
`batch_update_slides` takes an optional `inspect` list of slide ids.
Once the write has landed, those slides are rendered and reviewed a few at a time (`lib/slideReview.ts`),
and every review returns in the write's own result.
A change to an existing deck names the slides its batch touched.
`compose_slides` reviews every slide it builds the same way.

Each slide is rendered once. Two fresh calls share that image and split the six review slots and the same deadline.
The layout reviewer checks for defects. The creative editor gets just the image and its own instructions.
Excluding the brief, notes, examples and other reviews lets the writer compare the editor's first impression with
the intended takeaway. A creative verdict can require a focused revision or a new composition even on a clean layout.
The writer handles both checks within its existing two fix rounds and the original scope of the mission.

One unavailable check leaves the other result intact. The write has landed and must never be repeated to retry a look.
`inspect_slide_visually` without a purpose runs both checks without writing. An explicit purpose replaces both.
Outstanding creative findings follow the deck and slide IDs into the final report, even if the writer omits them.
A read can recover an unavailable review. Clearing a rejection requires a reviewed edit or removal of that slide.

A look that needs its own model turn costs a step and a replay of the conversation for nothing but the request
([2026-12-02](2026-12-02-slides-are-looked-at-with-the-write.md)).

## Every mission says how long

The mission uses the [shared timing system](../../../../../_shared-ts/timing/docs/README.md).
The closing line and command result retain profile, steps, model/tool time,
and per-tool counts, with a trace ID and overlap/other measurements.
Each mission also saves these details and its resolved model/effort to
`<state>/google/missions/<span-id>.json`, joined to the central timing logs
by its existing span ID. `lib/timing.ts` retains the older record format. The command
trace also covers preparation and cleanup outside the mission's model loop.

## The notebook record

A mission that touched files leaves one record in the notebook, under the
day's `actions/google-docs/` folder, named by time, medium and title
(`lib/artifact.ts`). Docs, Slides and Sheets share the folder; the medium
tag tells them apart. The folder is named once, in the notebook's kind
table ([nbfs](../../../../../../docs/public/nbfs.md)).

The day record keeps the mission, report, links and complete Markdown from
the agent's last document read. Pagination limits the model's output, not
this saved copy. `lib/documentCopies.ts` retains the export already fetched
by verification, so preserving it adds no Google request. A later write discards
it, including failed/uncertain writes and reads overlapping a mutation.
An outline observing a newer version also discards older Markdown. When
there is no complete read after the last change, the save step fills the
missing copy through the shared snapshot store without another model turn.
This fallback is measured as `preserve_doc_content`. A failed read or a
write still running after a timeout leaves an explanation and the live
document link in the day record. Slides and Sheets retain their report
and links.

Execution metadata belongs in the mission's state record; raw document
structure and revision tokens belong in the shared snapshot cache. The
day's content is historical and survives future cache refreshes. Notebook
and diagnostic writes report failures independently, preserving whichever
record could be saved. Existing day records are not rewritten.

## Fonts and sizes by role

A typography mission — one typeface, sizes per role, across a doc with
several tabs — used to be dozens of model-authored `updateTextStyle`
batches, each needing an outline read first, none verifiable. `restyle_doc`
(`#lib/google/docsRestyle.ts`) makes it one deterministic call: roles come
from the structure alone (named paragraph styles; inside tables, header rows
against the rest), the family goes over each tab's whole text, sizes go on
coalesced ranges per role, and a read-back resolves inheritance and reports
every run that still differs. Only the fields the spec names change. The
agent prompt routes font and size missions there and away from hand-built
batches ([2026-09-05](2026-09-05-fonts-and-sizes-by-role.md)).

## Repeated calls

Every mission tool runs behind the chat engine's repetition guard
(`#shared/models/Chat/ChatEngine/repetitionGuard.ts`): the same tool with
the same input and the same result twice is refused the third time, unrun,
with the reason in the model's terms, and the feed says so. The guard never
ends a mission on its own — `MAX_STEPS` does that — it takes the wasted
calls out of the loop. The chat engine's own turn gets the fuller ladder
([Chat docs](../../../../../_shared-ts/models/Chat/docs/README.md)).

## Stall forensics

Failures land in `~/…/logs/ai-errors.jsonl`: the transport guard logs
`anthropic-provider / stream-idle` events (with attempt and phase), and a
watchdog abort logs `google:agent / stream-stall` with the completed-step
count, the last **visible** event, and how many raw frames arrived after it
— the discriminator between a dead transport (raw = 0) and a killed think
(raw climbing).
A model request the host refuses logs `google:agent / model-error` with the
line the chat engine's `apiErrorMessage` builds — the provider, the status
and the provider's own reason, read from the body even when the SDK did not — and
the mission fails with that line, so a mission and a chat say the same
thing about the same refusal.
