---
created: 2026-09-04
updated: 2026-12-23
---

# Projects and workstreams

A project keeps the intended outcome, next steps and evidence of progress together across days and conversations.
The code and CLI call the [same record](2026-11-29-projects-and-workstreams-are-one-thing.md) a **workstream**.
On **Projects** (`/projects`), open notebook projects and work created in Sky share the same Map and Timeline.

A project can start with a provisional outcome and a note.
Dates, goals, metrics, a team, reporting and Sky's help are optional.
A standalone task can stay in Today. Add it to a project when it needs the same context or decision as other work.
An incoming request stays a request until the owner accepts it.

## One worked example

Suppose the owner wants a partner to agree to the scope of the Atlas pilot.

1. The owner links the partner's request and asks Sky to prepare an outline.
   Sky saves the outline, its sources and a decision about what the pilot will cover.
2. The owner plans that decision for Today. Recording the choice there updates the project.
3. Outbox uses the decision in a reply on the original thread. Reviewing the wording and placing a draft in the
   messaging app leave the activity open.
4. A saved sent message or the owner's report establishes when the request went out.
   The project can now wait for a reply while independent preparation continues.
5. The partner might accept the scope or propose a change.
   The first is evidence for closing the project. The second calls for another decision.

## Projects in the notebook

A project's folder name supplies its `projects/<name>` reference.
The status directory controls its state. The overview's “done” section describes the desired result.
The web app writes `_project/overview.md` with a `workstream` ID and takes the display title from the first heading.
Editing that heading preserves existing notebook links.
[Notebook discovery](../../../../src/lib/workstreams/notebookProjects.ts) follows changes on disk and preserves
the format of independently written overviews.

[Project status changes](../../../../src/lib/workstreams/projectLifecycle.ts) update the overview, project record
and timed day entry under the project and day writer locks.
When an older project first gets a folder, Sky records its past events on the notebook days open at those times.
Those events establish when the project was active for historical links.

### Closing and deleting work

For a project with a notebook folder, use **Close project…**.
Pausing moves it to `projects/hold/`. Completing or canceling moves it to the corresponding archive under
`projects/completed/<year>/` or `projects/canceled/<year>/`.
Resuming or reopening returns it to `projects/open/`.
The project keeps its ID, history, collection links and Sky settings.
The menu hides **Delete project** for projects with a folder.
The [service](../../../../src/service/handler/workstreams/mod.ts) also rejects deletion.

**Delete project** applies only to work without a notebook folder.
It stops ongoing help and hides the work while keeping its files and history recoverable.
Related projects and children survive. A prerequisite that depends on deleted work becomes unavailable.
**Undo** restores the same identity with ongoing help off.
**Hide** dismisses the notice for that deletion in this browser. **Deleted Work** still lists recoverable items.

**Delete permanently…** requires confirmation and has no Undo.
It removes the brief and files owned solely by that work, preserving shared files and Today and Outbox records.
Deletion and restoration check the revision. A minimal receipt prevents a stale retry from recreating purged work.

## Creating a project

On an empty canvas, describe the result to start a conversation using the configured Reasoning role.
Creation remains an explicit action.
Check for related work first. When the intended result is uncertain, a useful first activity may be to clarify it.
Keep suggested commitments separate from the owner's instructions.

### Starting from context

New Project uses Chat’s Markdown composer.
The map and timeline keep their state while the owner describes a result, chooses documents or resumes a draft.
The owner can combine suggested answers with typed or dictated details in a single message.
The editable draft beside the conversation and the final review use the same fields.
On a phone the draft opens in a drawer.
If Sky is unavailable the owner can retry or write the brief manually.
The `/capture` conversation and the existing `/draft` proposal API serve different flows.

