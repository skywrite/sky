---
created: 2026-04-12
updated: 2027-01-01
---

# AGENTS.md

Project knowledge for AI coding agents. This is the only agent instruction file in the repo.

**Existing code describes the current implementation. The architectural requirements define the intended design.**
When they conflict, follow the requirements and migrate the implementation.
Read [Agent Autonomy](#agent-autonomy) before changing how agents work.

## ⛔ NEVER COMMIT REAL NOTEBOOK DATA

This repo is **public**. Nothing observed in the personal notebook (`~/Sky`) — project names, people, orgs, file paths, sizes, dates — may appear in code, comments, test fixtures, fixture paths, docs, or commit messages. Use clearly synthetic names (`Atlas`, `Jane Doe`). **Grep the staged diff for every real name you saw before every commit.** Full rule: [Never Hard-Code Real User Data — Use Mock Data](#never-hard-code-real-user-data--use-mock-data) below.

## Project Overview

Sky is a CLI and file system for organizing your life — daily journaling, task management, personal CRM, goal tracking, and AI-powered reflection. Everything is a markdown file with YAML frontmatter. No database, no lock-in.

**The core loop:** Self-reflection → Learning → Action → Accountability

**Vision:** Sky evolves into an AI co-CEO — an agent that knows your goals, relationships, commitments, and context deeply enough to act on your behalf. It starts as a personal operating system (journaling, tasks, CRM) and grows into an autonomous partner that can manage communication, track accountability, and help you scale across everything you're responsible for. The plaintext foundation exists so the AI always has full, unmediated access to your data.

## Tech Stack

| Tool | Purpose |
|------|---------|
| [Bun](https://bun.sh) | Runtime, package manager, test runner |
| TypeScript | All application code |
| [oxfmt](https://oxc.rs) | Code formatting |
| [oxlint](https://oxc.rs) | Linting |
| [tsc](https://www.typescriptlang.org) | Type checking (TypeScript 7, native Go binary) |

**Bun's exact tested/default version is 1.5.0.**
The root [`.bun-version`](.bun-version) pins the runtime, and the root
[`package.json`](package.json) mirrors it with `"packageManager": "bun@1.5.0"`.
CI reads `.bun-version`; keep both declarations in sync.
Verify `bun --version` matches the pin before installing dependencies or running checks.
The CLI uses `bun` on `PATH`.
The service launcher honors `SKY_BUN` when set.

Treat a Bun version bump as explicit upgrade work, with startup performance measured against the current pin first.
Keep the version declarations in sync with the [pinned install instructions](docs/public/INSTALL.md#1-install-bun).

## Project Structure

```
sky-oss/
  bin/                   # Shell scripts
    sky                  # CLI entry point (symlink target)
    sky-service           # Service launcher for launchd
  services/              # macOS launchd plist templates
  extensions/            # Editor extensions
    vscode/              # VSCode completions for people, projects, tags
  src/                   # Core application (TypeScript, runs on Bun)
    _shared-ts/          # Shared models, parsers, utilities
      models/            # Core data models (Day, Person, Meeting, Journal, etc.)
      nbfs/              # Notebook filesystem utilities (dayFile, dayDir, weekDir)
      universal/dates/   # Date manipulation (PlainDate, PlainDateTime, ZonedDateTime)
      fs/                # Cross-runtime file system operations
      sys/               # Cross-runtime process/system operations
    commands/            # CLI commands (convention-based: path = command name)
      all/               # Command implementations
        day/start.ts     # → sky day:start
        journal/new.ts   # → sky journal:new
        ai/chat/mod.ts   # → sky ai:chat
        services/mod.ts  # → sky services
      lib/               # Command runner infrastructure
    lib/                 # Application libraries
      services/          # launchctl service management
    service/             # GraphQL server, file watcher, and the web app's HTTP routes (handler/)
    web/                 # The web app's React client (client/, one folder per feature) and its bundler
    test/                # Test infrastructure
    tmpl/                # Templates for new documents
```

## Convention-Based Commands

The file path maps to the command name:

```
commands/all/day/start.ts       → sky day:start
commands/all/journal/new.ts     → sky journal:new
commands/all/ai/chat/mod.ts     → sky ai:chat
```

Commands export a class extending `Command` with a static `description` and a `run()` method returning `CommandResult`.

A command manifest (`~/.sky/sky.commands.json`) caches discovered commands for fast lookup and tab completion. Run `sky cli:commands --rebuild` to regenerate it after adding or removing commands.

## Development Commands

All commands run from `src/`:

```bash
bun run dev:check        # Full gate: fmt + lint + typecheck + extension checks
bun run dev:fmt          # Format (oxfmt) — fixes what dev:check's fmt step flags
bun run dev:lint         # Lint (oxlint + banned-apis + tasks)
bun run dev:typecheck    # Type check (tsc)
bun run dev:test:unit    # Run tests (bun test)
bun run dev:test:web:browser  # Every web app browser test, the SKY_BROWSER_TESTS ones included (CI runs these too)
```

**`dev:check` is mandatory after code changes.** It chains fmt (check-only), lint, typecheck, and the VS Code extension's own checks; if the fmt step fails, run `dev:fmt` to fix and re-run.

## Testing

- Runner: `bun test`
- Files: colocated with source, named `*_test.ts`
- Assertions: riteway-style `assert({ given, should, actual, expected })`
- Run specific tests: `bun test path/to/file_test.ts`
- Run all unit tests: `bun run dev:test:unit`

## Never Hard-Code Real User Data — Use Mock Data

> ⛔ **HARD RULE — ZERO TOLERANCE. This repo is public. A leaked name pushed to GitHub cannot be unpublished.** This rule was violated once (2026-07-20: real project names from the notebook ended up in test fixtures and code comments, and required a full history rewrite). Never again.

Real user data is **anything observed while working — from ANY source**, not just what the user types in conversation:

- Data shared in conversation (names, addresses, coordinates, share/Maps links, emails, phone numbers, account IDs, API keys)
- **Anything seen while exploring the notebook** (`~/Sky` or wherever `dir` points): project names, folder names, people, orgs, file paths, file sizes, dates tied to real content
- Service/log output, GraphQL query results, command output containing notebook content

None of it may be baked into anything committed to the repo:

- Test fixtures, sample data, and expected values — **including fixture file paths** (`/projects/open/<RealName>/...` leaks just as hard as file contents)
- Command `usage` examples, flag descriptions, and `descriptionLong` text
- Code comments, doc examples, and templates (`tmpl/`)
- Commit messages

Substitute clearly fake / mock data instead — real personal data (e.g. someone's home coordinates or a link to their house) does not belong in source control. Good substitutes:

- Names → `"Jane Doe"`, `"Beach house"`, `"Joe's Cafe"`
- Project names → `"Atlas"`, `"Widget-V2"`, `"Team-Survey"`
- Coordinates → public landmarks (e.g. Eiffel Tower `48.85837, 2.294481`)
- Links / URLs → placeholders like `<google-maps-link>` or `https://example.com/...`
- Emails → `jane@example.com`

It's fine to use a real value transiently to **verify** behavior (run the command, resolve a link), but scrub it from every committed file afterward and delete any throwaway script that captured it.

**Mandatory before every commit:** grep the staged diff for every real name/value you encountered during the session (`git diff --staged | grep -i "<name>"`). If you explored the notebook at all, assume leakage until the grep proves otherwise.

## Documentation Readability

Apply these guidelines to all documentation, including READMEs, design notes, and `AGENTS.md`.
Wrap prose at roughly 120 characters per source line, splitting long sentences across lines as needed.
Prefer starting each sentence on a new line so edits stay easy to review in diffs.

Keep each paragraph focused on one thought, and split long paragraphs where the subject changes.
Treat these as readability guidelines; keep code, tables, URLs, and syntax intact when wrapping would damage them.

## Subsystem Docs — Design Notes & Problem Logs

Put repository-wide guides, screenshots, open work and cross-cutting designs in [`docs/public/`](docs/public/README.md).
Link new guides and topics from that index.
Keep open work in [`docs/public/todo/`](docs/public/todo/README.md).
The install and upgrade links directly under `docs/` support older bookmarks and releases.
Edit the guides under `docs/public/`.

Keep subsystem design notes in the `docs/` folder beside the code that owns them.
Before non-trivial work in a subsystem, check for that folder and read its README.
Use `git ls-files '*docs/*.md'` to find tracked documentation.

**Document durable reasoning, not every change.** A separate design note or problem narrative is warranted for:

- Substantial architectural or product decisions: responsibilities, boundaries, data models, or workflows with meaningful tradeoffs or rejected alternatives.
- Hard-won debugging knowledge: a non-obvious root cause or external constraint that a future maintainer would otherwise have to investigate again.
- Cross-cutting contracts or invariants whose rationale cannot be understood from the code and tests or explained in a short local comment.

**Routine changes do not need new docs, README entries, or verification logs.** Examples include chat titles, labels and copy, minor layout or styling adjustments, straightforward bug fixes, and mechanical refactors. A behavior change, a large diff, time spent implementing, or passing tests does not by itself justify documentation.

Before adding documentation, identify the future mistake or repeated investigation it will prevent. If there is no concrete answer, skip it. Prefer clear code and a brief local comment when those convey the reasoning; keep implementation summaries and routine validation in the commit or PR description.

- `docs/README.md` — current design: the mental model needed before changing this code. Make a narrow correction when existing text becomes inaccurate; do not grow it into a feature-by-feature change log.
- `docs/YYYY-MM-DD-<slug>.md` — dated problem narratives: what was wrong, what was tried and rejected, why the fix works. Append-only, never retro-edited — a dated file is allowed to be stale.
- Every doc opens with YAML frontmatter carrying `created:` and `updated:` dates (`YYYY-MM-DD`). Bump `updated:` on every edit.
- Dated lists in a README (`## Notes`, `## Verified`) run newest first. A new entry goes at the top of its list, never appended at the bottom.
- One home per topic — the module where the pieces compose, not where the mechanisms live. Other dirs the topic touches get a pointer line in their README, never a copy.
- Cross-cutting topics with no owning module: `docs/public/topics/<slug>/` at repo root.
- These files obey the mock-data rule above. Distill narratives with synthetic examples; raw session transcripts containing real notebook content stay out of the repo.

When a change meets the threshold above, use its existing topic home and the smallest useful addition. Add a dated problem narrative only when the investigation or decision history itself is worth preserving; create a new `docs/` folder only for a topic that needs one.

## Key Conventions

### Product and Design Direction

- Extend Sky's existing look and feel in every design and mockup. Reuse the actual app shell, color tokens, typography, controls, and layout conventions. A request for a contemporary, agentic experience does not authorize a new visual identity or a replacement navigation layout. Inspect the live theme and owning components before designing.
- Sky should feel like a contemporary product for the agentic era: generous, readable typography, clear hierarchy, and room to focus. Avoid cramped small-font layouts, Windows-like enterprise panels, and the visual feel of 2009-era ExtJS applications.
- Scope product work around the user's desired outcomes before designing screens. When asked to refine the concept through questions first, ask and wait for the answers before creating mockups or writing code.
- Consider the new-user experience in every new feature and UI/UX change. Account for users arriving with no data, configuration, or knowledge of Sky's conventions. Use helpful empty states and clear next actions to minimize time to a first useful result.
- **Explain the issue clearly.** When an action fails or is blocked, identify the affected item(s), explain why in plain language, and state what happened to the requested action. Include enough context or a link to inspect the problem; never make users guess which item an error refers to.
- **Offer a way to resolve it.** Whenever possible, provide a concrete action alongside the explanation that helps the user complete their goal. For example, let users review a duplicate and skip it while moving the remaining items. Preserve their selections and inputs, allow unaffected items to proceed when safe, and require an explicit choice before deleting or overwriting content.
- Apply judgment about when onboarding needs to change. Address prerequisites where they become relevant—for example, guide users through connecting an account or providing an API key when a feature requires it. Features such as journaling or bios may warrant onboarding changes when they help users get value sooner. Keep setup focused and defer optional steps.
- Sky's strongest "aha" moment is still being discovered. Treat potential paths, such as connecting email or following Slack channels, as hypotheses to learn from.
- For the universal inbox, the intended outcome is for Sky to respond on the user's behalf to most inbound messages and requests, preserving the user's decision capacity for their highest-value work as a CEO. Design around delegated resolution and meaningful human decisions.
- Preserve clear descriptions of each situation and access to prior/source messages. This context should make the decisions that reach the user easier to understand and resolve.
- **Deleting user files always means Trash.**
  Whenever the app or a user request says "delete" for user files, documents, attachments, or source files,
  move them to the OS Trash (`trashFile` / `defaultTrashDir` in `src/service/handler/attachments/keep.ts`)
  — 100% of the time, never permanent unlink or `rm`.
  That guarantees recourse for recovery.
  Permanent removal is only for Sky's own disposable staging, temp, or cache files.
- **Browser sign-ins must persist.** Respect the person's selected browser connection: when their existing Brave is connected, use its live sessions through the Playwright extension and disconnect without quitting Brave. Otherwise use Sky's persistent browser profile across tasks, pauses, retries, and service restarts. Do not create a disposable profile for each run or delete login state during task cleanup. Task authorization and saved browser sessions have separate lifecycles. Temporary profiles belong in isolated tests or an explicitly requested temporary session. See [browser session ownership](src/lib/browser/docs/README.md#credential-backed-tasks).

### Agent Autonomy

**One agent, one execution loop, one source of truth for its work.**
Heartbeat is a scheduled opportunity for the agent to act on its brief.
Chat, reminders, app feedback, upgrades and Heartbeat enter the same agent turn.

#### What Sky owns

Sky provisions and isolates the VM, schedules and delivers events, provides tools and records activity.
It enforces owner instructions, pauses, limits, broker grants, required approvals and resource ceilings across all tools.
It makes tool results and failures durable and observable.

#### What the agent owns

The agent chooses how to achieve the outcome, maintains its files and durable state, prioritizes work and verifies results.
It owns its apps, unpublished changes, coding sessions, commitments, follow-through and communication with the owner.
It reconciles decisions, keeps its apps current and withdraws obsolete requests from Needs You.
It decides how to recover, retry, improve its approach or use another authorized tool.
Heartbeat must still wake the agent for existing work when discovery is disabled, out of budget or failing.
Continue independent work while a question or approval is pending.
Ask the owner only when their instructions require it or a real boundary leaves no safe way forward.
Check for partial effects before retrying or switching coding harnesses.
Bound individual attempts and checkpoint unfinished work.
Do not impose a default daily attempt limit or reserve attempts for feedback.

#### Prohibited architecture

- Projects and assignments are optional records. Never give them an independent execution lifecycle.
- Work records must never own apps, coding sessions, execution state or recovery.
  With the same instructions and permissions, adding, editing or removing a record cannot change what the agent can do.
- Never dispatch an event to a separate runner based on its source or a Work ID.
- Never implement business logic in Sky that the agent can handle with its tools.
- Migrate existing agents and retire the obsolete path. Backward compatibility cannot justify a second execution loop.

#### Before changing agent behavior

Trace the same action with and without a Work record, from wake through recovery. Answer these questions in the design.

1. Can the agent solve this with its existing tools? If so, leave the decision to the agent.
2. If a capability is missing, can Sky expose it as a reusable tool?
3. Does this change put state or decisions that belong to the agent in Sky?
4. Can the agent still carry out the work if the assignment subsystem disappears?

If the answer to the last question is no, revise the design before implementing it.

#### Required regression tests

- Exercise a fresh agent using its brief and granted resources with assignment creation disabled.
- Verify the same work can continue with a Work record, without it and after removing the link.
- Start in Chat, continue on Heartbeat and deliver app feedback using the same durable state.
- Interrupt a tool, restart the VM and upgrade. Verify autonomous recovery, preserved feedback and no repeated effects.
- Upgrade existing assignment-owned work. From an ordinary agent turn, resume its coding session or publish its
  verified preview without an assignment runner. Preserve prior decisions, permissions, owner pauses and pending approvals.
  Check that work continues beyond old defaults.

Testing two separate execution paths independently is insufficient. Exercise the transition in CI.

### Names and Capitalization

- **Names in the interface use Title Case:** pages, sections, lists and navigation entries.
  Write "Needs You", "Waiting On" and "Review & Approval", not "Needs you" or "Waiting on".
- Capitalize every word except articles, conjunctions and prepositions of up to three letters,
  such as "the", "and" or "of".
  The first and last word are always capitalized, as in "Waiting On".
  The second half of a hyphenated name stays lowercase, as in "Follow-through" and "To-dos".
- A name looks the same wherever it appears: its heading, the sidebar, a link, the browser tab or the middle of
  a sentence, such as "Opens the question on Needs You."
- **Everything else uses sentence case:** sentences, buttons, field labels, statuses and hints,
  such as "Add something" or "Checked 2 min ago".
  So does a heading that says or asks something instead of naming a place, such as "What success looks like".

### Browser Page Titles

- Whenever creating or changing a web UI screen, ensure its browser tab/page title (`<title>` / `document.title`) reflects what the user is currently viewing or working on. This applies to every screen, including existing screens touched by the change.
- Use the most specific meaningful user-facing context available: the selected tracker metric, open document or meeting title, person or project name, chat subject, or section name. Follow Sky's existing title conventions. For example, a synthetic `/tracking/sample-metric` page could use `sky · Sample Metric`.
- Loading, empty, and error states must still identify the screen with a useful fallback title. A generic `sky` alone is insufficient.
- Keep the title in sync with navigation, the active item, and changes to the item's name or title. Verify direct page loads, navigation between screens, and browser back/forward navigation; shell updates and background refreshes must preserve the current screen's title.

### Web URL Routing

- **Use path segments for places, tabs, sub-views, and records.**
  Model screens and individual items in the path, such as `/agents/atlas/work/sample-1`,
  `/settings/ai/models/tasks/agent-coding`, `/future/decisions/sample`, or `/projects/new/draft-1`.
  Reserve query parameters for transient filters, view modifiers, return targets, or step/revision pins
  (such as `?step=`, `?revision=`, `?returnTo=`).
  Do not put tabs, sub-views, or record identifiers in query strings (`?tab=`, `?item=`, `?assignment=`, `?session=`).
- **Own route parsing and URL builders in a colocated `routes.ts` (with `routes_test.ts`).**
  Every multi-view client feature parses its route once in `main.tsx` and passes typed route props down.
  Do not slice `location.pathname` ad hoc or read `location.search` directly during render inside nested components.
  Handle trailing slashes and malformed URI encoding safely without throwing, and never match `_api` as a record key.
- **Mount every SPA feature with a wildcard and an `_api` 404 guard in `src/service/handler/http.ts`.**
  Register both `/feature` and `/feature/*` so direct page loads and browser refreshes work on every sub-path.
  Ensure unknown `/feature/_api` and `/feature/_api/*` paths return a JSON `404` instead of the HTML app shell.
- **Use real `<a href>` links for navigation and preserve state across sub-routes.**
  Render navigation tabs, directory rows, and back links as `<a href>` with `inPlace`
  (and `aria-current="page"` on active items) so Cmd-click, middle-click, copy-link, and URL previews work natively.
  Do not key a feature's root component on the full `path`, which unmounts state and refetches data on every tab change.
- **Keep retired URLs working.**
  When retiring an older or query-based URL shape, normalize it with `history.replaceState` in `main.tsx`'s
  `useRoute()` (or redirect on the server) so saved bookmarks still open the intended screen.

### HTML Mocks

**All HTML mocks and mockups must be created in a temporary folder outside the repository**, such as a directory created with `mktemp -d /tmp/sky-html-mock.XXXXXX`. Keep their supporting CSS, JavaScript, images, and preview artifacts in that temporary folder too. Never create them in the repo root or any repo subdirectory, including gitignored folders.

### Browser Text Selection

- **Preserve text selection across unrelated renders and background polling.** Render read-only HTML with the shared `RenderedHtml` component in `src/web/client/lib/renderedHtml.tsx`.
- **Never create a fresh `dangerouslySetInnerHTML` prop object during a client React render.** React compares the object by identity and can replace unchanged text nodes, destroying the browser's selection. Memoizing just the HTML string is insufficient; the shared renderer memoizes the prop object by that string.
- A view that must manage its own DOM (for example, syntax highlighting) must update it only when the HTML changes. Preserve existing text nodes during unrelated updates.
- When fixing a shared rendering bug, search the web client for the same pattern and fix every affected surface. Verify in a browser that selection survives background refreshes, including a drag across a refresh and a range spanning paragraphs, and that changed content still appears.

### React Component Files

The web client follows the common React file-naming convention.

- Name a file that exports a component after that component, in PascalCase: `MapCard.tsx` exports `MapCard`.
- Export one component per file.
  Its own types, constants and small helpers can sit beside it, and so can private components that only it renders.
- Give each hook its own file named after the hook, such as `useHiddenWorkstreamDeletions.ts`.
  Modules without components keep camelCase names, such as `camera.ts`.
- Name a test after the module it tests: `snap_test.ts`, `WorkstreamsMain_test.ts`.
  Name a component's stylesheet after the component: `WorkstreamDetail.css`.
- Let the feature folder be the namespace; never repeat its name as a file prefix.
  For example, `workstreams/camera.ts`, not `workstreams/workstreamsCamera.ts`.
- Most older client files still use lowercase names; `workstreams/` is converted, so use it as the reference.
  Don't copy the old pattern.
  When renaming a file, update every import and commit the rename by itself so git keeps the file's history.
  On macOS, a rename that only changes capitalization needs `git mv`.
  Otherwise git keeps the old name and Linux CI breaks.

### AI model selection

Every new AI-powered task must be configurable in **Settings → AI → Models → By Task**.
Register it in `src/_shared-ts/universal/ai/tasks.ts` with a clear label, description, and default role.
Resolve the assignment with `taskProfile` at run time so the owner can follow a role or pin a preset for just that task.
Verify that changing the assignment affects the next run and resetting it restores the default role.

### Imports

Use subpath imports with `#` prefix (configured in `package.json`):

```typescript
import * as config from '#config'
import { readTextFile } from '#shared/fs/mod.ts'
import { runExecutable } from '#lib/sys/mod.ts'
import { Command, CommandResult } from '#commands/mod.ts'
```

### Date/Time — NEVER use JS Date

Use `#universal/dates/nbdt/mod.ts` exclusively:

- `PlainDate` — dates without time (counting days, comparisons)
- `PlainDateTime` — date + time, no timezone (local events)
- `ZonedDateTime` — date + time + timezone (actual moments)
- `PlainDate.today()` — get today's date

**NEVER use `new Date()`, `Date` type, `.toISOString()`, or any JS Date APIs.** They silently mix local and UTC time, causing dates to shift by a day. When external libraries return JS `Date` objects, convert to nbdt types immediately at the boundary.

As of Bun 1.4 the standard `Temporal` API ships enabled in the runtime, so it is now safe to depend on. nbdt's types were shaped after Temporal's, and some nbdt components will migrate onto it over time. Keep importing from `#universal/dates/nbdt/mod.ts` — migration happens inside nbdt, not at call sites — and extended hours (`25:30`) stay nbdt-only: `Temporal.PlainTime` cannot represent them.

### IDs for User Content

- **Default to `YYYY-MM-DD_HHMMSS_Case-Preserved-Summary`** for new user-content IDs and filenames, including content Sky creates on the owner's behalf. Example: `2025-03-15_123456_Atlas-API-Update.md`. Do not default to random UUIDs or opaque hashes for these records.
- Use a short, descriptive title or summary, slugified while preserving capitalization and acronyms. Use Haiku or Cerebras to generate the summary when a suitable title is not already available. Reuse existing naming helpers where possible. If naming fails, save with a descriptive fallback from the title or content; successful content creation must not depend on a naming model.
- Allocate the ID once, using the creation time and the owning subsystem's consistent timezone convention. Preserve it across edits and title changes so references remain stable. Do not rename existing records solely to adopt this convention.
- Check for collisions atomically when creating the record, including on case-insensitive filesystems. Add a numeric suffix such as `-2` when needed; never overwrite another record. Second precision alone does not guarantee uniqueness.
- Use a different identifier when its purpose requires it: preserve provider-assigned IDs and existing external references; retain natural canonical keys such as a daily journal's date; use deterministic keys for deduplication or idempotent retries; use opaque identifiers when a public ID must conceal private content, and cryptographically random values for secrets or access tokens. These can coexist with a readable content name. Record a concrete reason near the code when departing from the default for a new content record.
- Places use geographic/category/name paths and plain name filenames, with numeric suffixes for collisions.
  Do not prepend capture timestamps or add year directories to place identities.

### File System Operations

```typescript
import { readTextFile, writeTextFile, exists, walk, readDir } from '#shared/fs/mod.ts'
// or
import { readFile, writeFile } from 'node:fs/promises'
```

### Process/System Operations

Use **command** for Sky commands such as `day:start` and **executable** for external programs such as `ffmpeg`.
Use the [shared executable helpers](docs/public/architecture.md#external-executables) for lookup and execution.

```typescript
import { env, exit } from '#shared/sys/mod.ts'
import { hasExecutable, resolveExecutablePath, runExecutable, runExecutableJSON } from '#lib/sys/mod.ts'
```

### General Conventions

- **Date format**: YYYY-MM-DD everywhere
- **Markdown files**: YAML frontmatter for metadata
- **File organization**: Week-based directory structure under `time/` (see `nbfs` skill)
- **Configuration**: `~/.sky/config.jsonc` — user config (dir, editor, categories, AI models)
- **No direct runtime APIs**: Never use `Deno.*` APIs. All system operations go through `_shared-ts/` abstractions.

## Dependencies

**Adding a dep:** `bun add <package>` from `src/`. Always install the latest stable version — check with `npm view <package> version` first.

### This repo has multiple independent installs

There is no single install that sets up the whole repo. Each project has its own lockfile and its own (gitignored) `node_modules`:

| Project dir | Lockfile | Manager | Contents |
|---|---|---|---|
| `src/` | `bun.lock` | bun | **The real app (`sky`)** — all runtime deps, incl. the Vercel AI SDK (`ai`, `@ai-sdk/*`) and `openai`. **This is the install that matters.** |
| `./` (root) | `bun.lock` | bun | Thin `packages/*` workspace (`@skywrite/commands`, `@skywrite/core`) only — **no third-party deps**, so installing here is nearly a no-op. |

**Trap:** installing only at the repo root does NOT install the app — the app's deps live in `src/`. Always install from `src/`.

### Restoring deps (fresh checkout, or a machine move where `node_modules` didn't come along)

`node_modules/` is gitignored, so it never syncs (Tresorit/Dropbox) and a fresh checkout has none. Restore at the exact locked versions **without modifying any lockfile**:

```bash
cd src && bun install --frozen-lockfile      # ← the one that matters (app + AI SDK)
cd .. && bun install --frozen-lockfile       # root workspace (near-noop)
```

`bun install --frozen-lockfile` installs strictly from `bun.lock` and fails instead of rewriting it — it never modifies the lockfile. Note it still *installs missing* packages (it just won't *change versions*), so it's the right tool after a partial sync.

## Configuration

Sky reads from `~/.sky/config.jsonc`:

```jsonc
{
  "dir": "~/Sky",              // Notebook content directory
  "userDataDir": "~/Sky-Data", // Attachments, files and durable state
  "codeDir": "~/sky-oss",      // Sky code directory
  "editor": "code",            // Preferred editor
  "categories": ["Professional", "Personal"]
}
```

Use the [storage roots](docs/public/nbfs.md#storage-roots) from `#config`.
`DIR_BASE` holds the notebook, `DIR_USER_DATA` holds its portable data, and `DIR_SKY_LOCAL` (`~/.sky/`)
holds settings, sessions, process locks and other machine-specific files.
`DIR_HOME` is the OS user's home.
Use `agentRoots(key)` for an agent's host paths and keep top-level `agents/` out of parent notebook scans.

## Questions Are Questions, Not Requests

When the user asks a question, answer it. Do not write code.

- "Should we do X?" → Give your opinion. Do NOT implement X.
- "Why does this work this way?" → Explain. Do NOT refactor it.
- "What do you think about this approach?" → Discuss. Do NOT rewrite the code.

Only write code when explicitly asked: "do it", "yes", "go ahead", "build it".

## Code Quality

After modifying any TypeScript code, run the full gate from `src/`:

```bash
bun run dev:check
```

It chains fmt (check-only), lint, typecheck, and the VS Code extension's checks (stripcheck, depparity, syncTitles). If the fmt step fails, `bun run dev:fmt` fixes it. Fix any errors before proceeding. Run it after creating/editing TypeScript files and before committing.

## Git and Commits

- Never stage or commit files without explicit permission
- Always check `git diff --staged` before committing
- Commit message format: [Conventional Commits](https://www.conventionalcommits.org/) — `type(scope?): subject`
- Types: feat, fix, docs, style, refactor, perf, test, chore, revert, build, ci
- Examples:
  - `feat(journal): add weekly reflection summary`
  - `fix(service): prevent server starting on import`
  - `refactor(commands): move releases to sky-extras`
  - `docs(agents): add conventional commit examples`
  - `test(day): add recurring pattern matcher tests`
