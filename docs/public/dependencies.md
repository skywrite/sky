---
created: 2026-08-11
updated: 2027-01-01
---

# Dependencies

What Sky needs installed, and what breaks if it isn't there.

Sky runs from a git clone and uses programs installed on the machine.
Some features need additional tools.

## Required

Setup instructions are in [INSTALL.md](INSTALL.md).

| Requirement | Why | Check |
|---|---|---|
| macOS or Linux | Desktop integrations on macOS, [headless operation](INSTALL.md#headless-linux) on Linux | `uname` → `Darwin` or `Linux` |
| [Bun](https://bun.sh) 1.5.0 | Runtime, package manager, test runner | `bun --version` |
| git | Cloning and updating the repo. On macOS it arrives with Apple's Command Line Tools; [INSTALL.md step 2](INSTALL.md#2-install-git) walks through the install dialog | `xcode-select -p` on macOS, then `git --version` |

AI features such as journaling questions, `ai:chat` and summaries need a provider key.
See [step 6](INSTALL.md#6-prepare-the-ai-connections).
On a desktop, set `EDITOR` or `VISUAL` for commands that open files.
Headless mode skips automatic editor launches.

## Optional — install yourself

None of these ship with macOS. Each is needed by specific commands, listed below.
If you never run those commands, you never need the tool.

The CLI and background service check their inherited `PATH` first, then
[common installation directories](architecture.md#how-sky-builds-path) such as `~/.local/bin`.
For tools such as `device-location` and `gui-prompt`, this lets the service find a local install even when
launchd skips your shell profile.
If you create a new bin directory while the service is running, restart the service so it picks up the directory.

| Tool | Needed by | Install |
|---|---|---|
| **ffmpeg** (with ffprobe) | `audio:transcript:create` for new audio and video recordings, plus web app video poster frames, duration/QuickTime capture metadata, multi-frame keyframe and short-clip audio extraction for video descriptions, and `moment:new --from-media` | `brew install ffmpeg` (`apt install ffmpeg` on Linux, `winget install Gyan.FFmpeg` on Windows) |
| **pandoc** | `summary:doc` on `.pptx` and `.keynote` files | `brew install pandoc` |
| **agent-slack** | [Slack](#slack) session recovery, drafts and CLI exports | [stablyai/agent-slack](https://github.com/stablyai/agent-slack) |
| **device-location** | `day:location` and the location lookup inside `day:start` | [skywrite/DeviceLocation](https://github.com/skywrite/DeviceLocation) |
| **gui-prompt** | the dialog in `util:desktop:rename` | [skywrite/gui-prompt](https://github.com/skywrite/gui-prompt) |
| **librsvg** | `google:agent` background art | `brew install librsvg` |
| A Chromium-family browser | `browser:task` and `google:*` browser automation | Brave, Chrome, Chromium, or Edge in `/Applications`, or Playwright's bundled Chromium (`bunx --no-install playwright install chromium` from `src/`; add `--with-deps` on Linux) |
| VS Code's `code` CLI | the review step of `person:move:bulk` | VS Code → *Shell Command: Install 'code' in PATH* |
| Editor | the VS Code extension's *Open with Editor* command | The command expects `/Applications/Editor.app` on macOS |

### Slack

`slack:unread` and `slack:api:*` read a Slack user token from `SLACK_USER_TOKEN` or `--token`.
These commands talk to the Slack API directly.

`slack:auth`, `slack:draft:*` and `slack:cli:export` use `agent-slack`.
On macOS, `sky init` can detect its default workspace and save it as `slack.workspace`.
Run `sky slack:auth --check` to check the session without prompting.
If access needs restoring, `sky slack:auth` tries the saved session first.
Importing fresh credentials requires a signed-in Slack tab in Brave.
See [Slack commands](../../src/commands/all/slack/README.md) for details.

### Other tools

Sky uses **ffprobe** to inspect each new recording before transcription.
It uses **ffmpeg** to extract audio from video and convert CAF audio. Homebrew installs both together.

**device-location** exists because macOS puts Core Location behind an entitlement
only a signed app bundle can request, so a plain CLI cannot ask for coordinates.
Without it, `--mobile` still works — that path gets a fix from your phone over a
QR code and needs nothing installed.

**gui-prompt** is a native dialog that asks a question and prints the answer for `util:desktop:rename`.
Its `install.sh` compiles Swift source with `swiftc`, so you need Apple's Command Line Tools at install time.
The executable itself needs only macOS.

**librsvg** is the preferred SVG renderer but not the only one. If it is missing,
`google:agent` falls back to a Chromium-family browser, then to `qlmanage`, and
only fails if all three are absent.

### Failure behavior

Most features name the missing tool and explain how to install it.
These cases can be harder to diagnose.

- `day:start` continues if it cannot record a location. Run `sky day:location` to try again and see any error.
- `person:move:bulk` discards the result of its `code` call, so a missing `code`
  CLI means the review step silently does nothing.
- The VS Code *Open with Editor* command fails opaquely when Editor is absent.

## Bundled with macOS

The commands below use Mac-specific tools and may be unavailable on Linux.
Listed so a port has a checklist rather than a surprise.

| Tool | Used for |
|---|---|
| `open` | opening attachment folders, OAuth and QR flows |
| `sips` | converting HEIC/HEIF images to PNG/JPEG for AI vision and thumbnail fallback |
| `textutil` | reading `.docx`, `.doc`, `.rtf`, `.odt`, `.pages` in `summary:doc` |
| `launchctl` | the background service (`services`) |
| `qlmanage` | last-resort SVG rasterizer |
| `ioreg` | idle detection |
| `ps` | recovering a wedged automation browser |
| `trash` | the Trash button in `util:desktop:rename` (macOS 15 and later) |

For cross-platform notes on local ONNX face recognition, file manager reveal, HEIC thumbnails, and Intel Mac support,
see [Photos, videos, and local face recognition](../../src/lib/photos/docs/README.md).