Each turn rebuilds ChatContext from the request and conversation so revisions and exclusions take effect after resume.
ChatEngine receives the visible exchanges, current brief, explicit corrections and evidence.
The only tools are read-only research and proposing a brief.
When a document has been excluded, follow-up research uses ChatContext queries because independent research agents
can read arbitrary notebook documents.
All proposed sources pass through the project’s collection catalog for scope, revision and quote verification.
The owner can continue after Sky has enough information, including after the last question.
Once a provisional brief exists the owner can revise an answer or skip remaining questions.
When questions end, show the evidence and gaps and offer to add documents before reviewing the brief.
Reuse the draft for review unless the owner supplied a new answer or changed the selected documents.
Persist pending selection changes with the draft so resuming it still reads the new evidence.
The original request stays available alongside the suggested outcome.
Only the owner's current words or explicit timing choice establish a horizon.
Even a project due this week starts as a project, with broad timing in the notes.

An unfinished interview lives in the owner's workstream state and has no project, grant or assignment.
Save during typing and on navigation. The Projects link waits for the latest save before leaving.
New Project assigns `/projects/new/<id>` before the first edit.
The ID doubles as the retry key for creation. Empty drafts have an address without appearing in the draft list.
Opening that address after creation takes the owner to the resulting project.
A retry after a lost response must find the same project, notebook entry and collection.
Discard checks the saved revision and moves the draft to Trash under the same lock used for autosave and creation.
Keep the revision receipt so a delayed first save or start request cannot bring a discarded draft back.
Copying a local file to Library is a separate explicit action and survives closing or discarding the draft.

