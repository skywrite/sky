---
created: 2026-07-28
updated: 2027-01-01
---

# Architecture

How the code is organized, and how to add to it. If you want to understand the *notebook*
rather than the code, read [Overview](overview.md) first.

## Layout

```
sky/
  bin/
    sky                    # CLI entry point — the thing you symlink onto your PATH
    sky-service            # service launcher for launchd, systemd or foreground use
  services/                # launchd plist templates ({{HOME}}-style placeholders)
  docs/public/             # guides, open work and cross-cutting designs
  extensions/
    vscode/                # completions, day-file gutters, AI summarize commands
  packages/                # @skywrite/core, @skywrite/commands — public surface for
                           #   commands that live outside this repo
  src/                     # the application (TypeScript on Bun) — deps live HERE
    _shared-ts/
      models/              # document models: Day, Person, Meeting, Journal, Streak, ...
      nbfs/                # notebook filesystem: dayFile, dayDir, weekDir, readDay
      universal/dates/     # PlainDate, PlainDateTime, ZonedDateTime
      fs/                  # cross-runtime filesystem operations
      sys/                 # cross-runtime process/system operations
      config/              # config loading and defaults
    commands/
      all/                 # every command — path is the name
      lib/                 # the command runner itself
    lib/                   # application libraries (streaks, nbfs writers, services, tui)
    service/               # HTTP routes, GraphQL, file watcher, and document stores
    web/                   # React client and Bun bundler
    test/                  # test infrastructure
    tmpl/                  # document templates
```

## Convention-based commands

The file path **is** the command name. There is no registry to update, no import list to
maintain, no place to forget to add your command.

```
commands/all/day/start.ts       → sky day:start
commands/all/journal/new.ts     → sky journal:new
commands/all/ai/chat/mod.ts     → sky ai:chat
```

`bin/sky` translates colons to slashes and hands the path to the runner. A `mod.ts` in a
directory becomes the command for that directory, which is how a command with helper files
keeps them next to itself.

The scanner skips any path segment named `lib` or starting with `_`, so helpers can sit
next to the commands that use them without becoming commands themselves. Put them in
`<group>/lib/` — the `_`-prefixed variants elsewhere in the tree are historical.

Discovered commands are cached in `~/.sky/sky.commands.json` for fast lookup and shell
completion. Run `sky cli:commands --rebuild` after adding, renaming, or removing one.

## Anatomy of a command

```typescript
import { Arg, Command, CommandResult, Flag } from '#commands/mod.ts'
import type { CommandArgs, CommandDescription, InferParams } from '#commands/mod.ts'

const params = {
  name: Arg.string('Name of the item'),
  verbose: Flag.bool('Show details', { short: 'v', default: false }),
}

type Params = InferParams<typeof params>

declare module '#commands/lib/core/CommandTypesRegistry.ts' {
  interface CommandTypesRegistry {
    'category:command': { params: Params; result: undefined }
  }
}

export default class MyCommand extends Command {
  static override description: CommandDescription = {
    name: 'category:command',
    description: 'What this command does',
    params,
  }

  async run({ context, args }: CommandArgs<Params>): Promise<CommandResult> {
    const { output } = context
    const { name, verbose } = args

    output.log(`Hello, ${name}!`)
    return CommandResult.success()
  }
}
```

`params` is the single source of truth: it types `args`, generates `--help`, and feeds
shell completion. The `CommandTypesRegistry` declaration is what lets one command call
another with full type safety.

Output goes through `context.output`, never `console.log` — that's what allows a command to
be composed into another one and have its output captured rather than printed.

## Commands outside this repo

Point `commands.dirs` in `~/.sky/config.jsonc` at a directory and its commands are
discovered exactly like the built-ins. External commands import the public
`@skywrite/*` packages rather than the `#`-prefixed private aliases, which only resolve
inside `src/`.

## External executables

A **command** such as `day:location` runs through Sky's command system.
An **executable** such as `device-location` or `ffmpeg` is a program the operating system starts.
The `sky` launcher is itself an executable.

Import the [executable helpers](../../src/lib/sys/executable.ts) from `#lib/sys/mod.ts` in Sky or
`@skywrite/core/sys` in an extension.

| Helper | Result |
|---|---|
| `resolveExecutablePath('ffmpeg')` | The first matching absolute path, or `null` if no executable is available. Also accepts an absolute path to check. |
| `hasExecutable('ffmpeg')` | A boolean for callers that only need to check availability. |
| `runExecutable('ffmpeg', ['-version'])` | A result with `success`, `code`, `stdout` and `stderr`. Check `success` even when the process could not start. |
| `runExecutableJSON('device-location', ['--json'])` | Parsed stdout, or `null` if the process fails or the output is invalid JSON. |

Pass arguments separately.
Sky runs the executable directly without shell expansion.
When you need the exact file you checked, pass the path returned by `resolveExecutablePath` to `runExecutable`.

### How Sky builds PATH

