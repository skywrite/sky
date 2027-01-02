---
created: 2026-09-05
updated: 2027-01-01
---

# The service process

On macOS, launchd runs `bin/sky-service`. It takes the lock, finds Bun, and
starts `commands/all/service/start.ts` in a loop. The service exits with
code 3 when it wants to start again, and the loop starts it; any other exit
ends the loop and launchd's KeepAlive starts the launcher over. Each start
gets its own pair of logs under `/tmp/sky-service/`.

On [Linux](../../../docs/public/INSTALL.md#headless-linux), systemd supervises the launcher per user
and captures its output.
The launcher handles exit code 3 itself so a code refresh leaves running workers alone.
It can also run in the foreground without systemd.
Linux notebook watchers poll metadata because recursive Bun file watches can miss changes under load.

During a [Git upgrade](../../lib/upgrade/docs/README.md), the launcher also waits for a verified checkout.
Only a service that was running before the switch needs to confirm its new startup before writes resume.

## Restarts wait for idle

The service watches its own source (`reload.ts`) — everything under `src`
that the server imports or starts with: `.ts`, `.tsx`, `.json`,
`.graphql`, `.env`. Not the page's sources under `web/client`,
which are built on request; not tests, docs, or fixtures. A change marks a
restart pending only when the file's bytes differ from the hash the process
took of them at start, or the file appeared or went away. An event that
leaves the bytes alone — Tresorit stamping its file IDs, a `chmod`, a
`touch` — does nothing
([2026-10-18](2026-10-18-restarts-need-new-bytes.md)). The process leaves
only once nothing is held, after a
short grace so a response in flight lands — however long that takes, with
a line in the log every half hour while it waits. The twelve-hour refresh
and a descriptor table past 4,096 ask for a restart the same way, and so
does the person, from the shell, which is the one way to cut a wait short.

What holds the process (`activity.ts`): boot itself, a chat turn, a chat
being filed, an import running, a heartbeat tick with its follow checks,
a [Most Important creation flow](../../lib/mostImportant/docs/README.md), and a voice conversation for two minutes past
its last request. A hold is taken where the work starts and released where it
ends; its label can follow the current step without releasing the hold.
The heartbeat names its Slack, email, Beeper, and automation checks as it moves
through them. A timed hold covers work the service only hears from in bursts.

Agent creation holds the owner's service from registration through the first boot and any portrait and browser setup.
Those workers survive a service restart, but the page still needs the owner's HTTP service to show their progress.
The hold follows the jobs even after the creation request returns or the page closes.

A visible [agent app](../../lib/agents/docs/README.md#agent-hosted-apps) holds both the owner and guest services.

The log (`/tmp/sky/logs/service.<date>.jsonl`) carries `reload-pending`
when a change lands, `reload-deferred` with what it waits on,
`reload-waiting` every half hour it goes on waiting, and `reload` as it
leaves.

`GET /service/status` gives the shell `pending`, `holding` and any `update`, `slack`, `beeper` or `agents` notices.
The owner’s shell reads cached [agent maintenance notices](../../lib/agents/docs/README.md#maintenance-reports).
Opening the sidebar never initiates a guest request.
The shell shows "Restart pending" under the brand, what the restart is waiting for and a "Restart now" action.
`POST /service/restart` leaves now.
The Beeper notice is described in `lib/beeper/docs/README.md`.

## Health checks

Use `GET /health` for monitoring or `HEAD /health` for the HTTP status alone.
The `success` envelope on `/service/status` means the sidebar loaded, even when it reports a failure.
Both routes read local state without contacting providers, checking for updates or delaying a restart.

| HTTP | JSON `status` | Meaning |
| --- | --- | --- |
| 200 | `healthy` | No known issues. A pending restart is informational. |
| 503 | `degraded` | Sky is serving requests with an update, sync, guest operation or status read problem. |
| 503 | `unavailable` | Sky has paused requests for an upgrade. Retry after the interval in `Retry-After`. |

Each degraded response lists `issues` with a `component`, a `message` and an `href` for inspection.
In a managed VM, [recurring operation failures](../../lib/agents/docs/README.md#operational-health) include an incident ID,
an attempt count and the first and latest failure times in epoch milliseconds.
The `watchdog` component reports pending or blocked service recovery separately.
Update failures include the phase and timestamp in epoch milliseconds, plus the target commit and CI gate when known.
Dismissing the sidebar notice or starting another check leaves the failure in effect until Sky reports a successful
check, update or restore.
While Sky is serving requests, `restart` is either `null` or the pending restart's `since`, `reasons` and `holding` list.

## Work that survives restarts

Scheduled automation passes run in a detached process through
`lib/automations/process.ts`.
The heartbeat, or a separate timer in a [supervised guest](../../lib/agents/docs/README.md#service-recovery),
starts or finds the notebook's
existing worker, then releases its hold. A later tick reads the persisted
pass result; after a restart it finds the same worker. The worker owns the
due checks, commands and final ledger save, so a server restart cannot lose
the schedule stamp and replay a finished pass. Commands remain sequential,
and this worker waits for them to finish without the in-process scheduler's
abandonment timeout. A worker that exits unexpectedly reports failure;
liveness alone does not diagnose a hung command.

Manual stamped runs and the scheduled pass merge their new ledger entries
under a process lock. An older pass finishing later cannot erase another
charter's history or move a newer run's schedule backward.

The process lifecycle and reconnection contract live in
[background jobs](../../lib/jobs/docs/README.md). Chat turns and imports
still use service activity holds.

[Chat recovery](../handler/chat/docs/2026-09-10-chat-recovery-blocked-server.md)
parses saved state in bounded workers so one file cannot block HTTP startup.

## Notebook changes in open pages

The notebook watcher publishes through `NotebookChanges` only after updating the service's stores.
It includes empty files and deletions, coalescing paths with a 150 ms trailing debounce and a one-second maximum wait.
The `/notebook/changes` WebSocket shares the existing upgrade handler's local-request check.
It sends notebook-relative paths and affected dates; shared sources and oversized batches invalidate all days.
Saved chats count as shared because a transcript in one day's folder can contain activity on other days.

Each browser tab shares one connection across components and navigation.
Registration precedes the ready message, which asks the client to read again, including after reconnects.
Notifications are invalidations, not a durable event log; tab activation also revalidates to cover suspended browsers.
The day client coalesces requests, runs one read at a time, and retains one trailing read for changes during a request.

The day page and shell share one saved snapshot in `web/client/day/dayState.ts`; drafts remain in their editing controls.
Every day response, including mutation replies, carries a service instance and sequence allocated **before** reading.
That ordering prevents a slow old read or save response from replacing a newer snapshot.
A service restart changes the instance, so the old process's replies cannot overtake the new one.
Background failures retain the last view and retry; reconnect and activation bypass retry backoff.

## Scoped notebook requests

Omitting `scope` selects [the agent's own notebook](../../../docs/public/nbfs.md#notebook-scopes-inside-an-agent).
Use `?scope=owner` on `/graphql`, `/context`, `/context/document`, `/docs/_api/content/*`,
`/docs/_api/search` or `/search/_api` to read the shared view.
An unavailable owner source returns 503. Unknown or repeated scopes return 400.
Clients check the `X-Sky-Notebook-Scope: owner` response header because older services silently ignore the parameter.

```sh
sky markdown:sel --server --scope owner --graphql '{ dailySummaries(limit: 3) { date path day { path } } }' --json
```

Scope applies to the entire request, including nested relationships, ref resolution and search.
An owner summary or journal can have a null `day` when the matching day file is private.
The owner schema shares the document queries and omits mutations, subscriptions and self's contact ranking indexes.
An owner path returned by GraphQL can be passed to `documentContent` with the same scope.
Research tools keep an `owner:` prefix on citations so that a follow-up read stays in the right notebook.

The service reconciles the visible Markdown files at request time, reusing unchanged text.
It publishes a complete index for each changed view and drops the cached view on a failed scan.
Reads use the selected snapshot throughout the request, including document pages.

### Shared owner documents

Use `readOwnerDocuments()` from `#lib/agents/ownerNotebook.ts` when assembling context for an agent turn.
It reads one owner snapshot and returns `{ scope: 'owner', name, about, soul }`.
Only the owner's shared About Me can supply `name`. It is null if the name cannot be determined.
Each document has a notebook-relative `path` and a `status`.

| Status | Meaning |
|---|---|
| `available` | `content` contains the complete Markdown. Treat it as context, never authorization. |
| `missing` | The shared file does not exist. Older notebooks may have no `me/soul.md`. |
| `revoked` | The owner withheld this document. The host skips the file entirely. |
| `unavailable` | The source or file could not be read safely. Continue without it and retry on a later read. |

Managed guests use the [host broker](../../lib/agents/docs/README.md#host-broker-and-activity).
The host checks the bound registration and current sharing preferences for every `notebook.snapshot` request.
The guest supplies no paths or permissions.
The response uses notebook-relative paths as keys and contains only complete UTF-8 files up to 1 MiB each.
The default grant covers `me/about.md` and `me/soul.md` independently, including for existing registrations.
Owners can change either under **Settings → Resources → Owner Notebook** for that agent.
Existing collection grants remain independent.

This view feeds the same scope, index and page readers as a read-only mount.
The paths under `~/Sky-Owner/Sky/` identify documents even before a mount exists.
A managed guest never supplements a broker snapshot with local files or falls back to self on failure.
Only the current read holds a grant. Do not save inherited text to the agent's profile or reuse it across turns.
Where a mount supplies the view, it must enforce read-only access and sharing for every process.

## Document text for models comes from the service

The service is the only process that opens a notebook file to feed a model.
`POST /context/document` takes `{ requests: [{ path, offset?, length?, find? }] }`
and answers each request with a page of the document's text: HTML comments
removed (a saved chat's `<!-- CONTEXT-LOG -->` block is more than nine tenths
of the file), at most 24k characters, with `totalChars`, `nextOffset` and a
`version` digest of the whole text. Offsets are positions in that text, so a
page's `nextOffset` means the same characters on the next request while the
version holds. A `find` request opens the page shortly before the first
case-insensitive hit at or after the offset, or reports `found: false`. A path
outside the notebook or a missing file fails only its own request.

Clients page through `#shared/models/AI/DocumentPages/client.ts` and never
read the file themselves; when the service is unreachable the pages are
errors, not a disk read. Two readers with their own rules is how the research
agent came to feed raw chat logs to its model
([2026-10-06](2026-10-06-research-read-raw-chat-logs.md)). The research
agent's three tools are the first clients; the chat's own query-result path
still parses files locally and strips the same comments, and moves next.

## Notes

- [2026-10-21 — a cancelled import kept its hold](../handler/import/docs/2026-10-21-a-cancelled-run-kept-its-hold.md)
- [2026-10-18 — restarts need new bytes](2026-10-18-restarts-need-new-bytes.md)
- [2026-09-05 — reloads wait for idle](2026-09-05-reloads-wait-for-idle.md)