Starting a project saves its approved outcome, situation, goals, decisions, actions and team.
Only direct document selections can become sensitive runner sources.
Inferred matches and included collections stay subject to
[collection membership and evidence review](../../../../src/service/handler/collections/docs/README.md#evidence-and-projects).
Historical evidence can inform a new project without editing old notebook links.

## Map and Timeline

The [Projects client](../../../../src/web/client/workstreams/WorkstreamsMain.tsx) renders both views from the same
records. The [shared canvas](../../../../src/web/client/lib/canvas/docs/README.md) owns camera movement and gestures.
Each view remembers its own camera in the browser.
Map coordinates, project colors and lane order are stored separately from work revisions.
A layout edit cannot invalidate a work plan.

| Interaction | Effect |
| --- | --- |
| Drag a Map card | Move the card and its relationship lines. The magnet controls snapping, Option/Alt bypasses it, Shift constrains the axis and Escape cancels. |
| Pan or zoom | Change the view. Space-drag or the hand tool pans even over a card. Text fields retain their normal shortcuts. |
| Reorder Timeline lanes | Change the display order only. |
| Drag a scheduled activity clip | Shift its planned dates by whole days and save the change to the activity. |

A Timeline lane names the project and each clip names an activity.
Show dates as markers and recorded ranges as spans. Keep undated work outside the time scale.
A planned work day, an estimate, a deadline and a record of actual work are distinct.
Color follows the project across both views. Status and attention have their own indicators.

New cards use open space near related work. Clear filters that would hide a newly saved project.
An empty filter result offers a way to clear the filters.
Reveal work once on entry if the saved viewport is empty. Polling, resizing and background updates preserve the camera.
Opening a project hides the mounted canvas and disables its input. Escape returns unless an editor is open or the
composer contains unsent text. Returning from Today, Outbox or an artifact restores the selection and position.

The same menu is available on the card, lane, detail header and Browse entry.
Right-click, Shift-F10 or the three-dot button opens it. Phones use a bottom sheet.
Menu actions target the named project even when another is selected.
[Outside dismissal](2026-09-07-context-menu-dismissal.md) leaves focus with the clicked control.

### Relationships and prerequisites

Draw a link or choose **Relate to…** to open the editor.
Only saving the relationship changes the work. Review Sky's proposed links in the Brief.
Accepting a proposal saves the relationship and removes the suggestion in one operation.

- **Related to**, **Contributes to** and **Part of** describe connections without blocking execution.
  Contribution can be mutual. Finishing a child leaves the parent outcome for separate review.
- **Needs a result from** names the dependent activity, the supplying activity and the required result.
  Reject cycles and keep a prerequisite visible when a filter hides the supplying project.
  Changes to incoming or outgoing relationships can prompt another review.
- Promoting an activity creates a child project and leaves a reference with the original daily history.
  Retries reuse the same child. The child needs its own permissions.

### The project page

The **Brief** shows the outcome, current situation, next decision, prepared results and immediate relationships.
It counts achieved goals when defined, otherwise completed steps.
Finishing the list prompts a check against the agreed outcome. The owner decides when to close the project.

**Work** holds activities and suggestions. **Decisions** keeps choices, rationales and pinned references.
**Documents** uses the [project collection](../../../../src/service/handler/collections/docs/README.md).
Owner review can use pinned text with gaps in coverage visible.
**Team** records responsibilities. Sending a reviewed brief reserves a request ID so a retry after restart
cannot create a second assignment. **Details** contains sources, files, reporting, people, metrics and history.

**Send to Sky** saves the composer's context and requests one review.
With no new text, **Review this project** uses existing context.
**Save note only** records context without starting a review.
Both leave ongoing responsibility unchanged. A submission ID prevents duplicate notes after a lost response.

## Records and integration rules

A project owns each activity, its desired result and executor, its prerequisites and references to actual results.
The brief preserves the accepted outcome, optional success criteria, sources, decisions and attributed history.
Sky proposes material changes for review. A source can supply evidence but cannot change permissions.

[Storage](../../../../src/lib/workstreams/storagePaths.ts) scopes these files to the notebook path.
The shared notebook folder holds the overview and related material.
Sky keeps the working records under [`DIR_STATE`](../../nbfs.md#storage-roots).

```text
DIR_STATE/workstreams/<notebook-hash>/
  content/workstreams/<id>/
    workstream.md
    decisions/<activity-id>.md
    artifacts/<artifact-id>.md
    runs/<run-id>.md
    deliveries/<delivery-id>.md
  automations/<charter-name>.md
```

Logical `workstreams/…` links resolve inside the content root. Shared notebook sources resolve inside the notebook.
Document routes expose project content while keeping permission and runtime records separate.
The project store supplies context because the notebook Markdown index excludes this collection.
Back up the notebook and its data together. Grant ongoing responsibility separately on a new machine.

[Initialization](../../../../src/lib/workstreams/storage.ts) moves legacy content and automation charters before
acquiring writer locks to prevent deadlock. It verifies copied bytes and stops on conflicts.
Decision files outside the expected workstream tree need relocation first.
Shared source notes and day plans stay in the notebook.

[Project IDs](../../../../src/lib/workstreams/identities.ts) use local creation time and up to six case-preserved
title words, such as `2025-03-15_13-30-42_Launch-the-Atlas-Pilot`. A collision gets a numeric suffix.
The ID survives title edits and moves.
The [web address](../../../../src/web/client/workstreams/routes.ts) uses the notebook folder name when unambiguous.
Older links and API calls still use the permanent ID.
Capture, promotion and accepted child proposals also keep an operation ID so a retry finds the original project.
Report duplicate IDs, broken links and moved sources. Preserve unknown frontmatter and human prose on edits.

### Today

A [linked day entry](../../../../src/lib/workstreams/day.ts) records participation in a project activity or decision.
Planning it leaves the deadline alone. Removing the entry leaves the activity available in the project.
An explicit link lets a completion or correction update both records.
A similar title or a name in a journal entry can suggest a match but cannot establish completion.

The project stores participation first. A retry repairs an interrupted write to the day file.
The open day shows current work. Past and reviewed days retain the title, participation and result recorded then.
A later edit to the project cannot rewrite that history.
[Ordinary day items](../../../../src/service/handler/day/docs/README.md) still use their list and text.

### Outbox

[Outbox](../../../../src/lib/outbox/docs/README.md) owns the pending reply, reviewed wording and native
draft reference. The project supplies the intended result, selected evidence and links to decisions.
A decision made in Today, Projects or Outbox is the same decision everywhere.
Approving wording grants no authority to make a business commitment.

[The integration](../../../../src/lib/workstreams/outbox.ts) reuses a pending reply for a captured conversation,
even when several projects refer to it. A new request gets a stable intent ID.
Without a verified conversation, it stays local for review and manual handoff.
Approval rechecks the source and project revisions and preserves human edits if the context changed.

| Observed state | What the project can conclude |
| --- | --- |
| `needs_review` | The proposal needs review or a linked decision. |
| `placing` | Native draft placement is in progress. Wait for the result. |
| `ready` | The messaging app confirmed a draft. Sending remains unconfirmed. |
| `placement_unknown` | Reconcile the attempted placement before any retry. |
| `dismissed` | Review ended. The project activity retains its own status. |
| Sent message or explicit owner report | Record the evidence and begin waiting for a response if needed. |
| Identified response | Check whether it supplies the requested result, changes the scope or raises another decision. |

Sky can only reason from the sources and messages it has seen.
A missing capture leaves the reply status unknown. Archiving a draft proves nothing about delivery.

## Sky's execution and recovery

A manual review works with ongoing help off.
Enabling ongoing help installs an [automation](../../../../src/service/handler/automations/docs/README.md)
that runs `workstreams:scan` every five minutes.
The scan checks each project's cadence, changed sources, relevant dates and waiting conditions.
The automation schedules checks. The owner grants authority separately from the editable brief.
Creating a project, naming a stakeholder or suggesting an assignment grants no unattended authority.

The [runner](../../../../src/lib/workstreams/runner.ts) handles both manual and scheduled reviews.

1. Read the current project, selected sources, related work, open decisions, earlier results and effective permissions.
   Show missing or truncated evidence. Reconcile interrupted attempts before choosing new work.
2. Select an eligible activity. A wait records what is missing and when to check again.
   Continue independent work without drafting the same result again while the inputs are unchanged.
3. Before acting, check the assignment, revisions, prerequisites, capability, permission and effort budget outside
   the model. Record the operation and attempt IDs. A changed outcome or revoked grant invalidates stale plans.
4. Inspect the result and save the evidence, effect and next action.
   A timeout leaves the effect uncertain. Reconcile it before retrying, including after a restart.

Use a single writer per project, revision checks and atomic writes.
Keep model calls outside long writer locks. Coalesce wake-ups and avoid new runs caused solely by Sky's own writes.
A failed attempt leaves independent work available.
Pausing or closing prevents new effects. Late results stay in history and cannot reactivate a project.

A regular review can prepare one artifact or one communication and assess existing decisions.
The default limit is two new activities. Model calls, elapsed time and daily effort are bounded.
A lifetime run limit is optional.

Ongoing reviews, action assessments and reports use the configured Astra profile (`ASTRA_PROFILE`).
Agent chat, Heartbeat planning, assignment supervision, drafting and verification use the guest's `reasoning` role.
See [Roles and Agents](../roles-and-agents/README.md) for responsibility across projects and
[supervising an assignment](../../../../src/lib/agents/docs/README.md#supervising-an-assignment)
for the guest's tool loop, evidence checks and recovery.

### Decisions and deliverables

The owner can keep a decision, request a recommendation or authorize a choice among explicit options.
[Decision policy](../../../../src/lib/workstreams/decisionPolicy.ts) applies to that decision alone.
Keep the question, alternatives, rationale, verified quotes and versions, stakeholder evidence, assumptions,
risks and authority revision with the result.
Escalate contradictions, missing prerequisites, expired authority and choices outside the allowed options.
Unconfirmed assumptions require explicit permission. Model confidence cannot supply it.

A human decision's linked Markdown document holds its current result.
A delegated resolution keeps its original attribution. Reconsidering it creates a new decision.

For a local deliverable, the owner can define success criteria, require sources and allow Sky to finish the activity.
A separate assessment reads the saved artifact. The executor verifies the quoted evidence before recording completion.
An incomplete result can return for revision. A signature or external approval needs evidence of that event.

### Recurring reports

[Report delivery](../../../../src/lib/workstreams/delivery.ts) has its own schedule or trigger, audience,
destination, source permissions and required artifacts.
Generate each audience's version from permitted sources only. Detail and access to sensitive information are
independent settings. A presentation or video outline leaves the actual presentation or recording outstanding.

- Email reports stay in Outbox for review, including reports with older send grants.
  The owner sends them manually from Gmail.
- Slack requires approval for the report or a standing grant for that audience and destination,
  plus the connection's [sending permission](../../../../src/lib/writingVoice/docs/README.md#reviewed-sending).

Recheck the actual links and scope just before delivery.
Supplying a missing link can unblock a report without changing the audience grant or the next scheduled update.
Keep the history of superseded reviews, reuse the delivery intent on retries and reconcile uncertain sends using
provider receipts. Sending a report grants no other external action.

## Working on projects

The [service routes](../../../../src/service/handler/workstreams/mod.ts) and CLI use the same project store.
The CLI exposes `workstreams:list`, `workstreams:create`, `workstreams:draft`, `workstreams:run`,
`workstreams:setup` and `workstreams:scan`.
Use the [shared HTML renderer](../../../../src/web/docs/README.md#text-selection-and-rendered-html)
for prose and report previews so updates preserve text selection.

Run the project browser tests from `src/` with Playwright Chromium installed.
Set `SKY_BROWSER_EXECUTABLE` to use a compatible local browser.
The tests exercise the real routes, store, runner, Today and Outbox with an isolated synthetic notebook.

```bash
SKY_BROWSER_TESTS=1 bun test service/handler/http-workstreams*-e2e_test.ts
```

## Design notes

- [2026-11-29 — Projects and workstreams are one thing](2026-11-29-projects-and-workstreams-are-one-thing.md).
- [2026-09-09 — Reveal existing work when entering an empty saved viewport](2026-09-09-reveal-work-on-canvas-entry.md).
- [2026-09-08 — Hide deletion notices or permanently remove deleted work](2026-09-08-dismiss-and-permanently-delete.md).
- [2026-09-07 — Readable workstream identities that survive retries](2026-09-07-readable-workstream-identities.md).
- [2026-09-07 — A brief, direct relationships, and one conversation entry](2026-09-07-brief-and-relationships.md).
- [2026-09-07 — Outside dismissal observes capture and click activation](2026-09-07-context-menu-capture.md).
- [2026-09-07 — Context menu dismissal follows pointer input](2026-09-07-context-menu-dismissal.md).
- [2026-09-07 — A workstream menu with recoverable deletion](2026-09-07-context-menu-and-recoverable-deletion.md).
- [2026-09-07 — Responsibility includes finishing and delivery](2026-09-07-responsibility-includes-finishing-and-delivery.md).
- [2026-09-07 — Model decisions need executable authority](2026-09-07-model-decisions-need-executable-authority.md).
- [2026-09-07 — The work survives the view and the agent run](2026-09-07-the-work-survives-the-view-and-the-run.md).

- [2026-09-07 — Map and Timeline are different views](2026-09-07-map-and-timeline-are-different-views.md).
- [2026-09-07 — The canvas is the workstream view](2026-09-07-the-canvas-is-the-workstream-view.md).
- [2026-09-07 — Connect capture, Today, Sky, and Outbox](2026-09-07-from-intent-to-follow-through.md).
- [2026-09-05 — Contribution before prerequisites](2026-09-05-contribution-before-prerequisites.md).
- [2026-09-04 — Outcomes before delegation](2026-09-04-outcomes-before-delegation.md).
- [2026-09-04 — Partner conversations](2026-09-04-partner-conversations.md).