A background service can start without a shell profile.
At startup the CLI and service use [`guessBinDirs()`](../../src/lib/sys/guessBinDirs.ts) to keep existing absolute
directories from the inherited `PATH` in order, then append the active Sky checkout's `bin` directory and common
user, package manager and system directories.
Sky skips missing directories and duplicates.
The helpers search the current `PATH` without changing it or repeating the startup scan.
Windows lookup also respects `PATHEXT`.

Sky preserves Node versions selected by nvm and pyenv shims already on `PATH`.
It never scans nvm installations or adds pyenv shims itself.
The service starts in Sky's checkout, where guessing a Node version or reading a different `.python-version`
could silently change the runtime.

Child processes inherit this search order.
An explicit child `PATH` takes precedence.
Upgrade rehearsals set `SKY_PRESERVE_PATH=1` to keep their restricted search path intact.

## The service

`src/service/` serves the web app at `http://127.0.0.1:9999/` by default.
It runs under launchd on macOS and as a systemd user service or foreground process on [Linux](INSTALL.md#headless-linux).
The browser loads the [React client](../../src/web/docs/README.md) and talks to routes in `src/service/handler/`.

It keeps document stores in memory so that queries over the notebook are instant instead of
re-walking thousands of markdown files per call. The watcher keeps those stores current as
files change on disk — from Sky, from your editor, or from a sync client. Consumers are
`ai:chat` context gathering, `markdown:sel`, and the VS Code extension's completions, which
subscribe over a websocket for live updates.

The GraphQL schema is generated from the document models: `bun run dev:schema:generate`.
Nothing works if the schema drifts from the models, so `bun run dev:schema:validate` guards
that.

The web app and notebook context for chat require the service.
File-based commands such as `sky day:todo:add` can run independently.

## Dates — never use JS `Date`

Use `PlainDate`, `PlainDateTime` and `ZonedDateTime` from `#universal/dates/nbdt/mod.ts`
exclusively. JS `Date` silently mixes local and UTC and shifts by a day at timezone
boundaries, which in a notebook keyed by date means work filed under the wrong day.

`bun run dev:lint` fails the build on `new Date()`, `.toISOString()`, and friends. When a
third-party library hands back a `Date`, convert at the boundary and never let it travel.

Which type to reach for, and the extended-hours arithmetic that makes the notebook's day
boundaries work, are in [Notebook time and NBFS](nbfs.md).

## Imports

Subpath imports, configured in `src/package.json`:

```typescript
import * as config from '#config'
import { readTextFile } from '#shared/fs/mod.ts'
import { runExecutable } from '#lib/sys/mod.ts'
import { Command, CommandResult } from '#commands/mod.ts'
```

| Alias | Resolves to |
|---|---|
| `#config` | `_shared-ts/config.ts` |
| `#shared/*` | `_shared-ts/*` |
| `#universal/*` | `_shared-ts/universal/*` |
| `#lib/*` | `lib/*` |
| `#commands/*` | `commands/*` |
| `#service/*` | `service/*` |
| `#test` | `test/mod.ts` |
| `#test/*` | `test/*` |

## Dependencies

Use the [pinned Bun version](INSTALL.md#1-install-bun) for the app in `src/` and the root `packages/*` workspace.
Add application dependencies with `bun add <package>` from `src/`.
The workspace has its own lockfile and installing it alone leaves the app's dependencies missing.

The full developer check also runs the VS Code extension's checks.
Use the Node version in [`extensions/vscode/.nvmrc`](../../extensions/vscode/.nvmrc) and install its packages with npm.
You can run these checks without installing the extension in VS Code.

From the checkout root, restore all three installs with their committed lockfiles.

```bash
(cd src && bun install --frozen-lockfile)
bun install --frozen-lockfile
(cd extensions/vscode && npm ci)
```

## Toolchain

| Tool | Purpose |
|---|---|
| [Bun](https://bun.sh) | Runtime, package manager, test runner |
| [oxfmt](https://oxc.rs) | Formatting |
| [oxlint](https://oxc.rs) | Linting (Rust, ESLint-compatible) |
| [tsc](https://www.typescriptlang.org) | Type checking (TypeScript 7, native Go binary) |

Run these commands from `src/`.

```bash
bun run dev:check        # full gate: fmt check + lint + typecheck + VS Code extension checks
bun run dev:fmt          # format
bun run dev:lint         # oxlint + banned-API and task-shape checks
bun run dev:typecheck    # tsc --noEmit
bun run dev:test:unit    # unit tests
```

Run **`bun run dev:check`** after changing code.

## Testing

Tests live beside their source in `*_test.ts` files and use `assert({ given, should, actual, expected })`.
From `src/`, run one file with `bun test path/to/file_test.ts`.
Use `bun run dev:test:unit` for the unit suite. A bare `bun test` also picks up end-to-end tests.

Run the web app's browser tests with `bun run dev:test:web:browser` and the VS Code extension tests with
`bun run dev:test:vscode`.
The [contributing guide](../../CONTRIBUTING.md#refreshing-ci-timing-baselines) covers how CI balances test runs.

## Contributing

Conventions, PR size expectations and commit format are in
[CONTRIBUTING.md](../../CONTRIBUTING.md). Project rules for AI coding agents working in this
repo are in [AGENTS.md](../../AGENTS.md).
