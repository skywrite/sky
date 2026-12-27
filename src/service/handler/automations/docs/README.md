---
created: 2026-08-31
updated: 2026-12-26
---

# Automations — the machine's own jobs, on a page

Design notes for `src/service/handler/automations/` and the pages it
serves, `web/client/automations/automations.tsx`.

Descriptions and proposal previews follow the
[shared HTML selection rule](../../../../web/docs/README.md#text-selection-and-rendered-html).

## What is built

Charters may declare `kind: system`; existing charters default to `personal` and keep their behavior. System jobs use this same scheduler, ledger, and pause control. The first is [Outbox](../../../../lib/outbox/docs/README.md); existing Slack/Gmail heartbeat capture jobs remain in place. Commands may return `data.outcome: nothing` so both scheduled and manual runs preserve quiet passes instead of reporting every success as work.

`/automations` is a place of the Explorer/Settings rank, entered from the
sidebar foot. The overview renders one report: every charter in the
notebook `automations/` folder as a row — name, the brief's first line,
the schedule in words, what the last run amounted to, and an on/off
switch — plus any unfinished drafts under **In Progress** and a block for
charters that could not be read, since a charter that never fires looks
exactly like one that had nothing to do.
`/automations/<name>` is one charter's page: the brief in full (rendered
with the document renderer), the schedule, the run ledger, Run now, the
same switch — and "Edit automation", with direct command/condition controls
and the option to describe a change in words as a durable revision draft.
`/automations/new` opens a single-prompt conversational setup surface backed
by durable draft revisions at `/automations/new/<draftId>`.
**Configure manually** opens direct command and schedule controls whenever
needed, and **Turn it on** approves the reviewed revision.
The sidebar swaps to the roster (with in-progress drafts), one row a page,
with ＋ New automation at its foot.

Command completion searches names and descriptions from all installed command
sources, using the same local → global → core precedence as execution. The
Morning recaps preset selects the installed `recap:*` commands for 07:00 daily,
sets `day: yesterday` for commands with a date argument, and enables `noEditor`
where supported. All selected commands belong to **one automation** with one
charter, schedule, switch and run ledger. They run in selection order, with
separate arguments for each command. The charter uses `commands: [{run, args}, …]`
for multiple commands; existing single-command `run:` / `args:` files still work.
Days, time, intervals, time zone and an inclusive end date are selectable.
Existing complex schedules remain editable as their original trigger entries.
These controls expose scheduler conditions; they do not invent file-existence
checks or day-start event triggers.

Saved automations have an **Edit automation** action in the page header that
brings the command controls into view. **Browse commands** opens the installed
catalog in both create and edit flows. All flows use the same searchable multiple
selector: remove a selected command or add commands from the catalog. Adding to
an existing single-command automation expands that same charter. The automation
has one name regardless of how many commands it runs. See
[one automation, many commands](2026-09-08-one-automation-many-commands.md).

Description and customization are consecutive steps on the same proposal.
The name, arguments, trigger, time zone, end date and brief come from its contents,
and untouched metadata and comments survive customization. A described revision
uses its unsaved proposal as the starting point, rather than reloading the older
file. See [describe, then customize](2026-09-07-describe-then-customize.md).

- `mod.ts` — the wire types and routes.
  `GET /automations/_api/status` carries every page.
  `GET …/commands` returns the command catalog without filesystem paths; `GET …/automation/:name/configuration` loads
  saved settings.
  `POST …/preview` validates selected commands, arguments and trigger fields and returns one deterministic charter
  proposal without a model call or write.
  `POST …/setup` runs the client-independent conversational setup turn (`lib/automations/setup.ts`), inspecting
  installed commands, required arguments, available connections and existing routines; it reports unmet requirements
  explicitly rather than substituting a closest command.
  `GET/POST …/drafts`, `GET …/drafts/:id`, `POST …/drafts/:id/discard`, `POST …/drafts/:id/trial` and
  `POST …/drafts/:id/approve` persist durable draft revisions (`drafts.ts`), rejecting stale writes and stale approvals
  with 409, moving discarded drafts to Trash with tombstones that block delayed saves, and making approval retries
  idempotent after a lost response.
  `POST …/trial` and `POST …/automation/:name/trial` run safe trial simulations (`lib/automations/trial.ts`) that
  isolate outputs and suppress external writes, private disk writes, delivery ledger updates and schedule stamps, while
  explicitly naming any step that cannot be safely simulated.
  The writes are as narrow as they sound: `POST …/automation/:name/status {status}` flips the charter's `status:` line
  (a textual edit via `setAutomationStatus`, written through a temp file); `POST …/automation/:name/run` is
  `automations:run` without a stamp; `POST …/draft {request, revise?}` is `automations:draft`; `POST …/create` writes a
  new charter (409 on collision); `POST …/automation/:name/save` overwrites one existing charter with an approved
  revision.
  Preview, setup, create and save share one validation gate (`lib/automations/validate.ts`), enforcing name rules,
  charter syntax, unknown keys, command existence, flag types and required command arguments identically.
