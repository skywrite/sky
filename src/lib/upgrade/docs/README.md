---
created: 2026-12-13
updated: 2026-12-23
---

# Git updates and notebook verification

Sky treats the machine's Git checkout and the notebook as separate pieces of state.
The [upgrade guide](../../../../docs/public/upgrade.md) covers permissions, commands, adoption and recovery.
A headless Linux installation and a personal Mac use the same engine.
There is no dependency on the VM manager.

## Seven parts of an update

| Stage | Responsibility |
| --- | --- |
| Discovery | `git.ts` and `discovery.ts` resolve the installed and target commits and load the notebook checkpoint. |
| Migration review | `review.ts` delegates source inspection to Pi in managed VMs and asks Sky to assess local impact. |
| Rehearsal | `plan.ts`, `transform.ts` and `build.ts` reproduce a saved plan on a private copy and verify the candidate. |
| Recovery | `snapshot.ts`, `switch.ts` and `transaction.ts` preserve the prior state and reconcile interrupted operations. |
| Client compatibility | `clientProbe.ts` builds the web client and checks [offline compatibility](../../../web/docs/README.md#opening-without-the-mac). |
| Execution | `engine.ts` coordinates authorization, CI, rehearsal, draining, publication and verification. |
| Scheduling | `launch.ts` and `schedule.ts` launch independent attempts within the configured installation's policy. |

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

## What a model can do

In a managed VM the updater delegates source inspection to Pi with the agent's **Agent coding** preset.
Each page gets an in-memory Pi session with only `read_source` and `finish_inspection`.
The updater already holds its lock, so Pi reads a frozen page and follows literal paths in the pinned Git trees
without invoking another updater or starting a terminal job.
A report requires a successful read and a separate structured finish.
Incomplete work stops the plan. Sky never silently substitutes a different inspector.

Sky uses **Migration review** for the final decision and for source inspection outside managed VMs.
Both tasks follow **Reasoning** by default.
The inspector reads commit messages and a net diff and requests committed readers and writers.
Git supplies status and names for test fixtures and generated timing data, which can dwarf the production changes.
Filtering the two groups before rename detection keeps the production side of a file moving between them.
Each diff request includes the pinned package import mappings.
If a requested path is missing, the reviewer can choose a replacement once from actual neighbours and suffix matches
in the two trees. An omitted or invalid replacement stops the review.
Large diffs keep file boundaries where possible and identify the source of each continuation.
When full readers span several requests, their changed lines accompany the final assessment if they fit.
Preliminary findings can mistake internal fields or changes to future writes for changes to existing files.

The private `inspection.json` retains completed source findings for one Git range, inspector, model selection and prompt.
Changing reviewers also invalidates pending automatic plans and holds, including those saved before Pi was enabled.
An interrupted review can reuse matching pages. A fresh plan always rebuilds the inventory and final decision.

Only identifiers from the inspected production code qualify for aggregate counts in the notebook.
Including the vocabulary of the entire diff would let names in test fixtures or documentation trigger counts.
The planner only looks up paths present in the pinned trees.
It sends neither notebook bodies nor a directory listing.
There are no model tools for shell access or writing files.
Incomplete results and unresolved decisions stop execution.
A matching edit at a storage call site can also flag a missed folder, YAML field or heading rename.

The model can propose a bounded set of structural operations.
`transform.ts` resolves moves and references against the original paths.
It rejects collisions, traversal, ambiguous rules, unsupported fields and lossy decoding.
The reviewed plan hashes the input and output inventories, each edit, the Git range and the assessment.
The approval ID is a digest of the whole plan.
CLI approval applies only to that ID, and an automatic retry must recheck the policy before publishing.

The isolated worktree installs both frozen lockfiles with a separate home and data directory.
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
An incomplete autonomous review waits for new source. A missing provider key triggers local presence checks until
the connection is available. Manual planning can retry either case immediately.
The scheduler retries one stale review against the same commit.
Status, recent results and dismissible notices are local, so checking progress never triggers a fetch.
