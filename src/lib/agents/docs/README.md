---
created: 2026-12-17
updated: 2026-12-30
---

# Agent setup

Open **Agents → New Agent** in the owner’s Sky and describe a responsibility.
An agent owns decisions across assignments and learns from the owner's feedback.
A routine can run in the current Sky without a separate workspace.
The builder suggests **Automations** for scheduled work and **Chat** for a single request.
Both paths open an editable draft. Taking either path does not send a message, schedule work or create an agent.

Type a description or use the [same dictation field as to-dos](../../../service/handler/day/docs/README.md).
A starter example begins the interview immediately.
**From my notebook** looks for repeated topics across distinct indexed entries on this computer.
Choosing a notebook suggestion puts its proposed wording in the editor for review.
Supporting excerpts stay on the owner’s Sky.

Each turn uses **Settings → AI → Models → By Task → Agent builder**, which defaults to Reasoning.
This setting controls setup questions and the brief independently of the new agent’s own model.
Sky sends only the description, the questions and answers so far, and a finish flag to the interview model.
Tapping a single reply sends it immediately.
For a question with checkboxes, **Continue** submits the selections and any typed or dictated details together.
Enter adds a line in either interview editor. Command+Enter or Ctrl+Enter submits.
Each turn proposes a complete brief and can ask one follow-up about a consequential gap.
If the work is clear but the intended result is missing, ask how the owner would recognize a good result in context.
Use a result the owner has already described without asking them to repeat it.
**Setup Progress** shows what the model understood, the current topic and likely follow-ups.
The topics can change as the owner answers. They never gate creation or grant access.
**Review now** uses the current proposal or incorporates a pending answer before review.
Review replaces the conversation. **Back to interview** restores it without another model call.
Manual edits to the brief take precedence over later proposals.
Sky retries an incomplete response or a temporary service failure once within the original deadline.
If the model remains unavailable, the owner can edit a local draft.

## Setup sessions

The first submission or explicit save gives the setup its own ID.
The owner’s Sky keeps revisions under `DIR_USER_DATA/state/ai/agent-builder/<id>/`, outside guest mounts.
The tab keeps unsent edits against the revision they came from.
**Save & exit** saves them to the session, and **Agents → Agent Setups** resumes the latest revision.
Starting a new setup leaves earlier sessions intact, even with the same collections.
An old tab cannot overwrite a newer revision.
Creation records the final brief and leaves a read-only transcript.

The address bar identifies a session and step.
**Copy session link** saves a fixed revision to revisit after edits without running the interview again.
The link requires access to the owner’s Sky.
For diagnosis, read `GET /agents/_api/builder/sessions/<id>?revision=<n>` on that Sky.
Omit the revision for the latest state.
Each successful turn includes the model, effort, prompt fingerprint, time and attempt count.
Only the submitted conversation and finish flag go to the interview model.
Keep access choices, diagnostics and session history out of the agent’s notebook.

## Review and creation

Review shows the outcome and approval rule. **Full Brief** opens the editable Markdown.
**Required Resources** shows what the work needs and which permissions are still missing.
The owner can link a folder or select collections here.
Datasets, calendars, accounts, repositories and purchasing come after creation.
**Settings & Access** controls initiative, approvals, shared models and optional access.
Keep this authority separate from the model output. A description of a duty grants no access.
Collection sharing requires a review of the selected documents.

