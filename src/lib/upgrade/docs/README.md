---
created: 2026-12-13
updated: 2026-12-29
---

# Git updates and notebook verification

Sky treats the machine's Git checkout and the notebook as separate pieces of state.
The [upgrade guide](../../../../docs/public/upgrade.md) covers permissions, commands, adoption and recovery.
A headless Linux installation and a personal Mac use the same engine.
There is no dependency on the VM manager.

## Seven parts of an update

| Stage | Responsibility |
| --- | --- |
| Firmware bootstrapper | `bootstrap.ts` (bundled to `bootstrap.mjs` outside the checkout) delivers CI-green code first with zero AI or migration dependencies. |
| Discovery | `git.ts` and `discovery.ts` resolve the installed and target commits and load the notebook checkpoint. |
| Migration review | `review.ts` delegates post-boot notebook migration end-to-end to the coding harness on the newly installed build. |
| Rehearsal | `plan.ts`, `build.ts` and `probe.ts` replay staged edits on a private copy and verify the candidate build. |
| Recovery | `snapshot.ts`, `switch.ts` and `transaction.ts` preserve the prior state and reconcile interrupted operations. |
| Client compatibility | `clientProbe.ts` builds the web client and checks [offline compatibility](../../../web/docs/README.md#opening-without-the-mac). |
| Execution | `engine.ts` coordinates authorization, CI, rehearsal, draining, publication and verification. |
| Scheduling | `launch.ts` and `schedule.ts` run Stage 1 code delivery first and hand off Stage 2 migration to the new build. |

## The two starting points

`buildHead` is the actual Git HEAD.
`lastMigratedHead` is the last commit whose readers were verified against this notebook.
With automatic migrations off the scheduler passes only a pinned Git range to the installer.
The CLI and offline client checks still run, but the updater skips the model, notebook copy, scans and transformations.
The recovery snapshot records a null notebook fingerprint and neither installation nor rollback writes a checkpoint.
A reviewed plan with zero edits still has a fingerprint and advances the checkpoint.
Pending work is scoped to the selected mode so a cached review cannot block an app-only upgrade.

When code reached B but the last notebook verification was A, enabling migrations reviews A through the latest target,
even if the app is already at that target.
The live switch and any rollback still start from B.
A manually supplied first-install `--from` can add older source evidence without pretending that it passed verification.

About Sky and the updater share the Git comparison.
Only a successful fetch and complete ancestry can pin a plan.
GitHub Actions must have a latest main push run of `tests.yml` for that exact SHA where the selected gate job completed
with `success`.
Automatic updates on headless installations in autonomous mode select `autonomous-ready`; personal installations,
non-headless hosts, and all manual upgrades (including applying a cached plan) require `personal-ready`.
Cancelled runs never authorize installation, pending or not-yet-materialized gate jobs defer quietly, and failed,
missing, or ambiguous gates or API errors leave Sky in place with the gate name, commit, and run link.
Conditional `ETag` responses cached under `ci-cache/` and optional `GITHUB_TOKEN`/`GH_TOKEN` keep polling within GitHub
API limits.
A push during a review is work for a later check.
A changed checkout, notebook checkpoint, policy or file fingerprint invalidates the applicable authorization.

## The list of what each update brought

`updateLog.ts` follows `history.json` from the service, so describing an update can never fail, delay or undo one.
An agent's service has `whatsNew.ts` read the difference between the two builds once per update, never the commits:
each installation skips a different set of them.
The updater restarts the service before it records `updated`, so the service looks every minute, not only at startup.

## Two-stage firmware updates

Automatic updates always run in two decoupled stages so a migration bug or missing model key can never block code
delivery:

1. **Stage 1 — Code update (`bootstrap.ts`):** Checks CI, rehearses the target build in an isolated worktree (frozen
   install, Bun runtime pin, CLI and web smoke checks), snapshots the checkout and dependencies, switches `HEAD` to
   `target`, and confirms the new service boots. No AI, coding harness or notebook migration runs in Stage 1.
   A standalone zero-AI bundle (`~/.sky/upgrades/<checkout-hash>/bootstrap.mjs`) also runs from `bin/sky-service`
   before startup in autonomous mode (rate-limited to once per minute via `poll.json`), so even a crash-looping build
   can download and boot the next CI-green fix.
2. **Stage 2 — Post-boot notebook migration (`tick.ts --migrate`):** Once the new build is installed (`HEAD === target`),
   Stage 1 hands off to a fresh process in the newly switched checkout. If **Allow notebook changes** is on and
   `lastMigratedHead !== HEAD`, the new build runs the coding harness to migrate `lastMigratedHead..HEAD`, verifies
   records, and swaps affected notebook files atomically. Rolling back a completed two-stage update reverts both the
   notebook snapshot and its paired code snapshot together.

## What the coding harness does

Managed guests use the agent's selected harness. Other installations use Pi.
Codex uses **Agent coding with Codex** over the guest's subscription channel.
Pi uses **Settings → AI → Models → By Task → Migration review** (defaulting to **Reasoning**).
Only the harness making a request needs a working connection.
If Codex becomes unavailable, `plan.ts` discards the entire attempt before Pi starts.
Reusing the staging directory could mix an interrupted edit or an old report into Pi's plan.
The [terminal fallback rules](../../agents/docs/README.md#codex-in-the-vm) also apply to migrations.
The plan records the harness that produced the verified report.

Sky creates a disposable scratch workspace containing a detached Git worktree of the target commit (`candidate/`) and a
staging copy of the notebook (`book/`), then gives the harness one open-ended session with its full native tools.
The harness inspects `base..target`, checks `book/`, migrates files directly in `book/` if needed, and writes a JSON
report to `result.json` (`complete`, `summary`, `changes`, `decisions`).
Incomplete reports and unresolved `decisions` stop the plan without touching the live notebook or checkpoint.

In a managed guest, the same review also considers how the agent could use installed capabilities.
The [guest context](../../agents/upgradeContext.ts) adds selected recent Chat exchanges, active work, workspace
notes and an app inventory to scratch, including source files from registered builder releases.
These inputs sit outside `book/`. They can explain a missed commitment even when the upgrade needs zero file edits.
The harness returns optional findings in `improvements`. Sky binds each app finding to its observed registration
and includes it in the plan digest. A finding carries no permission and cannot select a work ID.

After verification, [Heartbeat](../../agents/upgradeWakes.ts) reads the installed plan and checks its target,
the notebook checkpoint and current app ownership. Only the agent or the eligible work that owns that app receives
the finding. Its ordinary coding harness builds and tests any worthwhile changes through the existing publication path.
The acknowledgement records delivery with a saved turn. Completion still requires checking the running result.
An upgrade cannot simulate app input, approve a purchase or resume paused work.

Sky diffs `book/` before and after the run to compute exact file edits (moves, in-place edits, creates and deletes) and
stages the migrated file copies beside the plan (`plans/<id>/`).
The reviewed plan hashes the input and output inventories, each edit, the Git range and the assessment.
Changing the **Migration review** model assignment or harness invalidates cached automatic plans and review holds.
The approval ID is a digest of the whole plan.
CLI approval applies only to that ID, and an automatic retry must recheck the policy before publishing.

The isolated rehearsal worktree installs both frozen lockfiles with a separate home and data directory.
The notebook inventory excludes the top-level [agent directories](../../../../docs/public/nbfs.md#agent-directories).
Each agent has its own build and checkpoint, so a parent migration cannot target an agent path.
The verification processes get the notebook layout, time zone and headless setting in a minimal configuration.
Sky omits the owner's credentials, dotenv files and custom command directories from that environment.
These processes run trusted CI-approved code as the local user.
Filesystem staging protects against accidental changes and does not sandbox arbitrary malicious programs.
The original and candidate readers compare record counts, indexing, parser problems and resolved relationships.
Each build checks its registered collections because the generic Markdown viewer can still open a misplaced file.
The web check verifies a complete bundle and support for the previous API and saved operation versions.
It submits synthetic offline writes to a separate test day and retries them against a fresh handler to verify receipts.
Unchanged files must keep their hashes.

## Coordination and recovery

State resides in `~/.sky/upgrades/<checkout-hash>/`.
A per-checkout lock coordinates switches and recovery.
The notebook path selects a subdirectory for the policy, plans, checkpoint, results and snapshots.
These machine-local files contain sensitive paths and recovery data.
They must stay outside the notebook and replaceable checkout.

`gate.ts` serializes admission with the creation of `maintenance.json`.
CLI commands and detached workers register before running.
[Agent apps](../../agents/docs/README.md#agent-hosted-apps) register before the frame opens so an automatic
switch cannot race the first request or interrupt an active viewer.
The service refuses new requests during a switch and waits for [active work](../../../service/docs/README.md#restarts-wait-for-idle).
A supervised service exits with code 3 so its launcher can start a fresh process when permitted.
A previously stopped service stays stopped.

### Bun in managed agents

Only a managed Linux guest using its provisioned Bun can change the runtime during an upgrade.
After CI approval, a changed `.bun-version` selects an official Linux release for the guest architecture.
Sky verifies the archive against the release checksums and checks the binary's version before rehearsing.
The candidate uses that binary for both frozen installs and its probes, while the original reader uses the active Bun.

The snapshot saves the old executable and the hashes of both binaries.
With work paused, Sky renames the rehearsed binary over the guest's normal Bun path on the same filesystem.
The updater and recovery watcher keep their original executable open.
The supervisor starts the service through the normal path, and Sky checks the running executable against it.
Rollback restores the matching Bun before restarting the old build.

### Reversible changes

The recovery snapshot contains verified before and after copies, prior revisions and dependency directory identities.
A write-ahead journal names the operation being attempted.
A notebook file moves intact into the recovery directory before its replacement is published exclusively.
An absent destination is only an interrupted operation if the held original proves ownership.
On a headless guest with a separate notebook mount, the original and the staged replacement need to share the
notebook's filesystem for rename and hard link operations.
Only an approved migration with edits creates a private `.sky-upgrade-<id>` folder on that mount.
Sky checks hard link support before moving files and records the folder's inode in the machine-local snapshot.
Recovery checks the folder again and refuses a substituted directory or symlink.
The journal, verified copies, credentials and checkout stay off the notebook mount.
Local edits, a mismatched Git tree or replaced dependencies require manual resolution.
The Git tree and branch ref can switch separately, so recovery compares each against both authorized states.

An image can carry Git's cached file metadata from its builder.
Refresh the index before checking unstaged changes with `diff-files`, including during recovery.
The checkout and snapshot can also share a device while OverlayFS refuses to rename an image directory with `EXDEV`.
For that case the snapshot records both the live dependency directory and a reserved backup directory before publishing.
Move entries between them and remove each source directory only when empty.
After an interruption, recovery can move the saved entries back into the original tree and refuse conflicting paths.

Before publishing, Sky bundles a recovery program outside the checkout and starts a separate watcher.
After a reboot the launcher can run the same program before importing application dependencies.
Recovery must be able to take its locks even when `config.jsonc` is invalid.
Resolve machine-local paths from the OS home and defer loading notebook settings and CI credentials until needed.
A service under test binds with requests still paused and reports its actual SHA.
Sky rechecks the checkout, branch and prior checkpoint after startup before advancing the checkpoint.
Recovery rolls back an incomplete transaction or reopens the gate for an already committed one.
Records of a running process also name the boot it runs in.
A VM counts processes from 1 on every boot, so after a crash a leftover number is usually in use again.
An explicit rollback protects unrelated edits and suppresses automatic reinstallation of the same target.

## Scheduling

The service and standalone watcher claim a shared minute or eligible night before contacting Git.
The personal clock requires a reliable system idle reading, a prior started notebook day and no recent reported input.
Phone activity comes from trusted input events.
Polling, tab focus and background sync do not count.
The scheduler monitors eligibility throughout preparation and checks it again inside the write pause.

Autonomous discovery uses `ls-remote` once a minute.
A lookup that requires a fetch counts as successful only after the fetch succeeds.
The updater writes the last successful instant and sanitized failure details to `connectivity.json`.
Both supervisors use the persisted retry deadline as a shared poll slot so retries can run within the same minute
without keeping the upgrade lock or a child process alive between attempts.
This uses millisecond instants because the notebook clock has minute precision.
Overdue timers give the network time to return after wake, and long gaps do not count toward the warning threshold.
A successful check can clear a connection warning while a build is still waiting for CI.
Only a verified current build may report `current`.
A cached target can wait for CI or a safe point between assignments.
Temporary failures back off from the end of the attempt without delaying discovery of a different SHA.
An incomplete autonomous review waits for new source. A missing provider key triggers local presence checks.
After boot the agent can start before the Mac reconnects. While model access is unavailable the scheduler defers
migration, keeps checking for new code and warns only after 15 unsuccessful polls.
It clears that connection warning when review resumes. Manual planning can retry immediately.
The scheduler retries one stale review against the same commit.
Status, recent results and dismissible notices are local, so checking progress never triggers a fetch.
