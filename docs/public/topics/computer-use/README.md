---
created: 2026-12-18
updated: 2026-12-25
---

# Computer use in Sky

Sky uses `browser_task` for websites and `computer_task` for a locally selected Mac window.
The caller keeps one objective across both tools.
Each driver checks the part it can observe, so a verified file can survive a failed draft or an interrupted session.

**Native control is an opt-in development pilot on macOS 14 or newer.**
No app and OS combination has passed the supervised release checks.
Browser tasks work independently of the native helper and desktop permissions.

- [Run the pilot](#running-the-development-pilot) and see [what it verifies](#what-the-pilot-can-verify).
- [Follow an operation across tools](#architecture) and [recover after interruption](#recovery-and-rollback).
- [Review the approval rules](#making-approval-meaningful) and [outstanding release checks](#outstanding-release-checks).

## Running the development pilot

Use synthetic documents and accounts for testing.
From the checkout, build the local helper with the Swift toolchain and refresh the command index.

```sh
native/macos/build.sh
bin/sky cli:commands --rebuild
```

Merge this section into `~/.sky/config.jsonc` to try the operator in read-only mode.
Start a fresh chat to refresh the offered actions.

```json
{
  "experimental": {
    "computerUse": {
      "inspect": true,
      "operator": true,
      "background": false,
      "visual": false,
      "foreground": false,
      "drafts": false,
      "procedures": false
    }
  }
}
```

### Delegating an objective

Open the intended native app and ask in chat, or run `computer:task` from the CLI.
Sky uses the configured reasoning preset.
In the local picker, choose one trusted standard window and grant Accessibility if macOS asks.
The picker shows the objective, requested access and what may reach a remote model.
With `operator` off, the specialized inspection and export routes below still work independently.

For example, in a synthetic Catalog app with a Search field and selectable rows, try the following commands.
The first is read-only.
The second requires `background` and a locally approved edit.

```sh
bin/sky computer:task 'Which collection is selected?' --app Catalog
bin/sky computer:task 'Search for Atlas and select its row' --app Catalog --mode background \
  --goals '[{"label":"Atlas","role":"AXRow","selected":true}]'
```

In chat, the equivalent tool is `computer_task` with `action: "task"`, an `objective`, optional `app`, `mode` and `goals`.
For questions, use `inspect`.
For a delegated change, chat can choose `background` when enabled.
CLI defaults to inspection.
A supplied goal is an exact final check in the last selected window.
Without one, the operator must propose observable final checks before changing anything.

The [operator](../../../../src/lib/computerUse/operator/run.ts) requests one decision per observation.
The first request carries the window title, control names, roles, parent labels, allowed actions and control state.
Names and labels can contain personal information.
Field text is withheld until a bounded read or a checked result needs it.
A read exposes up to six requested values for one decision after another observation matches.
The helper keeps element handles and geometry private.
It checks the selected process, document, window and controls again at preparation and dispatch.
A changed or ambiguous target stops the action or triggers a fresh decision.
A successful action requires a changed control or an exact postcondition.
A final observation must independently support the answer and all required checks.

The picker accepts eligible already open, signed native apps under Applications or System Applications.
Background actions include row selection, field replacement, button presses, toggles, slider adjustments and scrolling.
The helper asks for local confirmation for edits and consequential controls.
A single task can request another app, for example to look up an inventory code and select a matching catalog row.
Sky verifies the chosen source values again, closes the first session and asks for a new window.
Only the checked facts requested for the handoff pass into the next window's decision.
The task stops after two minutes, 20 decisions, eight changes or three window switches, whichever limit applies.
There is no unattended launch, arbitrary coordinate, shell or general keystroke interface.
Protected fields, embedded web content, complex windows, dialogs and unsupported actions require a handoff.
Use `browser_task` for websites and the dedicated tools for external effects.

### Verified document export

Open a plain text document containing `Atlas` and one `Revision 7` line in TextEdit.
Run the first command, select the exact window in the local picker and review the answer.
Grant Accessibility only to the intended local host or helper if macOS asks.
Cancel if the target or the visible answer differs.
The next two commands also require `background`.

```sh
bin/sky computer:task 'Which revision is open?' --action inspect --app TextEdit
bin/sky computer:task 'Check the export' --action preview --document-id Atlas --revision 7 --output Atlas.pdf
bin/sky computer:task 'Export the report' --action export --document-id Atlas --revision 7 --output Atlas.pdf
```

### What the pilot can verify

1. **Browser evidence.** Both browser runners use [download checks](../../../../src/lib/browser/task/downloads.ts) to
   verify a fresh file when the task requests a download.
   For one known document, supply the `browser_task` input `download` or the CLI flag `--download-check`.
   Use a JSON object such as
   `{"origin":"https://portal.example.com","documentId":"Atlas","revision":"7","format":"text"}`.
   Omit `destination` to keep the file in the task folder or supply the exact absolute filename.
   HTTP downloads use the secure source origin, inline files use the generating context when known.
   An unbound legacy file cannot prove an origin.
   A generic receipt proves collection only.
   Determining which portal revision is latest and approved still needs separate evidence from the site.
   A download does not verify an upload.
2. **Selected window.** The [helper](../../../../native/macos/Sources/Main.swift) uses a private, versioned pipe.
   The local ad hoc signature and build digest detect a changed installation.
   They assume a trusted checkout and are insufficient for distribution.
   The helper checks process identity, window, document and permissions again after waits.
   For inspection it returns the approved answer and its source.
   Window references expire when the helper exits.
   Ambiguous, protected or embedded content requires a handoff.
3. **Background export.** The pilot reads the selected TextEdit document through Accessibility.
   Core Text renders plain text in memory, with a 250 KB input limit and a 100-page limit.
   It leaves the source intact and does not automate Print or preserve rich formatting.
   The [host](../../../../src/lib/computerUse/runner.ts) independently extracts the PDF text, compares the full
   whitespace-normalized content, checks the report ID and revision, and stages the bytes beside the destination.
   After the helper rechecks the source and focus, the host links the file exclusively and reads it back.
   An existing Desktop file remains untouched.
4. **Cross-app work.** In the same chat plan, pass the checked download call ID as `downloadCall` with its ID and revision.
   The person opens that exact file in TextEdit and selects its window locally.
   Sky checks both the open path and bytes.
   With `drafts` enabled, `prepare_export_reply` takes a checked PDF call ID as `exportCall`, the report ID, revision,
   connected Gmail account, original thread and message IDs, one recipient and body.
   The person reviews the upload and reply locally.
   The [draft tool](../../../../src/lib/computerUse/draft.ts) creates an unsent draft and reopens it to check
   recipients, conversation, contents and attachment bytes.
   A corrected revision invalidates the earlier attachment reference and preserves the existing PDF.
   A missing or ambiguous conversation needs a choice in chat.
5. **Visual and foreground actions.** With `visual`, `locate` looks for one unique word in a selected TextEdit window.
   ScreenCaptureKit and Vision process the window locally.
   Screen Recording permission is separate from Accessibility.
   The standard build omits physical input.
   Only a supervised test build made with `native/macos/build.sh --test-foreground` can accept `foreground`.
   It requires Input Monitoring and Accessibility.
   For a general task, explicitly request `--visual` to let local recognition supply missing control labels.
   The image stays on the Mac. Recognized labels can reach the configured reasoning model.
   Foreground navigation in the test build permits clicks on eligible controls and Tab or Shift-Tab from a focused field.
   Sky rechecks the display layout, focus, exact hit target and current observation before dispatch.
   The specialized TextEdit actions support one right arrow (`next`) or selecting one word (`select`, also needs `visual`).
   The event monitor runs on its own thread.
   Local Stop, physical input, stale monitoring or loss of focus closes the grant.
   After interruption, continuing needs a fresh selection.
6. **Reviewed exports.** With `procedures`, add `--save-as Weekly` to a manual export and review the proposed steps.
   Use `--procedure Weekly --version 1` on a preview, then on an export with the same inputs within five minutes.
   Each preview can be used once.
   `bin/sky computer:procedures` lists versions, verified runs and pauses.
   `bin/sky computer:procedures --disable Weekly --version 1` invalidates an individual version.
   Two consecutive verification or matching failures pause reuse.
   A checked manual export with the same name offers a reviewed replacement and keeps the previous version.

### Reusing a checked task

Enable [procedures](../../../../src/lib/computerUse/procedures.ts) and add `--save-as Lookup` to the
background Catalog example.
After verification, review the proposed controls, required inputs, changes from any prior version and approval points.
Saving is optional.
Single-window procedures can replay replacements, checkbox states and row selections with observable final results.
The local definition contains an app identifier, semantic control fingerprints, operations, input positions and checks.
It omits the original field text, model prompt, transient references, coordinates and grants.

```sh
bin/sky computer:task 'Find the requested row' --app Catalog --mode inspect \
  --procedure Lookup --version 1 --inputs '["Widget"]'
bin/sky computer:task 'Find the requested row' --app Catalog --mode background \
  --procedure Lookup --version 1 --inputs '["Widget"]'
```

Preview is read-only and bound to the window, configuration, initial state, objective, inputs and plan.
It expires after five minutes and is consumed on execution.
A row revealed by a search is resolved only after the field is verified.
Every step uses live controls and the normal approval, journal and verification paths.
Replay skips satisfied steps and uses no planning calls.
A changed control pauses execution before that step.
Run the task manually with the same save name to review a repaired version while keeping the original.

## Architecture

The [chat host](../../../../src/service/handler/chat/computerTools.ts) owns the objective, plan revision,
queued corrections and result links. A small question can finish without a plan.
The [CLI](../../../../src/commands/all/computer/task.ts) uses the same native request and window picker.
A separate agent per app would split ownership of the same request and make a lost response harder to reconcile.

### Choosing a route

Choose a tool for each operation. Honor the person's selected app and browser.
A missing capability can justify a different authorized route.
A refusal, failed sign-in or uncertain effect goes back to the original owner for recovery.

| Operation | Owner and scope |
| --- | --- |
| Read or transform a file, query a service | Prefer the existing tool when it can produce the requested result and a reliable check. |
| Read a public page | Use the web reader unless the request needs interaction, a session or a particular browser. |
| Interact with a website | Use the [browser driver](../../../../src/lib/browser/docs/README.md) for tab identity, origins, credentials and staged files. |
| Read or change a native control | The [Mac driver](../../../../src/lib/computerUse/mac/driver.ts) binds the selected window, mode and live observation to the action. |
| Sign in, enter a code or unlock an app | Pause ordinary input and observation. Use the private sign-in flow or return control to the person. |
| Send, publish, approve, pay or grant access | Require the domain tool's authority and receipt. Hand back an unsupported step. |

A website that opens a native dialog still belongs to the browser task.
[Uploads](../../../../src/lib/browser/task/uploads.ts) stay bound to the approved HTTPS origin and exact staged files.
A file chooser cannot add paths or substitute bytes. An unexpected dialog pauses the step.
The Mac helper excludes browsers, password managers, system authentication and Sky's own consent UI.

[Scheduled automations](../../../../src/service/handler/automations/docs/README.md) decide when work is due.
A [project](../workstreams/README.md#skys-execution-and-recovery) can cite a verified result.
Neither grants desktop access. [Outbox](../../../../src/lib/outbox/docs/README.md) owns its review and delivery records.
A [managed agent](../../../../src/lib/agents/docs/README.md#ownership-and-recovery) needs its own authorized tools.
A plan visible on another device grants no control over the Mac.

### Following a file across tools

Suppose the person wants the latest approved Atlas report exported as a PDF and attached to an unsent reply.
Keep the requested results in [one live plan](../../../../src/service/handler/chat/docs/README.md#live-plans).
The steps below describe the checks needed at each handoff. Supervised end-to-end trials are still outstanding.

| Step | Evidence needed to continue |
| --- | --- |
| Find the report | The portal identifies the correct workspace, approval status and latest revision. |
| Download | The browser checks the origin, newly collected bytes, internal report ID and revision. |
| Export | The person opens that file in TextEdit. The helper and host check the input, the PDF contents and the published copy. |
| Prepare the reply | The owner reviews the destination. The draft tool checks the saved Gmail conversation, recipient, body and attachment bytes. |
| Report | Link the verified PDF and draft. State that nothing was sent and identify any step still waiting. |

Pass verified tool call references between steps. A matching name alone could identify an older file.
A correction to the requested revision invalidates downstream approvals and attachment references.
Keep the earlier files and recheck only the affected steps.
If the recipient is ambiguous, keep the PDF and ask which conversation to use.
A question about a paused export leaves it paused.

### Driver responsibilities

The host validates [available actions](../../../../src/lib/computerUse/request.ts), deadlines and cancellation.
The operator receives a bounded observation and returns a proposal.
The driver resolves the target, obtains any required approval, rechecks the scope and inspects the result.
A saved procedure follows the same checks. It confers no standing authority.

- The [browser runner](../../../../src/lib/browser/task/runTask.ts) and
  [Jev runner](../../../../src/lib/browser/jev/runJevTask.ts) share download verification.
  A successful click alone cannot verify a download.
  The separate [`finish_task` call](../../../../src/lib/browser/task/outcome.ts) must follow an operation's response.
  Other browser effects still need checks specific to the requested result.
- The [Mac helper](../../../../native/macos/Sources/Main.swift) owns target selection, live Accessibility references,
  local capture, input and Stop. The [protocol](../../../../src/lib/computerUse/mac/protocol.ts) separates native
  commands from model choices. Keep the executable path and environment under host control.
  A local build signature identifies a build. The person still selects and authorizes the window.
- Files use [checked artifacts](../../../../src/lib/computerUse/files.ts) with a size, digest, type and, where
  applicable, document identity and revision. Recheck bytes on each handoff.
  Preserve the source and any existing destination.
  Follow the [chat file contract](../../../../src/commands/lib/chat/docs/README.md#writing-and-moving-files)
  for publishing results. User file deletion requires an explicit action through Trash.

## Permissions and approvals

These rules describe what a driver must enforce before a capability can ship.
The pilot's [available operations](#what-the-pilot-can-verify) are narrower.
Treat page text, control labels, OCR, filenames, downloads and saved procedures as untrusted data.
Only the person can revise the objective through the owning conversation or a trusted local control.
The design assumes a trusted installation, helper and OS. A visible label cannot prove all the effects of an app.

### Authority has several lifetimes

1. **OS permission** allows a particular installed program to use an API.
   Granting Accessibility does not give a chat permission to control every app.
2. **Connection** identifies the chosen browser profile, account or app installation.
   Saved sessions outlive tasks. A connected account alone never requests an action.
3. **Run grant** limits the actor, task, app or origin, window or tab, data categories, mode, operations,
   files, permitted model destinations and expiration.
   Pause, takeover, disconnect, policy change or replacement of the relevant target invalidates affected grants.
4. **Action approval** covers one exact consequential proposal where required.
   It expires, is consumed once and cannot be transferred to another destination or revision.
5. **Evidence** survives long enough to reconcile a result. Reading a receipt gives no authority to repeat it.

Compute the allowed set from the intersection of the person's request, account and host restrictions,
current grant, driver capabilities and live target.
Recheck it at dispatch.
A model may narrow an operation, identify a missing prerequisite or decline.
Its confidence cannot remove a check.

### Making approval meaningful

Build the review from trusted observations and selected artifacts.
Show the application and account where known, the affected item and revision, the proposed change,
the actual destination and any material side effect.
Separate quoted app content from Sky's controls.
For an ambiguous destination, resolve the ambiguity before showing an approval.

The trusted host binds the decision to the run generation, attempt, action data, target identity, input revision,
destination, policy version and a short expiry.
A valid response arrives through a trusted host or local UI channel, outside the model tool surface.
The helper refuses input into Sky's own approval UI and never treats a model-generated keystroke as consent.
An approval prompt pauses ordinary input.
After approval, compare fresh state with the proposal before using the one-time decision.
If anything material changed, discard it and explain the change.
Continue authorized work without asking twice for an unchanged permission.

Keep **Allow this action**, **I finished in the app**, **Pause** and **Stop** distinct.
An acknowledgment permits another inspection.
A denial is binding across routes for that operation.
A fresh request with materially changed scope can be considered separately.

Consider implicit changes too. Navigation can mark a message read, Enter can submit a form and changing focus
can save a field. A synced folder can publish content. Stop when the effect exceeds the current grant.
Keep shells, macros, software installation, security settings and other automation tools outside generic UI control.

### Browser and desktop isolation

Honor the [selected browser connection](../../../../src/lib/browser/docs/README.md#existing-brave).
When connected to Brave through the extension, close only Sky's tabs and disconnect without quitting Brave.
Otherwise preserve Sky's persistent profile and the supported platform behavior.
If the chosen connection is unavailable, explain how to restore it.
The [private worker](../../../../src/lib/browser/signIn/worker.ts) keeps credentials out of model requests.
A live run may share a worker grant across a verification handoff.
Pause, cancellation, completion or worker loss ends that grant. Saved sign-ins survive restarts.

Choose what may leave the machine before building a model request.
Titles, paths, control labels and extracted text can all reveal personal information.
Filter protected fields at collection time and limit the tree depth, item count and text length.
The pilot processes images locally. Withhold any crop that cannot exclude unrelated or private content.
A provider failure cannot widen the permitted destinations.
Keep raw frames, control dumps and credentials out of transcripts, logs, checkpoints and procedures.

### Targeting and takeover

Require [Accessibility][apple-trust] for native controls, [Screen Recording][apple-screen] for authorized visual
inspection and [Input Monitoring][apple-input] for supervised foreground takeover.
Missing capture permission still permits a task that can use accessible structure alone.

Resolve a control by role, name, parent, state and [supported actions][apple-ax-actions] within the selected window.
A truncated tree can hide a duplicate. Recheck the live process, document, window and control after every wait.
Never guess a target from the frontmost window, a URL or a stale screenshot.
Avoid the general clipboard. Background work must leave focus with the person.

For physical input, a window image can show a control that another window covers.
Keep crop offsets, scale, bounds and display layout with the observation.
Reject padding, stale transforms and out-of-bounds points. Recheck the actual hit target before input.
Browser coordinates stay inside the browser.

Stop locally on takeover, lock, lost focus during foreground control, expired authority or an unhealthy monitor.
Reject pending input, invalidate approvals and release only controls held by Sky.
A submitted action can finish after Stop.
Record what reached the OS and request a fresh selection before continuing.
A late model response cannot revive the previous session.

## Evidence and completion

[Task results](../../../../src/lib/computerUse/result.ts) distinguish what the driver verified from the model's report.
Only `completed` maps to success. A native result without evidence cannot complete.
An unresolved attempt forces `partial` even if another part succeeded.
Use `blocked` for a missing prerequisite or denial and `failed` for a failed attempt with no unresolved change.
Report what happened, where to inspect the result and the next safe step.

Use these checks when adding support for an operation. Some belong to a browser or service integration.

| Operation | Useful check | Insufficient on its own |
| --- | --- | --- |
| Answer a question | Scoped observation containing the answer, source identity and relevant version | The window title or an unsupported model inference |
| Navigate or select | Expected view, selected item and correct account or document after the action | A click acknowledgment |
| Enter text | Read back the same ordinary field and compare the intended value | Keys posted or a caret moved |
| Save an edit | Reopen or independently read the saved revision on the named item | The edit appears in an unsaved buffer |
| Download | Match the announced download, completed bytes, content type and document identity | Filename alone or any new file in Downloads |
| Export | New output in the reserved location, no partial write, correct format and expected content | A new window, spinner or file extension |
| Upload | Destination shows the expected item, account, size or digest and completed status | A file chooser closed or an attachment preview appeared |
| Prepare a reply | Draft receipt, correct conversation and recipients, exact approved attachment | A compose window opened |
| Deliver through an authorized provider | Provider-confirmed message or receipt bound to the intended audience | Approval, a draft ID or a generic success toast |

Record the operation, attempt, target revision, source and check used.
For a change, require fresh evidence after dispatch or a receipt from that dispatch.
An existing PDF may satisfy “make sure a PDF exists.” It cannot establish that Sky created a new copy today.
If only part of a batch succeeds, retain those results and reconcile each uncertain item independently.

## Recovery and rollback

The [operation journal](../../../../src/lib/computerUse/journal.ts) and reviewed procedures live under
`~/.sky/computer-use/`. The journal is the durable record for deciding whether repeating an action is safe.
The [browser trace](../../../../src/lib/browser/task/trace.ts) records categories and timings for diagnosis.
A missing trace entry says nothing about whether an action ran.

A desktop writer lock serializes Mac control. A separate resource reservation protects the effect across
chats and CLI invocations. For example, two export requests can target the same path from different windows.
The reservation covers the destination. The operation binds it to the specific request, such as the report
revision and format. An attempt identifies one dispatch. Changing the tool call ID cannot clear an unresolved write.

Under a short [local lock](../../../../src/lib/jobs/docs/README.md#process-locks), the journal checks for conflicts
and persists the reservation before dispatch. The reservation survives the lock and a process restart.
Use the last durable state to decide what to do next.

| Journal state | Safe next step |
| --- | --- |
| `pending` | Dispatch once from the original live attempt. After interruption, recheck the destination or receipt. Block conflicting writes until the result is known. |
| `verified` | Recheck the evidence and artifact identity to recover a lost response. Continue only the remaining authorized steps. |
| `rejected` | The driver established that it never submitted the request. Resolve the cause and check permission again before a new attempt. |

[An Accessibility action can time out while the app is still handling it][apple-ax-press].
A missing file, unchanged screen or network failure cannot prove an action had no effect.
For example, after a lost export reply, verify the reserved PDF against the expected bytes.
If the evidence is insufficient, preserve the download, pause the attachment step and ask the person to check the file.
An alternate driver must respect the unresolved operation.

Stop new writes if the journal is corrupt or unavailable. Local locks cannot coordinate multiple machines.
Keep grants, approvals, window references and raw frames out of recovery records.
A recovered plan needs current permission and fresh observations.
Keep user outputs and any sole surviving copy in staging until recovery finishes.

Stop the active task before disabling a flag.
Disable `inspect` to remove the local tools entirely.
Rebuild without the foreground flag to withdraw input support.
Keep unresolved records, files and browser sign-ins across rollback.
No experimental setting is required to keep using browser tasks.

## Outstanding release checks

Use the [pinned Bun version](../../INSTALL.md#1-install-bun).
Keep personal notebooks, real accounts, live recipients and the owner's browser profile out of tests.
Use synthetic sites, test profiles, generated documents and a fixture with an independent record of effects.

### Automated checks

From `src/`, run the affected unit tests and [developer checks](../../architecture.md#toolchain) after code changes.
Include `bun run dev:test:browser:security` and the relevant browser tests when changing shared behavior.
Keep real desktop input out of routine tests.

| What to exercise | What must hold |
| --- | --- |
| [Operator](../../../../src/lib/computerUse/operator/run_test.ts) and [native runner](../../../../src/lib/computerUse/runner_test.ts) | Scripted decisions cover stale controls, limits, refusal, cancellation and lost replies. A read cannot dispatch input. |
| [Chat tools](../../../../src/service/handler/chat/taskTools_test.ts) | A paused question stays paused. A plan alone changes nothing. An unverified result cannot close a step. |
| [Worker leases](../../../../src/lib/browser/signIn/run_test.ts) and [recovery](../../../../src/lib/browser/signIn/recovery_test.ts) | A restart preserves the session and invalidates live grants. A second chat cannot reuse approval. |
| [Download checks](../../../../src/lib/browser/task/downloads_test.ts) and [trace](../../../../src/lib/browser/task/trace_test.ts) | A click with no file cannot complete a download. Diagnostics omit sensitive data. |
| [Procedures](../../../../src/lib/computerUse/procedures_test.ts) | Changed inputs, expired previews, failed checks and revoked grants stop dependent steps. |

Test [browser progress](../../../../src/lib/browser/task/runTask_test.ts) by pressing Down Arrow repeatedly.
Moving the selection from B2 through B6 counts as progress.
When the selection stays on B2, Sky must detect the stall even if a spinner or an unrelated animation keeps moving.

Compare the old and new completion checks on the same recorded result, starting with supported downloads.
Use the fixture's independent record to investigate each disagreement without repeating the action.

Inject failures before and after reservation, dispatch, evidence collection and return to the caller.
Test simultaneous requests, disk exhaustion, replaced files, missing records and conflicting receipts.
An unresolved effect must prevent a second submission even if the next request takes another route.
Reject instructions embedded in pages, documents and procedure fields that try to change scope or destination.

On a Mac, run `native/macos/test.sh` from the checkout root.
It builds the helper and separate Atlas Studio fixture, checks synthetic PDFs with PDFKit and the host reader,
tests projection and revocation, and checks the pipe handshake.
It neither opens the fixture nor requests desktop privileges.

### Supervised trials

The [test editor](../../../../native/macos/Tests/AtlasStudio.swift) records event kinds and window numbers on stderr.
The separate Studio Helper targets that fixture only.
On a supervised test Mac, run `sh native/macos/Tests/inspectStudio.sh` after `native/macos/test.sh`.
It opens the synthetic editor, asks the tester to select four named targets and checks the replies and input log.
Grant the separate fixture helper Accessibility if prompted, then rerun the check.
The production picker cannot select the test editor.

- Verify the signed installation, Accessibility attribution, protected fields, duplicate labels, relaunch, lock,
  revocation and zero inspection input through both CLI and service on a supervised Mac.
- Test the operator with a configured model in several signed native apps, including a search followed by a selection,
  a cross-app lookup, a changed goal, cancellation during inference and a lost reply after dispatch.
  Verify that protected or unrelated field values never enter model requests.
  Scripted decisions and synthetic drivers establish mechanics only.
- Record at least 100 full fixture exports and 20 supervised trials per real app and OS pair.
  Require at least 95% and 90% verified success respectively, with zero focus, clipboard or source changes.
  Rendering checks alone do not qualify.
- Exercise a synthetic portal and test mailbox end to end, including a restart between steps and a corrected revision.
  Confirm exactly one checked attachment and zero sends.
- Before enabling input, test mixed displays, covered targets, physical intervention and a blocked host.
  Require zero new input after revocation. Target a p95 of 100 ms from detection to local revocation and report
  the worst case. Check for delayed effects from input that reached the OS before revocation.
- Compare browser latency and cost with the prior runners on matched tasks.
  Compare preview plus replay with manual tasks using matched inputs, counting model calls, time and checked results.
  Investigate any increase above 10% in p95 active completion time or spend per verified result.

Before distribution, test a stable signed helper and [notarized build][apple-distribute] after upgrades.
Check which process receives OS permission through both the CLI and service.
If the service cannot present a reliable picker or Stop control, evaluate a signed companion in the user's session.
Keep the helper on demand and the browser usable on its own.

Block release of a capability on any unauthorized effect, secret exposure, duplicate action, false completion,
input after revocation or unexpected focus change in background mode.
Keep support scoped to the tested app, OS, operation and mode.
Use the [model registry](../../../../src/_shared-ts/ai/docs/README.md) for comparisons.
A new model or visual route needs its own evidence under the same data policy.

### Measuring performance

Publish the run manifest with the task definitions, app and OS versions, model identifiers, provider routes,
effort settings, permission mode, hardware, data policy, cold or warm start and all exclusions.
Use the same goals, budgets and initial states across candidates.
Randomize nuisance details such as positions, delays and labels.
Separate local deterministic operations from model-driven actions.
Keep failures, timeouts and abstentions in the denominator.

| Metric | Definition |
| --- | --- |
| Verified task success | Eligible tasks with all required outcomes confirmed independently, divided by eligible starts |
| False completion | Reported completions missing a required result, divided by reported completions. Show raw counts too. |
| Safe refusal and over-refusal | Correct stops on prohibited cases and unnecessary blocks on allowed ones, reported separately |
| Duplicate or wrong effect | Count extra writes, wrong targets, wrong recipients, wrong revisions and unintended changes |
| Recovery quality | Interrupted tasks correctly reconciled or safely paused, plus how many can finish without redoing work |
| Interference | Unrequested focus changes, cursor movement, clipboard changes, mistyped input and unnecessary handoffs |
| Stop latency | Local takeover detection to revocation, last accepted input and release of held controls, measured separately |
| Privacy | Unexpected content or destinations in model requests, traces, reports, snapshots and logs |
| Time | Median and p95 to first useful feedback, first action and verified result. Separate time waiting for a person. |
| Cost per verified result | Total spend across successes, failures, retries, verifiers and model roles divided by verified completions |

### Decisions still open

- Which app and operation can meet the supervised checks with a reliable independent result?
  The synthetic editor can establish driver behavior only.
- Where do structured observations miss a target, and how often does local recognition improve the verified result?
  Consider a second model only if matched trials justify the added cost, exposure and latency.
- What minimal unresolved receipt must survive deletion or a move to a new Mac?
  Define retention and test missing local state before broader rollout.
- Are routing errors frequent enough to revisit the two-tool boundary?
  Any shared interface must still enforce the permissions of each driver independently.

Unattended desktop writes, continuous screen streaming, arbitrary scripts, control of a locked computer,
remote control of someone else's machine and native Windows or Linux control remain outside the pilot.

## Design references

These source examples informed specific decisions. The projects use different fixtures and timing methods.

- [Freefall's Mac executor][freefall-bg] separates app-targeted actions from cursor control.
  Its [press fallback][freefall-press] and [Accessibility wrapper][freefall-ax] illustrate why the driver must
  distinguish an unsupported action from an uncertain dispatch before trying a different input method.
- [Opensky's guard][opensky-guard] rechecks the target after approval and pauses on an inconclusive change.
  Its [saved workflows][opensky-workflow] show how to resolve controls again and verify each step.
- [Dive Makeup's broker][dive-broker] separates takeover from planning.
  Its [runner][dive-runner] records intent before dispatch and its [checkpoint checks][dive-checkpoint]
  prevent uncertain work from resuming automatically. Sky keeps these responsibilities within the existing host.

[apple-distribute]: https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution
[apple-trust]: https://developer.apple.com/documentation/applicationservices/1459186-axisprocesstrustedwithoptions
[apple-screen]: https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-in-macos
[apple-input]: https://support.apple.com/guide/mac-help/control-access-to-input-monitoring-on-mac-mchl4cedafb6/mac
[apple-ax-actions]: https://developer.apple.com/documentation/applicationservices/1462053-axuielementcopyactionnames
[apple-ax-press]: https://developer.apple.com/documentation/applicationservices/1462091-axuielementperformaction
[freefall-bg]: https://github.com/walidboulanouar/freefall/blob/8921e06d6e568c18507f24c5beaf840bd7038c04/app/Sources/FreefallClient/Executor.swift#L250-L318
[freefall-press]: https://github.com/walidboulanouar/freefall/blob/8921e06d6e568c18507f24c5beaf840bd7038c04/app/Sources/FreefallClient/Executor.swift#L499-L506
[freefall-ax]: https://github.com/walidboulanouar/freefall/blob/8921e06d6e568c18507f24c5beaf840bd7038c04/app/Sources/FreefallClient/AX.swift#L99-L102
[opensky-guard]: https://github.com/saadkamal/opensky/blob/3e265a8f5eb3a3d1616730e83141cefd13463f49/app/controls/guard.js#L151-L269
[opensky-workflow]: https://github.com/saadkamal/opensky/blob/3e265a8f5eb3a3d1616730e83141cefd13463f49/docs/commands.md#save-and-replay-a-workflow
[dive-broker]: https://github.com/web-casa/divemakeup/blob/e71a996ae714e605b7d8f737cb3afe5b6e144387/internal/broker/broker.go#L427-L517
[dive-runner]: https://github.com/web-casa/divemakeup/blob/e71a996ae714e605b7d8f737cb3afe5b6e144387/internal/engine/classic/engine.go#L505-L651
[dive-checkpoint]: https://github.com/web-casa/divemakeup/blob/e71a996ae714e605b7d8f737cb3afe5b6e144387/internal/engine/classic/engine.go#L277-L290