Creating an agent requires SmolVM on the service's PATH or in `~/.local/bin`.
Sky uses the SmolVM 1.45.5 CLI with private network blocking and a separate state directory per agent.
On macOS, [SmolVM 1.45.2](https://github.com/smol-machines/smolvm/releases/tag/v1.45.2) fixed a
[shared folder bug](2026-12-22-shared-folder-hard-links.md) that could leave a file read-only in the VM
after the guest removed or replaced one of its hard links.
After upgrading SmolVM, wait for each running agent to be idle, then use **Restart agent** to load the new runtime.

Opening **New Agent** starts preparing Ubuntu, a public Sky checkout, its pinned Linux Bun and dependencies.
The first creation waits for that installation only if it is still in progress.
Later agents boot from the local copy.
Chat can open as soon as the guest service responds, while Chromium and the optional portrait finish separately.
The guest uses the host notebook's timezone, falling back to the host system timezone and then UTC.

Set the SmolVM size and assignment limits in **Settings & Access** during setup.
For an existing agent, open **Settings → Machine & Work Limits**.
Saving never stops a running machine.
Sky checks the original mounts and port and applies a requested size before the next start.
Storage and overlay can only grow. Machines without an explicit plan keep their existing size.
The usage sample reports CPU across cores, memory and the Linux root filesystem, which lives on the overlay.

The starting brief seeds `me/about.md` in a new notebook.
The host keeps the original brief so the owner can see exactly what they provided.
The original name fixes the folder and URL.
Profile edits go to a revisioned `profile.json` beside the immutable `agent.json` that identifies the registration.
The guest keeps that folder key when its display name changes.
It updates only the name and role still matching their previous values in **Settings → About Me**.
Custom instructions and personality stay in the guest's own notebook.
Replace or remove a photo in **Settings → Identity & Brief**. Generating each preview incurs a separate image request.
Agent mode uses these responsibilities to decide when to take initiative.
Model sharing and collection access have separate controls. The brief grants no credentials or external access.
The interview preserves an explicit name or portrait preference.
The **Agent identity** model suggests a matching name and portrait description when the owner reaches review.
It gets the role, outcome, personality, requested name and portrait preference, and recent rejected names.
Sky checks availability locally and saves the pair with the setup. Manual setup works offline with an editable placeholder.
**Regenerate** changes that suggestion without requesting an image or repeating the interview.
**Upload photo** saves a square PNG alongside the setup revision. Later revisions reference the same file.
Creation copies the selected PNG into the host registration before first boot and skips image generation.
Without an upload, creation requests one paid portrait when OpenAI is connected. Otherwise the agent uses an initial.
For a generated portrait, the image provider receives the final name, role and photo description once during setup.
Keep photo details out of the guest's instructions and the rest of the brief out of the image prompt.
Restarts and retries do not request another portrait.
Connect dedicated accounts in the owner's **Agents → Profile** before trying the
[press release workflow](../../../../docs/public/todo/roles-and-agents.md#first-trial-in-smolvm).

New guests check for [automatic updates](../../../../docs/public/upgrade.md#turn-on-automatic-updates) every minute.
During [migration review](../../upgrade/docs/README.md#what-the-coding-harness-does), the agent's selected
coding harness inspects committed source and migrates a staging copy of the notebook.
Each update also migrates the agent's notebook, starting from the build that created it.
The same [review](../../upgrade/docs/README.md#what-the-coding-harness-does) can identify unfinished requests
and improvements to existing apps for the agent to pursue after verification.
Turn off **Allow notebook changes** in the agent's **About Sky** to update only the app. Restarts preserve that choice.
For an agent created before this default, turn on both switches there.

The guest stores active assignments outside the notebook.
After boot, before the scheduled pass, it runs the ordered steps in `migrations.ts` against its saved assignments.
A direct Heartbeat check can also catch up before the first scheduled pass.
Each write checks the assignment revision. If interrupted, the guest replays unfinished steps from its last checkpoint.
Version 3 drops execution switches and per-assignment preference snapshots.
It recognizes the original generated assignment instruction and success criteria together.
Only this generated handoff is upgraded from draft preparation to execution, subject to the same host grants.
Pauses, revocations, custom grants, explicit reviews and unconfirmed effects remain in force.
The immutable registration is read through a migration adapter. Guest preferences are written to the current format.
A disabled checkout setting stays disabled even if an older registration also contained a dormant checkout flag.

Version 4 classifies resource and maintenance waits locally.
An active Heartbeat and a saved milestone can both start the guest's [question reviewer](../requestReviewWorker.ts).
They share one detached job and return once it starts.
The reviewer reads current assignments, including invitations on completed work.
Each saved batch records which questions it checked against that evidence.
After an interruption the next active Heartbeat can resume from those checkpoints.
A build, capability, permission, feedback or progress change calls for a fresh review.

The reviewer waits for the model outside the assignment lock.
Before applying a result it rechecks the active Heartbeat, assignment, grant, action receipts and saved work.
Heartbeat shows a failed review while it still applies to that revision.
The job records counts and bounded diagnostics. Assignment history holds the original question and reason for each change.
A classification preserves the invitation revision. Revising the question changes it.
Retiring a question beside product cards leaves the cards and all prior choices intact.

Version 5 removes generated daily limits from matching handoffs and clears their obsolete waiting messages.
The agent preserves explicit settings, custom grants, past attempts and pending decisions.
A previously paused Projects schedule transfers its pause once to existing assignments.
Resume them individually in **Work**. Later Projects changes have no effect on the agent.

The reviewer can cite later owner input or progress on this assignment.
It cannot supply an answer, accept a deliverable, change permissions or settle a broker request.
A repair needs independent evidence from the original operation before a read-only diagnosis can return to verification.
Heartbeat can withdraw a stale question about automatic terminal output after the monitor verifies that same incident.
The agent still runs its independent review and respects the owner's completion settings.
A possible write, rollback or interrupted repair still needs its own resolution.

The notebook updater owns changes to the written profile and Heartbeat charter.
For a guest with notebook changes enabled, it prepares exact generated text changes on the staging copy for review.
Keep custom instructions, dates, schedules and pauses. Never strip a matching phrase outside a generated block.
While a notebook update is pending, readers recognize the original builder block and unedited default charter.
This lets an app-only update honor the current settings without overwriting the notebook.

## Sharing model access

New agent setup selects **Use my AI connections** by default under **Settings & Access**.
The owner can adjust the daily limits or opt out before creation.
The creation screen discloses provider charges beside the action.
Saved drafts and existing agents keep their settings.
Change access later in the agent's **Settings → AI & Shared Models**.
The [Codex subscription](#codex-in-the-vm) is an independent, per-agent grant.

Both Sky installations need this feature.
The agent chooses its own presets and constructs its own requests.
Agent notebooks default to Gemini 4 Neon at High effort for all language roles, including Reasoning, Balanced and Vision.
Existing agents inherit these defaults when their build updates.
Saved role choices, task and tool overrides, and preset edits take precedence.
These defaults require a Gemini connection on the owner’s Sky when sharing is on, or in the agent’s own Sky otherwise.
Chat image generation still needs OpenAI.
Keep the owner’s service running while the agent uses shared models.

The host initiates a private channel through SmolVM after checking the machine and its folder and port mappings.
A small process running as the guest’s Sky user serves `~/.sky/inference.sock` inside Linux.
This works with existing machines without adding a mount or opening a host port.
The guest SDKs keep their native request formats, streaming, token counting and cache behavior.
The provider key stays on the host. The relay has no interface to the owner’s notebook, tools or chat.
The connection goes away while the owner’s Sky restarts.
Pi repeats a lost request for up to a minute, which outlasts that.

Treat the VM as an untrusted caller, even when its agent prompt says to stay within a role.
The host allows specific model operations for Sky’s built-in Anthropic, OpenAI, Gemini, OpenRouter, Cerebras,
SubQ and Jev models. It also allows recently replaced built-ins because an agent’s machine updates after the owner’s.
It also accepts OpenAI image creation and edits, and transcription with inline files.
It rejects arbitrary destinations, redirects, saved response references, hosted file retrieval and server tools.
Live voice and account management require separate access.
The host sees the request and response in transit, and forwards the request to the chosen provider.

Validate references where the provider can act on them.
For example, an HTTPS image source can ask the provider to fetch a resource.
The same URL in the input of a local tool call records an action in the VM.
The relay recognizes those data fields by provider, position and message type.
Keep checking adjacent content blocks, hosted tools and account references.
The relay supplies a diagnostic in the error body and a host-generated header so SDK error formatting cannot erase it.
Only stable rules, known schema names and positions enter the diagnostic. Never forward provider errors or field values.

Shared model access is unlimited by default, with optional daily request and image limits per agent that reset on the
host’s calendar day.
Token checks do not count toward those limits; retries do.
Costs vary by model and request size.
The optional OpenRouter ceiling limits the input and output prices per million tokens on shared requests.
The host supplies that routing constraint and rejects guest-supplied providers, plugins and model fallbacks.
Use the OpenRouter key's credit limit to cap total spending across everyone sharing it.
The host keeps the settings and current day’s per-model counts in `inference.json` and `inference-usage.json`
beside the registration. Disabling sharing closes the channel and cancels active calls.
Separate guest keys and any existing SmolVM credential bindings have independent permissions and billing.
Remove those separately when the guest no longer needs them.

### Independent provider access

Don't add a SmolVM credential binding to give an agent its own provider account.
Sky starts every VM through its network gateway, and SmolVM refuses to start one that also has a binding.
On an agent that Sky started, a new binding has no effect until the next start, and that start fails.

An older VM may still have a binding.
Check that shared models are on in **Settings → AI & Shared Models**, then remove the binding.
This works while the VM runs and doesn't restart it.
Settings shows the exact command, for example:

```sh
smolvm --state-dir "$HOME/.sky/agents/atlas/vm" machine credentials remove --name sky-agent anthropic
```

## Agent mode

The optional `agent` object in the installation's `~/.sky/config.jsonc` identifies the notebook in the sidebar and
the phone's More menu. It is independent of headless operation and update settings.
Only the name and role are required.

Chat, Heartbeat, assignment execution, maintenance and terminal sessions share the
[autonomy instructions](../prompts/autonomy.prompt.md) when the installation has a valid agent identity.
Sky loads them when assembling each system prompt so existing agents inherit updates without rewriting their profiles.
These instructions guide decisions within each task. Tool access, review requirements and host permissions remain
separate checks.

Only the owner's Sky can create and manage agents.
Once the service sees an agent configuration it refuses those operations for the rest of its lifetime,
even if the file temporarily disappears during a settings update.
The guest still serves its own portrait, chat and assignment endpoints.
A link to the agent directory in a guest opens **About Me**.

```json
{
  "agent": { "name": "Atlas", "role": "Press relations" }
}
```

On setup and subsequent starts the host supplies those two fields from the registration and copies its optional
`portrait.png` to the guest's own `~/.sky/portrait.png`.
The guest renders its local copy or the agent's initial. It never needs access to the host's registration directory.
Click the identity to open **About Me**. The Sky wordmark still opens **About Sky**.

### Heartbeat

Every agent gets a **Heartbeat** system automation in its own notebook, including existing agents on upgrade.
The service installs it when it sees an agent identity. It preserves edits, pauses and deliberate removal.
The ordinary Automations scheduler runs `agent:heartbeat`. No open chat or prior assignment is needed.

The owner’s brief in **Settings → About Me** is a standing responsibility.
Heartbeat can start useful work from that brief alone and revisit the uncovered scope after a partial result.
A chat, a new file and a separate assignment are all optional.
**Identity & Brief → Initiative & Review** controls whether to start new work and which decisions require review.
Turning initiative off skips discovery and still follows up on accepted work.
Every agent can choose how to pursue the requested outcome inside the VM.
The broker, network policy, machine limits, pauses and owner instructions constrain the applicable actions.

Chat, Heartbeat, app feedback and reminders use one [agent turn](../agentTurn.ts) in the managed VM.
The [session](../chatSession.ts) loads the same instructions, model, conversation, workspace, receipts and coding jobs.
A Heartbeat is the agent taking a turn on its own.
Chat streams the response to the owner. Independent turns record an update and can choose a future check.
The [worker](../worker.ts) runs those turns outside the Automations process.
An unchanged wait uses no model call. Continuing a turn consumes no discovery check or assignment start.

One guest lock protects tools that can change the agent’s files or action history.
Chat can still inspect progress while the worker holds the lock.
The guest records the request before a direct Chat tool can act and marks an independent turn unfinished before acting.
On restart the agent can check uncertain broker actions and continue the interrupted coding job.
A snapshot choice is delivered only after its receipt and the corresponding feedback are both saved.
[Agent-hosted apps](#agent-hosted-apps) can signal that work is ready in their shared workspace.
The guest rechecks that context before using a tool and after its result, including pauses or intervening feedback.

Use a tracked handoff for a deliverable in Work, a required approach review or eligible follow-up on an
existing assignment. These keep their own grants, holds, action journals and verification rules.
When approval before starting is enabled, Heartbeat can propose work without exposing execution tools.
The worker still picks up accepted work if a new turn fails or discovery is unavailable.

The builder saves preferences separately from the text of the role.
Start review applies at handoff. A planner-requested proposal must cite an instruction in the profile or Heartbeat.
Only **Approve approach** on a current proposal releases an owner hold. A reply revises the proposal.
Final review and checkout preferences are read on each attempt. Existing decisions remain open.
A preference can never grant a resource, authorize a purchase on its own or override a stricter owner instruction.
The agent’s **Heartbeat** tab shows the schedule, progress, recent checks and any configured daily limits.
Select a check to see its outcome. **Configure** edits the same automation in the agent’s notebook.
Grouped schedules and older agents use the notebook’s **Automations** editor.
For example, “When a shared brief confirms a launch date, prepare a private announcement for my review.”
**Agent turns** in **Settings → AI → Models → By Task** defaults to **Reasoning**.
An existing Chat selection carries over, followed by the Heartbeat selection if Chat had none.
Share any needed collections separately.
**Work** shows results and links to **Heartbeat**.

Chat and app feedback can start a continuation immediately.
Pausing Heartbeat stops scheduled checks and new attempts. Pause individual assignments in **Work**.
**Run now** can check for duties while paused. Accepted work waits for Heartbeat to resume.
Projects supply context. An agent can act on a delegated task without a project schedule.

Before planning new work, an active Heartbeat checks for ready to-dos and missing resources on accepted assignments.
It checks the guest browser installation and readable folder grants only when relevant.
It leaves the question in assignment history and queues one recheck per observed resource version.
An unavailable probe supplies no evidence of a change. A confirmed removal followed by restoration allows another try.
An approach hold, a pending broker action or an owner review keeps its own release condition.
In a managed guest Heartbeat starts a bounded worker so a long attempt can continue after the check finishes.
The next active check picks up eligible work after an interrupted handoff or service restart.

Heartbeat also checks the latest assignment runs in a managed guest.
An active assignment with a ready draft can still have a failed attempt.
Heartbeat reports the execution state separately from saved progress and checks for a queued retry before
reporting an earlier failure.
For a shared limit or the older browser-history refusal, it can test the host with a synthetic local tool call.
This check uses no provider key or model request. Only a positive result can release the affected attempt.
Older runs require a matching unfinished mission and a successful browser read followed by the exact relay error
in the private Pi session. A generic terminal failure alone cannot establish the cause.

During a parent restart the guest can lose the shared model socket between two successful checkpoints.
The SDK then looks for a local provider key. The agent recognizes this error after a shared checkpoint
and waits for the connection to return.
For older guests that saved a hard failure, Heartbeat checks the preceding run, grant and owner action,
probes the restored host, then queues one retry against the original assignment and its receipts.
The check runs again on later ticks if the host was offline during the upgrade.

Heartbeat runs every five minutes by default. An interval checks standing duties at the start of a notebook day
and when a saved standing duty comes due. Hourly instructions also work without a planner-supplied due time.
A new readable folder link wakes the planner, including a snapshot containing existing files.
Watching future files additionally checks a metadata digest of visible entries in live links.
The poll sends aggregate counts and a digest. No filenames or contents are sent to the planner.
A link supplies input for a responsibility. Only the brief or a supported duty supplies an objective.
Heartbeat looks for the next duty on the next check until nothing else is due.
Scheduled times also trigger a review. An unchanged interval costs no planning call.

When an assignment waits or finishes, Heartbeat checks the remaining responsibility against existing work.
A verified duty can point to an independent next step on a waiting assignment.
The existing question stays open and the assignment keeps its grant, journals and budget.
The same instruction cannot keep rearming a wait without completed steps, an owner decision or a changed folder.
Only the uncovered part of a broader responsibility calls for separate work.
Heartbeat considers up to six changed document excerpts and sixteen open notebook items per check.
It reads the agent’s own Day lists and standing commitments, skipping completed items and project links.
An item can come back for consideration on a later day or at a specific time, including later today.
Changes to active projects prompt a fresh look at duties so the agent can see what’s already covered.
Planning calls and starts have no daily cap by default.
Optional limits in **Machine & Work Limits** retain the day's counts across changes and restarts.
Continuing an assignment consumes no new start. Recovery runs even if discovery fails or has used its allowance.
All model requests count toward shared usage when enabled.

For proposal-only checks the model receives a structural schema. Heartbeat checks field limits locally and gives one immediate
correction attempt with the affected fields and constraints. Rejected values and unknown keys stay out of the feedback.
If the plan still fails validation, the next planning check receives the correction as well.
For invalid plans and temporary model failures, the first retry is eligible after two minutes.
The delay doubles on each failed check up to an hour. The existing schedule determines when the check actually runs.
Pending handoffs keep their original decision and use the longer delay.
Shared access or quota refusals remain visible in health. They cannot start a local repair of the access policy.

A proposal to track a scheduled duty needs a passage from the role or the Heartbeat instructions.
Work prompted by Heartbeat instructions, a notebook item or a verified delivery must also cite the role responsibility.
The original notebook entry is checked again before handoff. It cannot grant terminal access or authorize a purchase.
The brief records the reason and passages. The planner’s description cannot serve as evidence for the draft.
In a managed VM a standing duty can include technical work, such as checking and repairing a local service.
The agent can delegate this work to the terminal without an owner message, subject to the same go-ahead and pause settings.
The agent can install tools under its own account and manage its processes.
It reports what it changed, why, what it verified and how to undo it.
The system package policy and host permissions still apply.

A shared document can start one assignment across revisions.
An updated excerpt can answer an outstanding factual question on an existing assignment.
It cannot grant the go-ahead for a proposal or replace a draft awaiting approval.

Before accepting a proposal the agent rechecks its identity, role, Heartbeat charter, sources and assignments.
Saving the decision before creating the assignment lets a later run finish an interrupted handoff without
creating a second assignment or restoring a revoked grant.

### Operational health

In a managed VM the service checks whether automatic day startup actually saved a start time.
It also observes the scheduled worker, automation settings and run history, and each active automation.
Three consecutive failed attempts against the same operation appear in `/health` and `sky agent:maintenance --health`.
Repeated polls of a worker result count once. A quiet minute leaves a job’s failure count alone.
A deferred check can record other work, including starting an investigation, without clearing the original failure.
The detached worker reports the actual outcome to the monitor. A valid check with no work due counts as a success.
A successful retry clears the failure. Day failures apply only to the current local date.

The service keeps counts, timestamps and known error codes in `~/.sky/agent-health.json` across restarts.
It excludes raw errors and uses a digest to distinguish automations without copying charter names into a brief.
Keep this state independent of the notebook and skip both Today links and focus rows for repairs.
The failing operation can be the write to that very page.

The agent gets operational issues during its turn.
For an incident involving a tracked assignment, Heartbeat can open one isolated repair in Work,
subject to any owner limit on starts.
For assignments the monitor groups matching failures by digests of the affected assignments and attempts.
A failed assignment can already be held indefinitely, so one hard failure can warrant diagnosis.
Repeated tool failures, identical progress and interrupted attempts require three observations.
Polling the same run again never contributes another observation.
The repair has its own terminal sessions. It cannot authorize an external action, edit the original assignment,
or change the parent installation. A parent fix can be tested separately and submitted for review.
Heartbeat reserves the repair handoff separately so an earlier assignment waiting to write to Today can resume after recovery.
After a tested local repair, Heartbeat can queue one verification attempt on the original assignment.
The retry keeps the original grant, pending approvals, action history and effort limits.
Every affected assignment must show new work under the same instructions before the monitor records recovery.
A completed open to-do, newly confirmed action, independently accepted deliverable or verified terminal result can count.
An interrupted terminal job must succeed in that job, and repeated tool failures require success with that tool.
Changing notes or saving an unchecked draft proves nothing. Three such checkpoints leave the retry unconfirmed.
Only the monitor can supply the incident ID. Existing read-only investigations keep their original scope.
The agent checks the incident before a read-only diagnosis and again before commissioning one reversible repair.
If either report lacks evidence, the agent can request one read-only check with the specific gaps for that stage.
The journal identifies these checks separately so a new scan can finish verification without repeating the repair.
Pi can save truncated command output automatically.
Keep those logs in the journal as diagnostics. They provide no proof of a repair or of recovery.
A deliberate write, even in a temporary directory, still counts as a change.
An interrupted repair needs a check for partial changes before any more work.

The agent releases the worker after the repair so an idle reload and the original operation can run.
The service retries day startup every 30 seconds. Automations retry on their own schedules.
Forcing an extra run could duplicate external actions or bypass a pause.
Only a successful retry of the affected operation records recovery for that incident.
A missing alert, changed command or new calendar date cannot establish recovery.
For day startup, the agent also rereads the saved start time.

The agent leaves a private report with the diagnosis, changes, verification and undo instructions.
The reviewer can correct a missing citation once against the same evidence after Sky rechecks the receipt.
New monitor-created repairs can close automatically when the owner allows automatic completion,
the service confirms recovery and the independent reviewer explicitly finds no decision for the owner.
Restrictions, unresolved evidence and unsuccessful retries leave a decision for the owner.
This workflow grants no additional privileges or update permission.

### Service recovery

In a supervised managed VM the official launcher runs a [watchdog](../maintenance/watchdog.ts) as the guest user.
It owns one service child and stays outside the child’s event loop, Heartbeat, Projects and any local Sky worktree.
An existing guest picks it up when the updated service starts.
Normal reloads return to the shell so the updater can recover the checkout and select the installed runtime.

The watchdog probes local HTTP every 15 seconds and listens for progress from its own child.
Degraded HTTP still proves the service answers. Upgrade pauses suspend the checks.
Allow five minutes for startup or a stalled scheduling check, and four missed probes for a service outage.
A responsive child rechecks for other active work before leaving.
Only an unresponsive child can be terminated directly.
If a local copy failed, the watchdog deselects that process’s copy and preserves its worktree.

Guest scheduling runs separately from inbox sync and checks immediately after startup, then every minute.
It rejoins the existing detached worker or checks what is due through the usual ledger and pause rules.
A long assignment may keep the worker occupied indefinitely. The watchdog never kills or replays it.
Verification requires a responding service and a completed pass observed running by this child.
This verifies the scheduler. Each failed operation still needs its own successful retry.

`~/.sky/agent-watchdog.json` records attempts across reloads.
Allow five minutes between automatic service restarts and at most two per hour or per unverified incident.
If both fail and the service has exited, the watchdog can request one VM restart tied to the current boot.
The host checks the request again before shutdown, including upgrade state and surviving guest work.
The request expires with the boot and cannot be renewed until verification.
Check `sky agent:maintenance --health` for pending or blocked recovery even if HTTP is down.

### Maintenance reports

The owner’s service checks each registered VM independently of guest Heartbeat and Projects.
Once a minute it verifies the VM mappings and reads a [bounded report](../maintenance/report.ts) from a responding guest.
The report carries incident IDs, states, timestamps, attempt counts, known failure codes and optional Work or build IDs.
The host writes the descriptions. Terminal output, owner replies and model text stay out of automatic notices.
Older guests can still be monitored for availability without supporting this report.

**Needs You** shows decisions and blocked incidents once, using the question in Work when one is available.
The agent's **Software & Updates → Maintenance** shows active incidents and recent verified recoveries.
The global service sidebar stays focused on Sky itself.
An unanswered question, a blocked recovery or an exhausted restart budget needs attention immediately.
Allow 15 minutes for an investigation to start, an hour for assigned work or an update reply to progress,
and ten minutes for a missing service or unreadable report.
An intentional stop clears the outage timer.

The host saves the last snapshot per registration so polling and service restarts do not repeat Activity entries.
Activity distinguishes guest reports from outages observed by the host.
A watchdog restart report says if it deselected a stalled local Sky copy and preserved the edits.
A returning connection clears the outage notice. Only a positive guest check can report verified recovery.
Open the linked assignment for the diagnosis, changes, checks and undo instructions.

### Recovering from a failed app update

Inside a managed VM, `sky agent:maintenance --enable` allows an active Heartbeat to investigate failed app updates.
Use `sky agent:maintenance` to inspect the latest result and `--disable` to revoke the permission.
This duty requires automatic updates between assignments.
A retry leaves any notebook migration to the updater, which checks its plan again.
Only an actual updater failure for the current CI-approved target can start it.
General repairs run through Work. They cannot trigger this updater retry or change its permissions.

The guest’s Reasoning model reads the failure and commissions a read-only investigation from its terminal agent.
It can then delegate a reversible user-level prerequisite repair or ask the owner for a decision.
The terminal runs with the guest user’s shell access.
The VM provides isolation from the host. The inspection and repair limits are instructions to the terminal agent.
The update duty grants no extra privileges, notebook access or authority to approve releases.

The guest records each mission in its local upgrade state before launching it.
Open **Review update** in the agent’s Profile to inspect the evidence and answer an outstanding question.
The guest checks the question, build and maintenance permission again when saving an answer.
From inside the VM, use `sky agent:maintenance --target <full-commit> --reply "your decision"`.
An answer allows a fresh investigation of that target under the same permission and update policy.
It cannot release a rollback hold.

After a verified repair, Heartbeat requests a retry and exits so the regular updater can wait for idle time,
recheck the release, apply it and restart the service.
A later Heartbeat checks the running service, installed revision, runtime and health endpoint before reporting success.

### How an agent chooses its next assignment

Chat handoffs and Heartbeat share one [agent worker](../worker.ts) in the guest.
It considers active assignments, checks grants, prerequisites, start dates, effort limits and outstanding questions,
then compares the work that can advance.
The agent’s **Settings → AI → Models → By Task → Agent priorities** follows **Background Decisions** by default.
The decision model scores urgency, importance, role fit, possible progress and the cost of delay.
It sees bounded context from the agent’s own profile, goals, commitments, projects, recent decisions and relevant memory.
That context helps order the work. The drafter still needs authorized evidence for each claim.

The first eligible attempt after owner feedback takes priority over background scoring and the rotation.
The saved run names the owner action it received, so a restart cannot spend the same priority twice.
Pending live app signals come next. They can bring a planned check forward within the owning workspace.
Otherwise deadlines through tomorrow come first. If scoring fails, deadlines and request order break ties.
One ready assignment needs no scoring call.
After each attempt, reread the assignments so new evidence, cancellations, approvals and dependencies take effect.
The guest saves scores, input fingerprints and waiting reasons under its local state directory.
An unchanged wait costs no model calls. A failed attempt needs changed inputs, verified recovery or an explicit retry.
The next active check continues an attempt that was cut off.
An independent check can request one immediate revision before the agent asks for help.

Today links up to three current priorities under **Most Important**, with actionable work above waiting work.
Today links to the assigned outcome. The agent can organize the supporting work as to-dos inside the assignment.
Only replace focus rows the agent wrote and the owner left untouched. Preserve summarized days.
Both kinds of links open Work in the agent’s notebook.

## Host broker and activity

Update Sky on the Mac and in the VM to get the guest tools.
The Mac can start sampling processes on an already running VM once it verifies the agent's mounts and port.
Check **Activity** for process sampling and network controls separately.
Before stopping an older VM, check for direct SmolVM credential bindings.
They prevent a restart with network controls. Verify replacement access for programs using them before removing them.
Use **Restart agent** once to bind the network gateway for an existing agent.
The disk and both notebook mounts stay in place.
Until that restart, the profile reports that network controls are inactive.

The Mac chooses the VM and binds each relay to the current registration after verifying the mounts and port.
The unprivileged guest can send bounded operation requests over HTTP on `~/.sky/broker.sock`.
The Mac accepts no caller-selected identity, absolute host path, credentials or approval flags.
The relay runs in a separate Bun process with a reduced environment.
The OS user is still shared with Sky.
The process boundary keeps guest frames out of the main service but gives no protection against arbitrary code
execution under that Mac user.
The package worker and privileged Linux observer receive no messaging requests.

**Profile → Accounts and Permissions** connects Slack user tokens, Gmail with a separate OAuth grant, and
Telegram accounts by Beeper Desktop account ID.
Start Gmail sign-in from a browser on the Mac with a Google OAuth client configured under **Settings → Connections**.
For Slack, use a user token with the history scopes for the intended conversation types and posting access if needed.
Each Slack identity includes both the workspace and member IDs.
Gmail checks the Google subject and mailbox address.
Telegram checks the Beeper account, member and destination chat.
Use **Settings → Connections** to find the responsible profile or disconnect an account left by a removed agent.

Connecting an identity gives no agent access.
Grant read, private drafting and sending independently for exact Slack channel IDs, email correspondents or Beeper
chat IDs. A personal account needs an explicit grant per agent.
Broker credentials stay in the Mac Keychain outside normal mailbox enumeration.
An agent's Telegram account stays excluded from personal Beeper capture even after disconnection.
Explicitly reconnect it as personal to release the reservation.

The guest tool is `agent_broker`. Run `sky broker:request '{"op":"accounts"}'` in the VM to inspect the visible grants.
The guest can poll selected agent-owned conversations into its own `messages/` directory.
Recent-message polling and text previews can miss bursts, longer bodies and attachments.
Private drafts stay on the host and can be reopened by reference under the same grant.
Only a separate send request can deliver a draft.
**Work** displays the exact pending action. Approving consumes it before execution.
Revocation or replacement invalidates the request. Check the provider before retrying an interrupted send.
Direct agent chat reserves the turn before requesting a broker action.
Private assignment approval continues to authorize only the draft.

### Datasets

See [Datasets](../../datasets/docs/README.md) for full-history reads, agent ownership and approvals for changes.

### Calendars

**Settings → Resources → Calendars** shares availability or event details through a specific connected account.
See [Calendar](../../calendar/docs/README.md) for identity, broker permissions and Heartbeat coverage.

### Linked Folders

When the interview identifies a local folder, it pauses for **Link folder** and resumes at the next question or review.
**Set up later** keeps the folder visible in **Required Resources** without asking again.
The model can suggest file operations, but only the owner chooses a folder and sets permissions.
For optional access use **New Agent → Settings & Access** or **Settings → Resources** on the owner's Mac.
A native selection creates a 24-hour preview in machine-local storage.
Saving a draft grants nothing. Linking or creating the agent binds the selected directory to that registration.
The owner can change access, suspend a link or unlink it while the VM is stopped.
Deleting the agent drops the links before its registration goes to Trash.
The files stay in their current locations, including changes already made by the agent.

For a batch of photos, enable **Include subfolders** and allow creating subfolders and moving files.
This lets the agent move a finished photo into `processed/` while leaving edits and Trash disabled.
With **Include future files** off, access follows the file identities captured at preview and entries the agent creates.
A new file at the same path does not inherit access. Changes made in place remain visible.
A folder can contain up to 10,000 entries. Hidden names, symbolic links and multiply linked files are excluded.

In the owner's **Chat**, a managed agent can check active folder names and permissions with `list_linked_folders`.
This lookup starts no project and reads no files.
Assignments use `linked_folders` and chat inside the guest uses `agent_broker`.
Start with `{"op":"folders"}`, then use `folder.list` with a folder ID and follow its `after` cursor.
The guest sees relative names. The Mac checks the directory, grant and file version on each operation.
`folder.read` returns document text or an oriented image preview for the model.
Create and modify accept UTF-8 text. Moves stay inside one link and require an unused destination.
Trash uses an exclusive move into the Mac's Trash and fails closed across volumes.
Each operation counts toward the broker's hourly limit, including each read and move.

**Ask** queues one exact change in **Needs You**, also available in **Work**.
A separate `folder.request` can ask the owner for read access or switch a disabled write permission to **Ask**.
The registration lock covers validation and execution. Changing a grant cancels its pending actions.
A missing or replaced directory requires the owner to restore the original or link the new folder explicitly.

### Network, browser and independent review

SmolVM starts with private destinations blocked and a separate loopback decision process per VM.
The launch token travels through host pipes and the SmolVM environment.
The gateway survives a Sky service reload. If it exits, new mediated TCP connections fail closed.
Restart the agent to bind a replacement.

By default Sky records new public TCP flows and allows them.
Restrictions match exact destination IPv4 addresses and optional ports.
Reported hostnames are untrusted hints. DNS uses SmolVM's resolver and existing connections can stay open.
**Pause broker** blocks dataset access, calendar reads, linked folder operations, messaging, browser actions
and new mediated TCP connections.
Use **Stop agent** to interrupt running work. Assignments continue after the next start. Cancel one to end it.
General internet access still permits activity outside the broker.

The root observer runs a fixed host-supplied script in Ubuntu over a separate SmolVM stream.
It can report process and socket samples without a running TCP gateway or guest Sky service.
Only the host gateway can allow or deny a new connection.
The tested kernel lacks tracefs and kernel BTF. The observer samples process metadata and socket inodes from
`/proc` once per second and reports sequence gaps, truncation and missed heartbeats.
Short-lived activity can be invisible. A recent matching destination suggests a process association.
Guest reports cannot authorize a flow or prove that the guest is uncompromised.

Host browser sessions use one persistent Chromium profile per registration, separate from the owner's browser
and any earlier guest-local sessions. Use the sign-in window on the Mac for dedicated accounts.
Only grant trusted HTTPS sites. Automated reads disable page scripts.
Publishing and signup require distinct, explicitly listed same-origin POST endpoints and named text fields.
These controls cannot establish the meaning of a website action. A GET can have side effects.

**Activity** reads append-only metadata from the Mac runtime, outside both guest mounts.
The Mac assigns each operation a trace ID.
Follow an action to see the request, grant, one-time approval, execution and result where available.
An agent may report the ID of a chat turn to link related requests.
Only the Mac selects the trace, actor, permissions and approval.
Assignment responses and Linux samples are guest reports.
A provider receipt confirms acceptance, and a successful form POST confirms submission.
Delivery, publication and account creation need separate verification.
An interrupted action can lack a final record. Check the service before retrying it.

Highlights groups routine network and Linux samples by type and collapses earlier steps of completed actions.
Use **All events**, search or a detail view to inspect individual records, including older text records.
The overview uses the agent's time zone and up to 50,000 recent records.
Network rows group by transport, IP and port. Each Mac allow or deny is a decision on a new TCP connection.
Linux socket samples count separately and can include UDP.
Sky suggests a match only for a single recent Mac allow decision within 15 seconds on the same TCP endpoint.
The process name, reported hostname and time proximity cannot prove who contacted a site or why.
Older entries without structured addresses remain searchable and contribute no inferred addresses.

Local rules highlight coverage gaps, repeated denials, form submissions and uncertain sends without a model.
Sky flags a send or form submission with no recorded result after three minutes for manual verification.
New destinations, hostname hints and process names at known endpoints compare with the preceding seven calendar days.
Sky skips that comparison when it lacks a baseline or the scan limit cuts it short.
The optional hourly auditor sends a bounded sample of recent events to the owner's Reasoning model.
It receives no tools or approval authority. Findings are advisory and include references to observed events.
Activity omits message bodies, credentials and packet contents. Account labels, recipients, site names and process
names can still be sensitive.

## Software in an agent VM

**Agents → Profile → Software** controls package installation and scheduled Ubuntu maintenance independently.
Both default to automatic for new and existing Ubuntu 24.04 guests.
The owner’s Mac attaches to a running VM through SmolVM and never needs to rebuild its disk or reset a browser profile.
Update Sky inside older guests to get the `install_packages` tool and `sky software:install ffmpeg jq`.
Keep the owner’s Sky running for both operations.
The guest’s Sky application updater and its notebook migration permissions remain separate.

The guest runs as `sky`. Its private `~/.sky/software.sock` accepts only a list of exact package names.
The Mac chooses the registration, checks the VM’s two mounts and forwarded port, and starts a Bun broker for that VM.
The broker reads guest requests and reports connection and activity signals to the main service.
A separate, detached worker runs the privileged package operation through SmolVM using a fixed program from the Mac.
Both processes receive a limited environment. They still run under the owner’s macOS account.
Keep the privileged path independent of the guest’s writable checkout, shell startup files and home directory.

APT resolves dependencies against signed Ubuntu repositories including Universe.
The Mac checks the complete plan. **Ask before installing** and protected system changes require a one-time review.
An APT hook checks the actual transaction under lock before dpkg runs. Changed versions need a fresh decision.
The broker refuses removals, downgrades, custom repositories, local packages and arbitrary commands.
Ubuntu package scripts run as root in the guest. Archive signatures establish provenance and cannot guarantee safe behavior.
The policy covers system packages, leaving user-space software and other activity outside this history.

Scheduled maintenance catches up when the agent is running and idle.
Daily checks cover free space, package consistency and security updates.
Weekly checks include ordinary upgrades, APT cache cleanup and available SmolVM and bundled kernel versions.
The owner updates SmolVM on the Mac. Changing an Ubuntu kernel package cannot update the kernel SmolVM boots.
Guest assignment attempts hold a shared lock across processes. Maintenance needs the exclusive lock.
On-demand installs can run during an assignment. A disconnected client leaves the package job running.

The Mac keeps policy, recent inventory, pending reviews and job history under the agent’s local `software/` directory,
outside both mounts. The profile shows the latest 50 events and all pending reviews.
After an interruption, **Check for updates now** can finish configuring versions from the last verified transaction.
Unrelated package damage requires inspection before further changes.

## Terminal delegation

Ask an agent in **Agents → Chat** to investigate a system issue, analyze data or check a proposed change.
For example, “Check which notebook migrations the next Sky update would require.
Compare the old and new readers, cite the commits and report your findings without changing the notebook.”
The assignment and its report appear in **Work**.
The agent's own web chat and `sky ai:chat` can also delegate directly and show tool progress.

Sky owns the brief and evaluates the result.
`delegate_to_terminal_agent` gives the selected harness the objective, context, constraints and expected outcome.
Each harness runs its own model and tool loop from the guest home.
Only a managed guest exposes this tool.
Both harnesses have the guest user's shell access, including the guest’s own persistent notebook and data.
The VM mounts and network configuration enforce the host boundary.
Scope and read-only instructions guide the model inside the guest. Shell actions can change files immediately.
Reviewing a report does not roll back changes. Migration investigations leave approval and installation to the updater.

### Pi in the VM

Pi is the default for new and existing agents.
**AI → Models → By Task → Agent coding** in the guest follows **Reasoning** by default.
Pick an Anthropic, OpenAI, Gemini or OpenRouter preset Pi recognizes.
Setup can seed this task and optionally the guest’s Reasoning role once.
Later guest changes and resets survive restarts.
Pi uses the same provider transport as Sky, including the shared connection and its limits when enabled.
The adapter sends the full conversation inline on each Anthropic request.
This keeps the relay independent of provider-stored message threads in the owner's account.
The package is pinned in the app install and loads on first delegation.

### Codex in the VM

In the owner’s Sky, open the agent’s **Settings → AI & Shared Models → Coding Harness**.
Choose **Codex** and click **Connect Codex**.
For a new agent, select **Codex** in **Settings & Access**. Creating the agent starts the same flow.
Sky reuses the Mac’s existing Codex ChatGPT session or opens ChatGPT in the Mac’s browser.
Sign in there if prompted. Canceling the connection leaves the draft or existing harness in place.
**Settings → AI → Coding Harness** also lets the owner connect the Mac without authorizing a VM.

The Mac and each VM have separate installations.
If the Mac lacks a compatible CLI, Sky installs a private copy in `~/.sky/tools` without modifying the system CLI.
Both platforms verify pinned Codex CLI 0.180.0 archives from the npm registry before extracting them.
The Mac CLI owns the browser callback. Sky checks that a fresh process can see the selected ChatGPT workspace.
The owner grants each VM access separately after this check. A stopped VM connects on its next start.

When the channel opens, an unprivileged process in the VM prepares its Linux CLI and checks the guest’s preset.
It runs the CLI and sends an empty request through the registered channel to the Mac.
This verifies the connection without a billed model call. It cannot establish model availability on the plan.
Keep both Sky installations updated. Reconnect after a failed setup or a revoked login.

**AI → Models → By Task → Agent coding with Codex** in the guest defaults to GPT-6.3 Astra at High effort.
Choose a standard OpenAI preset available on the signed-in plan.
Each mission reads its model and effort again, including when it resumes an interrupted thread.
Pi retains its own preset. Chat, Heartbeat and supervision keep their own connections and can continue using Neon.

The Mac opens a separate SmolVM channel to `~/.sky/codex.sock` only for an explicitly enabled agent.
The native guest app server streams Responses requests to a temporary loopback listener inside Linux.
The host checks the registration, grant, local tool definitions, inline references and daily request budget.
The Mac’s Codex app server supplies the active ChatGPT login over private pipes and handles token refresh.
Only the guest app server starts threads or executes tools.
Sky signs requests for the fixed Codex Responses endpoint on the Mac.
The guest receives the response stream. It never receives the login, account headers or a reusable API key.

The grant covers the VM. Any process running as the guest user can consume its quota with valid requests.
The model API sharing switch is independent. The daily request limit covers both channels, including retries.
Switch back to Pi to revoke the subscription channel immediately.
Keep the Mac’s Sky service running so the VM can reach shared models and report activity.

If the Codex CLI, sign-in or service becomes unavailable or the subscription hits its limit, the guest continues
the same mission with Pi using **Agent coding** and its existing connection. Provider charges may apply.
Pi checks the workspace for partial effects before continuing. An interrupted handoff resumes with Pi for that job.
New jobs still use the preferred harness. Owner pauses, policy denials and shared daily limits never trigger a switch.
The guest reports the cause and outcome to the Mac over the broker, without forwarding prompts or error text.
Work shows the latest report for 24 hours. Activity keeps the history. Neither report requires an owner response.

### Local Sky fixes

Inside a managed guest, `sky agent:maintenance --sky prepare` opens a detached worktree for the installed revision.
Use the printed path for edits, install frozen dependencies in `src` and the worktree root, then test the change.
The main checkout must stay clean so the regular updater can check, switch and recover it.

`sky agent:maintenance --sky activate` selects the tested copy for the service and its workers at the next idle reload.
Use `--sky status` to see whether the copy has started or is awaiting reload.
Use `--sky deactivate` to return to the official service.
Verify the affected operation after reload. The command-line launcher and updater continue to use the official checkout.
The service marks a local boot in progress before loading its code.
If startup fails before confirmation, the next launch uses the official service.
Upgrade checks always boot the official code. A different revision leaves the old worktree intact for inspection
and requires a new test and activation before using a local fix again.

### Requesting an owner review

A repair and a contribution have separate outcomes. A decision about the contribution leaves the running fix alone.
After testing a reusable change, the guest’s terminal agent can call `propose_sky_improvement`.
The CLI equivalent is `sky agent:maintenance --sky propose --proposal '<json>'`.
Supply `title`, `problem`, `change`, `checks`, `risks` and `files`, an array of individual paths relative to the
prepared Sky worktree. Leave out notebook details, credentials and raw logs.
Use `sky agent:maintenance --sky proposals` to see earlier submissions and replies.

The [request](../../involvement/protocol.ts) identifies a project and the evidence for one decision.
Only the owner’s Sky resolves a project to a checkout. Sky itself is the first registered project.
The owner polls after verifying the VM mapping, separately from the maintenance report.
The guest and owner keep private snapshots keyed by the content digest. The owner also scopes them to the registration.
Repeated polling cannot reopen a settled request or move a decision to a new agent with the same name.
The owner sends decisions back on the next successful exchange.
After **Ask for changes** closes a request, a later submission gets a fresh review.

Global **Needs You** and the agent’s **Needs You → Improvements** open the same request even while the agent is offline.
Opening it reconstructs the text diff in a temporary bare repository and checks the current commit.
The agent reports its own tests. Sky never runs the submitted code during this check.
**Keep local** and **Mark incorporated** record the owner’s decision. Neither applies a patch or publishes anything.

On the owner’s Mac, **Settings → AI → Coding Harness** sets the harness, local Herdr Desktop Space and
background preference for new reviews. **Ask each time** leaves the Space open for each review.
Sky keeps these defaults in `~/.sky/coding/review-defaults.json` so a one-off choice in Needs You leaves them intact.
Before setup or after **Reset defaults**, Sky uses the last successful harness and Space from
`~/.sky/coding/destination.json` and opens reviews in the foreground.
Each agent’s [VM harness](#terminal-delegation) is configured independently.
The [launcher](../../coding/herdr.ts) names the proposing agent and identifies the person in the tab as the owner.
The coding harness uses its own desktop sign-in and may send that evidence to its model provider.
**Continue in Herdr** selects the recorded terminal.
Opening a replacement requires another click and revokes the previous terminal’s access to the discussion.

**Review in Codex** connects that interactive tab to the proposing agent.
Reviews opened before in-chat approval can resume in a new tab with the same evidence and discussion.
Claude Code and Pi continue to review the saved evidence independently.
Only the owner’s launch supplies the [stdio MCP server](../../coding/reviewMcp.ts) for that registration and proposal.
No global Codex settings change.
The [reviewer](../../involvement/reviewer.ts) can read the diff, ask a question or request a revision,
wait for a reply, deliver a recommendation and ask for approval in the same terminal.

The HTTP request to the guest carries only a proposal digest and a delivery ID.
The agent collects the outstanding question from its private broker.
Repeated polls reuse the same receipt. Never hold the host registration lock while waiting for the agent.
The agent uses **Agent review replies** in **Settings → AI → Models** and a disposable checkout in its VM.
Questions get read tools. A revision request also gives Pi editing and test tools.
The running repair and the owner’s checkout stay separate from the proposed changes.

A revision during discussion is a new evidence snapshot on the same request.
Codex must read the new diff before recommending it.
The recommendation and local check results return to both **Needs You** views, even if the request was set aside.
An owner decision identifies the conversation and diff the person saw, so newer evidence requires another look.

The Codex session stays read-only. Calling `request_approval` only opens a native confirmation.
Only **Allow** on that question authorizes Sky to apply the exact reviewed revision and run the project checks.
Neither model can pass an approval argument. Closing the tab or declining leaves the checkout untouched.
Sky rechecks the registration, launch, open request, evidence, commit and affected paths after the owner answers.
It uses a disposable Git index to preserve staged work, moves removals to Trash and leaves the change uncommitted.
The checks run under `codex sandbox` with read-only access because a proposal can change the check scripts themselves.
Sky records the write before checking, so a failed check cannot cause the patch to be applied twice.
**Mark incorporated** still records the owner's separate decision about the contribution.

### Repository access

**Settings → Resources → Repositories** copies the default branch of a GitHub repository with the host's GitHub CLI login.
Only the shallow Git objects and refs travel to a new checkout under `~/code`.
There is no host checkout mount or GitHub credential in the copy.
Disconnecting removes review and publication access. The guest retains the files.
Code in the VM can reach the agent’s model providers.

**Review diff** in Resources or Work compares the working tree, including new files, with the shared revision.
The host rebuilds the tree in a private bare repository and displays its own text diff.
A separate approval binds the registration, checkout, base, tree and diff.
A changed tree needs fresh approval. The host only pushes a new branch and requests a draft pull request.
It records the attempt before sending. Check GitHub after an uncertain response to avoid duplicate publication.

### Supervising an assignment

For ordinary assignments the guest runs one bounded `ChatEngine` turn per attempt with its **Reasoning** model.
[Operational repairs](#operational-health) use a fixed sequence so report generation cannot repeat a repair.
The assignment holds the brief, grant, feedback and artifacts across runs.
During the turn Sky can search shared documents and linked project references, inspect prior artifacts,
commission terminal work, check a draft, ask the owner a question or submit the result for review.
For long assignments, show a representative result early with `share_progress`.
Each sample can include a question for the owner while independent work continues.
The sample lives on the run so showing it never changes the assignment revision or makes a draft eligible for approval.
Work retains samples across turns. Only unanswered questions and decisions appear in **Needs You**.
An older steering note with no recorded answer remains guidance, including during automatic question cleanup.
Answering a question attached to a report leaves its individual choices open until decided or dismissed.
An `ask_owner` question must identify its scope.
For an item, the agent supplies the next independent step. The agent saves it as progress and shows the question
and any partial report as a sample. Only a question that blocks the whole assignment puts it on hold.
A structured response with both progress and a question follows the same rule.
For other continuing work, `save_progress` records a summary for Work, notes for the next turn and an optional delay.
An assignment with a new checkpoint can continue in the same scan, after other ready assignments.
An unchanged checkpoint waits until the next scan. A delay defers the attempt until the first eligible scan.
Attach dependencies to individual to-dos. Ready items prevent a question or broker wait from pausing the batch.
If only broker decisions remain, save a pending reference in `waitForAction`. The agent checks pending references
on the existing schedule and resumes when any of them changes, without model calls while they are unchanged.
New owner input supersedes the wait.
Neither kind of progress grants approval for a pending action.
The agent can update its own supporting to-dos in the same write. Only the assigned outcome goes through verification.

The supervisor can work directly in a private assignment directory under `~/.sky/workspaces/` on the VM.
It uses the same assignment and original request identity as the terminal journal, across attempts and feedback.
Only assignments eligible for terminal work get these tools. Health investigations never get them.
`workspace` reads and organizes regular text files there. The terminal can use the same directory for local programs.
`save_note` appends to `notes.md` without ending the turn. The next attempt receives a short directory listing
and the last 4,000 characters of notes, even if the previous attempt stopped before `save_progress`.
Older notes remain readable with `workspace`.
Private files stay out of Work, approval records and the evidence used for independent verification.
The agent must still check the original source or receipt.

Research outside the private directory is scoped to this assignment.
Reference search covers project sources and shared documents.
For assigned public research the supervisor can delegate several related lookups in a single terminal mission.
The guest’s `read_public_page` tool opens Chromium on the VM's virtual display and returns rendered text, links and the final URL.
Follow a retailer link to its listing in the same mission and cite the evidence in the report.
The guest keeps a separate, persistent public research profile.
Reads use public HTTPS within the VM's network policy, without the owner's browser, credentials or checkout session.
Private files and context stay out of public queries.
A denial applies to the affected objective. The supervisor can continue independent missions and
folder operations within their grants. It must never use a different tool to work around the denial.
The terminal is available for owner assignments and verified duties from **About Me** or **Heartbeat**.
Shared excerpts and notebook items alone cannot launch a terminal job.
A human revision can authorize further work on an assignment that began as a suggestion.
Within the VM the agent can build tools and improve its own Sky installation.
It must preserve existing permissions, test changes and verify the result after activation.

A terminal mission includes its objective, relevant context, limits and expected evidence.
Pi calls `finish_mission` with findings, changes, checks and outstanding issues.
Codex returns the same fields in its structured final message.
Only a completed result backed by tool activity, evidence and checks qualifies as a successful tool result.
Plain prose is partial. A restriction stops the affected action.
Each additional mission should settle a specific gap that could change the answer.
The agent saves a pending mission before starting its harness and the result before asking Sky to continue.
Restarts recover that evidence and rejected draft feedback. A repeated objective reuses the earlier result.
A crash, restart, time limit or unavailable model can cut an attempt short.
Heartbeat can requeue a supervisor that failed on a conflicting objective with an unfinished terminal job.
The supervisor checks current instructions and partial effects before resuming the exact saved mission in its original job.
A conflicting objective returns the pending mission for inspection. It cannot replace that job.
Operational repairs stop after four consecutive interruptions. A tested repair can release one verification attempt.
After a model went away, Sky asks it for one word and starts an attempt only once it answers.
It asks after 5, 10, 20 and 40 minutes and then every hour, because each question counts toward the shared request limit.
After an hour the owner gets a notice, since an account that has run out looks like any other outage.
Other failures stay held until a relevant resource check, a tested repair, new evidence or **Retry**.
Canceling the assignment or changing its grant interrupts an active terminal mission.

Both harnesses save assignment sessions in `~/.sky/terminal/` on the VM's own disk.
Codex uses a separate `CODEX_HOME` per job and records its thread ID before starting a turn.
Transcripts hold command output, so they stay out of the folders shared with the host.
The next attempt reopens the session with a warning that the disk may differ from the record.
A power cut can lose a file that the record shows as written, so earlier steps are never proof of completion.
Pi syncs each command to disk before it runs. Without that, a power cut loses the whole session.
A Pi session that gets no answer three times in a row is left behind and the mission starts over.
Sky deletes the session once the result is recorded, and clears any left for 30 days.
Missions started from chat are not continued, so their sessions stay in memory.

A separate call to the agent’s **Reasoning** model checks the exact draft against the brief, owner feedback
and cited evidence.
The executor checks quotes, source versions, remaining to-dos and matching receipts for required external outcomes.
The assessment sees the outcome of every mission, including older incomplete checks and authorized skips.
A temporary verification outage saves the candidate for another check with backoff.
The next attempt can verify it directly when the instructions, grant and evidence are still current.
A caller with an independent check can also test the proposed result and return that evidence to Sky.
A rejection goes back to the same turn. Sky can revise, gather missing evidence or pause for the owner.
For owner assignments and verified duties, a check can close the assignment only if both the current preferences and the
independent checker permit completion without final review. Work labels the result **Completed**.
The verified content hash is separate from an owner approval. Editing either result requires fresh review.

Standard defaults to 40 supervisor steps and four terminal missions per 20-minute attempt.
The agent reads the attempt limits from its settings before each attempt.
Daily attempts are unlimited by default. An explicit limit applies to existing work on the next attempt.
A tighter owner limit on a saved assignment still applies.
Feedback is saved immediately and takes priority on the next eligible attempt.
Shared model limits, device resources, approvals and broker policies still apply.
The journal retains evidence across attempts and restarts. The supervisor sees the latest eight terminal reports
and can read earlier reports by their stable IDs.

### Agent-hosted Apps

An agent can run an HTTP server in its own VM at the existing `/agents/<key>/apps/<slug>` page.
The app owns its files, logic and live connections.
It can respond to an interaction without scheduling an agent turn.
The server runs with the guest user's access, under the same VM and broker policies as the agent.
Apps in the same VM share that user.

`build_app` produces a live server. Keep one-time interactive views in Chat or Work.
The agent defines the outcome, agrees on files for sharing state and evaluates the evidence.
Its coding harness designs and tests the candidate.
An agent can do this directly from Chat or Heartbeat.
When work already owns the app, Chat routes a change request back to that work under its existing permissions.
The guest [index](../appRegistry.ts) reads registrations without starting a process.
It uses a stable registration revision for edits, while each process gets a fresh frame identity.

The [builder](../work/appBuilder.ts) supplies a candidate directory in the agent or assignment workspace.
Write `app.json` with a title, optional summary and a `files` list of flat UTF-8 runtime files including `server.ts`.
Use `import.meta.dir` for shipped assets and the working directory for app data that should survive a code update.
`SKY_APP_WORKSPACE` points to the workspace the app and agent share.
Use explicit data paths and serve only the intended resources.
The app handles routine interactions and updates the open page when that data changes.

When a change needs the agent's judgment, first persist the pending work.
Keep a short index at `SKY_APP_WORKSPACE/<slug>-pending.md` pointing to the current data and results.
Then signal the [guest worker](../worker.ts) from the server using a fresh UUID per change.
Save this token with the change and reuse it on retry. Keep both the token and the path private.

```ts
import { rename } from 'node:fs/promises'

async function wakeAgent(token: string) {
  const file = process.env.SKY_APP_WAKE!
  const temp = file + '.' + crypto.randomUUID() + '.tmp'
  await Bun.write(temp, token)
  await rename(temp, file)
}
```

The guest coalesces signals and passes only the app slugs in `appWakes` to the owning turn.
The app owns its queue. Reconcile every outstanding item against the latest state, including undo and retries.
The worker acknowledges the token it observed after saving the turn. Newer tokens remain pending.
The guest checks again after a busy worker exits, at startup and on scheduled Heartbeats.
Paused work retains its signal. A wake grants no authority and creates no Chat message or owner decision.
Keep ordinary clicks, reloads and updates from the agent local. Render pending state immediately and show results
from the shared files as they arrive. Preview signals stay inside the disposable preview.

Provide a sibling `test.ts` outside the runtime file list.
Its optional `seed({ workspace, directory })` prepares synthetic files before the server starts.
Its default export is an async function receiving `{ frame, page, viewport, workspace, directory }`.
Use the Playwright frame locator to exercise the main interaction and check persistence and live updates.
The [preview command](../work/previewServer.ts) runs both desktop and phone against one disposable copy through
the same sandbox and gateways used by the owner. The harness and server still run as the guest user.

The terminal journal records the tested preview version with the harness result, including on resume.
Later turns find unpublished previews in `reviewableApps` and inspect their checks with `read_app`.
A new upgrade review alone can retry blocked work but does not invalidate a successful preview.
Reuse requires the same brief, checks, owner, workspace, prior release and decisions.
Sky rechecks the files and tests against the recorded version before publishing.
After checking the results, the agent calls `save_app` to register the tested code at the original slug.
Only the manifest switches releases. Preview data stays behind.
Check `read_app` for the matching release's server status and examine the actual data before reporting success.

Agents can also manage a server directly.
Inside a managed guest, put the program in `~/.sky/app-servers/<slug>/`.
Register it by writing a sibling manifest such as `~/.sky/app-servers/counter.json` atomically.

```json
{
  "title": "Counter",
  "summary": "Track the current tally.",
  "command": ["bun", "server.ts"],
  "version": "1"
}
```

The [guest service](../appServers.ts) runs the command directly in that directory at startup and on registration.
A standalone server defaults to the agent's workspace. Use the builder for an assignment's scoped registration.
Run in the foreground, listen on the supplied `HOST` and `PORT`, and serve the entry page at `/`.
Use relative URLs for assets, HTTP requests, WebSockets and server-sent events so they stay under the frame URL.
Keep persistent data on disk. The frame has an opaque origin and no cookie or browser storage contract.
The guest writes stdout and stderr to `server.log` in the app directory and restarts failed processes with backoff.
Change the optional version to restart after a code change. Rename the manifest to `counter.json.disabled` to stop.
Only registered servers appear as agent apps. Views the owner keeps from Chat use separate `/apps/<slug>` URLs.

The [gateway](../../../service/handler/views/appGateway.ts) uses the agent's verified Sky connection.
No manifest can select a host destination. Only a live, authenticated app lookup can issue a frame URL.
Each URL is specific to the owner's origin, registration and running instance.
Sky strips credentials, cookies and redirects, and limits the sandbox to the scoped app URL.
It caches the listing for offline display. A new process gets a new frame when the page reconnects.

The visible owner page renews a [hold](../appActivity.ts) on both Sky services and their automatic upgrades.
The guest also keeps the current app process running until 60 seconds after the last visible viewer leaves
and all in-flight HTTP writes have finished.
Health probes, open sockets and background reads cannot extend that window.
The agent can keep working, update shared data and publish builds throughout.
At release, the guest reads the manifest again so the latest valid build takes effect.
Keep each build's files separate to avoid changing a running app in place.
Manual restarts, explicit removal and recovery from a crash still work.

### Reviews in Apps

An app handles interaction, persistence and live updates in the guest.
Sky supplies a frame and navigation. It never overlays a second set of controls or queues clicks as Chat messages.
The app can wake the agent for follow-through. Opening the app or choosing an item cannot approve a broker action.

For a question best answered in the app, include `app: { slug, focus? }` in `share_progress` or `ask_owner`.
The server registration must belong to the same work. Use stable, non-sensitive identifiers for focus.
For example, `/agents/atlas/apps/proofs?focus=cover` opens the app with `#focus=cover`.
The app reads `new URLSearchParams(location.hash.slice(1)).get('focus')` on load and on `hashchange`.
Treat it as an untrusted navigation hint. Show a useful fallback if the item has gone away.
Questions, app items and approvals have separate lifetimes.
After checking current state, the agent can use `withdraw_request` for an obsolete question from `openRequests`.
This records the reason at handoff and preserves the report and item feedback. It cannot release a blocked action.

Old snapshots are private migration inputs.
When converting one, the harness receives the saved content and prior decisions.
Keep its slug and item identities. Outstanding offline receipts can still reach the same work on the original
registration when the live app is listed or opened. Reconcile them against the agent's files.

Inline Work views can reference linked folders and private workspace images using separate lists of photo IDs.
The guest pins each workspace file at publication. When the owner opens a review, the guest resolves that publication,
checks the current assignment grant and file digest, and returns only raster previews. The host checks the response
and re-encodes the images before passing them to the sandbox. Replacing a file requires publishing again.

### Live App Payments

The app owns the basket, merchant checkout, order history and receipt.
Sky owns the authorization bar outside the sandbox, the funding method, the spending rules and the issuer connection.
A click inside the app expresses intent. It can never authorize a payment.
Use this path only for requested purchases where the agent is responsible for browser checkout.
Keep previous interest and feedback as feedback. Never create a second order through `buy_item` for the same intent.

1. Show the exact item, merchant, variant and delivered total in the app.
   If the final total is unknown, save the intent and wake the agent to verify it first.
   Derive the amount on the server from the verified checkout. Never accept an arbitrary amount from the frame.
2. Import `const { payments } = await import(process.env.SKY_APP_PAYMENTS)` in the live Bun server.
   Save a stable reference per attempt before calling
   `payments.requestCard({ reference, focus, amountMinor, checkoutOrigin })`.
   Use integer USD cents, the item's stable focus ID and the exact public HTTPS origin.
   Save the returned ID. Retry a lost response with the same reference and identical terms.
   Simulate the broker in disposable previews only. Never serve credentials, a generic broker proxy or the wake token.
3. While that exact order is visible, including on reload or hash change, send
   `parent.postMessage({ type: 'sky.payment.focus', id, focus }, '*')`.
   Clear both fields to null before leaving. For `sky.payment.show` from the parent, look up the saved ID and focus,
   display that item, then acknowledge with the same focus message. Sky hides the controls until the item matches.
4. Treat `sky.payment.status` as a refresh hint only. Check `payments.status(id)` on the server.
   Persist changes and recheck outstanding requests after restart and while the page is closed, with backoff.
   Signal `SKY_APP_WAKE` once for an authorized checkout. Withdraw obsolete requests with `payments.cancel(id)`.
   Stop on a decline, failure, uncertain issuance or unknown order result. Never retry a purchase to learn its status.
5. In a private guest script import `fillPayment` from `~/sky-app/src/lib/agents/payments.ts` with the home path expanded.
   Verify the saved order, recipient, merchant, total and absence of prior submission.
   `await fillPayment(page, id)` fills the existing Playwright checkout once and leaves submission to the agent.
   If needed, pass a third argument { totalSelector, fieldOrigin } to target a single visible USD total
   and the verified HTTPS origin of embedded payment fields. The default is the checkout's own origin.
   A `released` card has already been handed to the guest. It cannot be fetched twice.
   Turn off tracing, field inspection, screenshots and input logging. Verify terms again and save the attempt before
   submitting once. Store the merchant receipt or an unresolved outcome. A charge alone cannot prove fulfillment.

The host reserves the rounded whole-dollar card ceiling under the Money lock and issues only after the owner decides.
Its memo lets Sky recover an ambiguous issuer response without a second attempt.
Unused authorizations expire after ten minutes. Sky checks for charges and closes abandoned cards independently of the VM.
The guest controls its browser and can inspect a filled card. The helper reduces accidental disclosure to the model.
The single-use limit is enforced by the issuer. The funding credential stays on the host.

### Acting through the host

For owner assignments and verified standing duties the agent can request account and host browser
operations through `agent_broker` and purchases through `buy_item`. The Mac still checks each grant.
The terminal returns evidence to the supervisor for these actions.
[Live App Payments](#live-app-payments) use a separate owner decision for the agent's own browser checkout.
A send or submission can request stricter review. The agent cannot approve its own request.
Purchase proposals go to Money for review. **Allow automatic checkout within Money rules** permits checkout
when the brief and the owner's current Money rules allow it.
The host applies this limit to Chat and Work, including raw broker requests.
A proposed order is evidence of a request only. A purchase needs a confirmed order.

The agent reserves each exact effect before dispatch. Its journal keeps the request fingerprint, action,
target, reference and outcome without copying message bodies, forms or credentials.
A proven preflight failure permits a corrected request. A lost acknowledgement keeps the reservation.
The guest looks up the exact attempt in host Activity and checks the order in Money for a purchase.
Missing records cannot prove success or authorize another attempt.
Check a queued action with `review.status` or an order with `purchasing.status` using its saved reference.
An approval alone cannot prove execution.

### Evaluating delegation

From `src/`, `bun test/assignmentEval.ts` runs synthetic briefs with live Sky models and scripted terminal results.
It scores factual answers, escalation and the number of missions separately.
An extra mission can improve evidence even when it misses the target count.
Supply a case name as an argument to repeat one case.
Use `bun test/assignmentEval.ts records /path/to/clean/sky.smolmachine` for a live Pi run over synthetic records.
It checks the result independently and compares the exercise files before and after the run.

`bun test/migrationEval.ts /path/to/clean/sky.smolmachine` compares the existing migration reviewer and Sky with Pi.
Supply a clean Sky base image and, optionally, `skipped`, `compatible`, `mixed`, `collision` or `history` as the second argument.
The compatible and mixed cases save a new record on a scratch copy and test visibility alongside older records.
The history case requires the referenced public Git revision locally.
Only synthetic notebooks and test repositories go into the disposable VM.
The worker has no host mounts or network interface and uses a bounded inference relay.
The existing updater rehearses structural edits on copies. Neither path installs the result.
The comparison scores the proposed plan separately from a later rejection during rehearsal.
These opt-in runs use configured provider accounts and can incur charges.
Elapsed time covers the entire path. The comparison reports Sky and Pi token counts and estimated costs separately.

## Chat and work

Both installations need agent chat support.
Chat uses the agent’s **Reasoning** model. If you opted out of sharing, connect its provider in the agent’s notebook.
Open the agent on the owner’s **Agents** page.
**Chat** opens a direct conversation with that agent.
Messages start in general Chat.
Use **Reply about this** or **Give feedback** to target the displayed version of an assignment.
A past handoff remains a link in the transcript without binding future questions to that assignment.
Independent requests go to the agent’s [Needs You](../../../service/handler/needsYou/docs/README.md) tab.
Ask for advice, a private draft or an investigation in the agent’s VM.
Include the relevant facts, sources and any deadline in the message.
**Work** lists the assignments and their status. Open one to inspect its brief, answer a question or review a draft.

The owner initiates each exchange between installations.
The host checks the saved VM mappings and the recipient's identity before forwarding a message on its loopback port.
The shared chat editor sends the message, an optional document, and the version of any work under discussion.
The guest runs its own ChatSession with Sky's chat engine and its own notebook and tools.
Both hops check the agent and request ID before showing streamed text, retry resets or activity.
Only the final saved turn confirms the message. A retry has the same request ID, including after a disconnect.
The paperclip previews a single PDF, DOCX, Markdown or text file in the owner's Sky.
Only Send shares the display name and extracted text, after checking that this guest supports attachments.
The original stays untouched. Inspect the preview for missing formatting or scanned text.
The guest saves that snapshot with the turn and can use the most recent attachment from the last eight turns.
A private assignment keeps the source separate from the owner's instructions so drafting and verification
can use the same text. A new attachment on a revision replaces the working copy for that assignment.
Approval applies to the displayed draft, including any proposed redlines.

Use [Collections](../../../service/handler/collections/docs/README.md) to share selected documents with an agent.
Chat and private drafts can use excerpts of those documents and their attached transcripts once they sync.
Chat and Work render guest Markdown with raw HTML, links and image references kept inert.
Only the checked image endpoints can supply pictures.

For photo-based product reports, Work shows one row at a time and keeps the full report available.
The owner requests a photo by assignment, revision and row. The host resolves the current sample or draft
and checks the linked folder grant under the registration lock before returning a JPEG.
Work saves the photo rows with each update and binds feedback to that exact version.
Each choice on an update is saved immediately. The tab remembers its position.
Earlier questions remain available across checkpoints and verified completion until answered or dismissed.
A late decision can reopen the same assignment. It grants no purchase approval.
Older guests and full drafts use a single answer after the last choice or **Finish early**.

Ask the agent for a private illustration in Chat, then request edits to its last finished image.
Each new render starts one [detached job](../../jobs/docs/README.md) in the guest.
The guest reserves a readable name in `content/agent-images/` under its workstream state and keeps each PNG.
The conversation records the prompt and reference privately, before starting the worker.
A repeated message identifier reads the existing result without paying for another render.
The owner gets a title and status. The host fetches the bounded PNG separately by message identifier from that
agent’s registered port, so the guest cannot supply a URL or a path on the owner’s computer.

The guest keeps one conversation in `agent-chat.json` beside its project state.
Each turn reads current assignments across Chat and Heartbeat, keeping checkpoints separate from execution limits.
The agent can inspect earlier messages, project evidence, notebook plans, workspace files and linked folder counts.
On a dispute or uncertainty it can ask Pi for an independent check under **Agent chat verification**.
Pi receives the same bounded reads and must cite a real observation. This check has no shell or action tools.
Current locations alone cannot establish who moved a file or whether the work on it was verified.

Ordinary replies stay in the conversation.
For an active assignment, **Give feedback** in Chat or Work passes the exact text directly to the next step.
The agent records this as feedback, preserving its checkpoint, terminal history and permissions.
An intervening checkpoint can advance the same work while the owner types.
The Agent feedback task separates the scope of a correction from whether it answers a sample’s question.
The original wording stays with the sample. Broader corrections can change the plan and earlier results.
An optional question needs an answer grounded in the owner’s words or an explicit selection to close through feedback.
A generated view’s selections cannot teach a lasting preference. Neither the interpretation nor a reply grants approval.
A pause or cancellation prevents further feedback.
If a turn is already running, the next tool or commit check rejects the superseded result.
The existing scheduler picks up the new instructions. The same worker continues the assignment.
For a new draft, the guest copies the relevant owner messages verbatim into the brief.
For a revision it applies the owner's exact feedback to the referenced assignment and checks the version again.
The guest records the command before applying it so a retry can reuse the same request ID and decision.
Chat can initiate assignments, supply feedback and create private images.
Only explicit controls can approve, cancel or retry work.

For a tracked commitment the guest snapshots its current `me/about.md` and creates an assignment linked to Today.
Work keeps the grant, progress, draft versions and decisions.
Projects and assignments share the Markdown store, revision checks, writer lock and Today links.
The Projects service has no execution hooks.
The [assignment store](../work/store.ts) handles grants, journals and verified results for tracked work.
[Heartbeat](../autonomy.ts) coordinates discovery and recovery.
Both Heartbeat and immediate handoffs wake the [agent worker](../worker.ts).
They share a queue and lock so a second wake cannot run the same assignment twice.
Linked projects can provide evidence and prerequisites without becoming jobs.
Closing the chat leaves accepted work running.

An independent check can return a draft for revision.
Review questions and drafts in **Needs You** or **Work**. An answer can resume the assignment unless approach approval is pending.
Approval records the exact draft content hash and closes the assignment. A later edit needs fresh review.
Approving a result never authorizes sending or publication. Each external action requires its own grant.

## Ownership and recovery

The host keeps a reusable SmolVM pack and a separate Chromium archive under `~/.sky/agent-images/`.
Each artifact has one detached builder, shared across concurrent requests and published only on success.
Only a clean VM with no mounts or forwarded ports can build either artifact.
Never use an existing agent as the template.
Its disk can contain accounts, sign-ins, private settings and work, even with the notebook unmounted.
The browser builder starts from the same pack and collects the matching Ubuntu packages and Playwright binaries.
Each guest installs them offline and keeps its own browser profile.
Restart an agent to retry incomplete browser setup without repeating a paid portrait request.

The normalized name reserves [three directories](../../../../docs/public/nbfs.md#agent-directories) under a creation lock.
Only the agent's notebook and data directories are mounted read/write at `/home/sky/Sky` and `/home/sky/Sky-Data`.
The guest starts with [mediated networking](#network-browser-and-independent-review) and no mounted host SSH agent,
browser profile or home directory.
Its service uses loopback inside the VM. A supervised relay forwards the web app to one loopback port on the host.
Opening the notebook requires a browser on that host.

The machine-local directory holds the registration, [background job](../../jobs/docs/README.md), installation progress
and SmolVM state. The VM disk holds the guest's settings and browser sessions.
Every machine is named `sky-agent` within its own state directory.
To inspect an agent named Atlas, run the following on the host.

```sh
smolvm --state-dir "$HOME/.sky/agents/atlas/vm" machine ls
```

Retries skip completed installation steps.
Starting the VM again launches its installed supervisor.
Sky checks the saved port and both folder mappings before restarting a machine.
Saving a machine size leaves current work running.
**Restart agent** in **Machine & Work Limits** confirms the registration and saved revision.
One host job verifies shutdown, applies the saved size and starts the same disk even if the owner closes the tab.
The host checks the guest's `/health` endpoint before offering **Open notebook**.
Stopping an agent preserves its files and disk. Keep all three roots when moving an installation.

The owner's Sky starts a VM again when it went down by itself, in a crash or because the Mac restarted.
It never starts one that somebody stopped, in Sky or in a terminal.
SmolVM tells the two apart: it clears the process number of a machine that was stopped and keeps it after a crash.
Sky waits five minutes between restarts. After two within an hour it leaves the VM stopped until the owner starts it.
A VM with a direct SmolVM credential stays down until the credential is removed, like after any other stop.
After a restart of the Mac, the VM's old process number can belong to another program.
SmolVM (up to 1.45) reports the VM as stopped, yet refuses to start it, and none of its commands clears the number.
`releaseNumber` in [`restarts.ts`](../restarts.ts) handles that before each start, for the owner's Start button too.
A missing HTTP response alone never justifies stopping a running VM.
Only a [guest watchdog request](#service-recovery) can initiate an automatic restart of a running VM.
It uses the same host restart limits, verified mounts, port and mediated network as a crash recovery.

**Profile → Delete agent → Move to Trash** stops the verified VM and ends sharing.
The host groups the three original folders under **Sky agent - atlas** in Trash, inside **Notebook**, **Data**
and **Runtime** respectively. The owner's originals and shared software cache stay in place.
To recover an agent, return all three folders to their original locations before reusing its name.
Review collection access and share again if needed.

The host serializes registration, removal and grants by folder key outside the agent's own directories.
An old confirmation cannot remove a replacement, and the old collection grants must be retired before reusing a key.
Wait for private workers to finish their writes before moving the runtime.
The shared image builders can continue independently.