- `commands/all/automations/draft.ts` — the CLI AI authoring path (`sky automations:draft "…" [--revise <name>]`),
  configured through the `automation-setup` task in **Settings → AI → Models → By Task**.
  When no installed command can fulfill the request, it refuses explicitly instead of guessing a closest command.
  Drafting never writes; approving is the separate step.
- `createAutomationsHost.ts` — production wiring: reads are one
  in-process `automations:status` run per request, so the page and the
  CLI can never disagree about charters, run-state, or due arithmetic.
- `configure.ts` — proposals and settings round-trips. Generated names avoid
  existing charters. Revisions retain status,
  kind, metadata, YAML comments and an unchanged prose body. The host also
  checks required arguments against every selected command's actual definition.
  `setupFromDraft` carries the unsaved charter as the setup's `template` so a
  customized proposal preserves the described result, including its metadata.
- `lib/automations/invoke.ts` — the shared scheduled/manual execution boundary.
  Raw YAML arguments must be parsed before entering `CommandService`, whose
  explicit overrides otherwise replace parsed dates with raw strings. `today`
  and `yesterday` for `plainDate` parameters are resolved against the firing's
  clock on each invocation, including jobs running before `day:start`.
  The command context identifies the firing charter and whether the user chose **Run now**.
  [Agent Heartbeat](../../../../lib/agents/docs/README.md#heartbeat) uses this to read the exact saved instructions.
- `lib/automations/execute.ts` — both scheduled and manual runs execute the
  command list sequentially.
  By default (`onFailure: continue`) a failed command is reported and remaining commands continue.
  When a charter declares `onFailure: stop`, dependent steps stop immediately after the first failure so upstream errors
  cannot trigger downstream drafting or publishing.
  Any failure makes the group failed; otherwise any work makes it acted, and all commands having nothing to do makes it
  nothing.
  A scheduled group leaves one history record containing each command's result.
  Each command keeps its own timeout; a hung command is reported as failed and remaining commands continue.
- `lib/automations/aiTask.ts`, `lib/automations/sources.ts`, `lib/automations/deliveryLedger.ts` and
  `commands/all/automations/ai-task.ts` — bounded scheduled AI judgment tasks (`automations:ai-task`), resolved through
  the independent `automation-run` task in **Settings → AI → Models → By Task**.
  Each run enforces explicit permitted sources and exclusions (keeping `setupOnly` context separate), private tool and
  destination boundaries, duration and cost limits, pre-flight and pre-commit authority rechecks, and a durable
  per-automation delivery ledger outside the notebook that trials read without mutating.
- `web/client/automations/automations.tsx` — the pages. They speak person:
  triggers arrive as written (`EVERY-WEEKDAY 07:15`, `every 5m`) and
  render as words ("Weekdays at 7:15", "every 5 minutes"); outcomes
  render as "ran", "nothing to do", "couldn't run". Patterns outside the
  small vocabulary show as written, which is still words. Refetches on
  focus, once a runner tick (60s), and — via one window event — in every
  mounted instance the moment any write lands.

The run ledger is the state store's (`AutomationStateStore`): every
`record()` also appends to a bounded per-charter history (50, newest
first), so the detail page shows how a charter has been going, not just
its last word. Files written before the ledger read as an empty one.

## The rules it lives by

- Direct controls and written requests both produce readable proposals before
  saving. The proposal card shows When / Runs / Day / Why and "The whole file".
  One preview creates one file, including when five commands were selected.
  A failed save retries that one file. Editing any setting invalidates the old preview.
- The charter file stays the source of truth. The switch rewrites one
  line; a draft becomes real only through create/save, and a person
  editing the file by hand is always equally valid — the pages just
  read what the file says.
- "Nothing to do" is a result, not a failure — the row language keeps
  the runner's three outcomes distinct because a quiet automation and a
  broken one must never look alike.
- No invented data: there is no needs-you producer yet, so no needs-you
  surface; a forced run shows its outcome on the detail page rather than
  pretending to be a scheduled one.

## Verified

2026-09-08: grouped charter parsing and validation, shared schedule/history/pause,
ordered execution with failure continuation, timeout abandonment, legacy file
conversion, and browser coverage for five commands producing one preview and file,
description-first customization, grouped editing, create retry and phone layout.

2026-09-07: browser coverage for description as the default, generated settings
carrying into Customize, changing the command and time before creation, preserving
drafted context and metadata, and customizing a described revision before applying.

2026-09-07: reproduced the selected-command replacement failure, then verified
header editing, catalog browsing, replacing and saving the command, and the saved
automation's edit controls at phone width.

2026-09-07: catalog precedence and proposal tests, argument conversion across
dates and time zones, route validation and browser coverage for keyboard command
completion, morning recap batches, preview-before-save, partial-save recovery,
editing and mobile layout. See [the implementation narrative](2026-09-07-choosing-morning-recaps.md).

2026-08-31: route tests (`automationsRoute_test.ts`) with every write
scripted, model tests for the ledger, `setAutomationStatus`, and
`validateCharterDraft`, `bun run dev:check` stages, plus live runs —
the report against the running service, every page in a headless
browser light and dark, the View-file link landing in the explorer, one
real CLI draft and two real in-browser drafts (model calls; drafting
writes nothing), and every file-writing flow exercised in the browser
with the requests intercepted so nothing touched the real notebook.
