---
created: 2026-12-23
updated: 2026-12-25
---

# Sky Documentation

## Getting Started

- [Install Sky](INSTALL.md) on [macOS](INSTALL.md#macos) or [headless Linux](INSTALL.md#headless-linux).
- [Check dependencies](dependencies.md) to see which tools each feature needs.
- [Upgrade Sky](upgrade.md) and review changes to your notebook before applying them.

## Using Sky

- [Notebook overview](overview.md) explains how the web app, CLI and editor share your files.
- [Collections](../../src/service/handler/collections/docs/README.md) explains how to select documents, pin versions
  for review and share material with a connection or agent.
- [File layout and dates](nbfs.md) covers storage locations, day boundaries and notebook time.
- [CLI commands](commands.md) groups common tasks by what you want to do.

## Development

Start with the [architecture guide](architecture.md) for the code layout and the
[contributing guide](../../CONTRIBUTING.md) for pull requests and commit conventions.
Design notes for individual modules live in the `docs/` folders beside their code.

- [Computer use](topics/computer-use/README.md) covers browser and desktop tasks.
- [Data views](topics/data-views/README.md) proposes reusable sources, metrics, models and charts with pinned results.
- [Photos, videos, and local face recognition](../../src/lib/photos/docs/README.md) covers document media previews,
  frontmatter tagging, local ONNX face recognition, and platform support for macOS, Windows, Linux, and Intel Mac.
- [Extensions](topics/extensions/README.md) explains how to add capabilities to Sky.
- [Roles and agents](topics/roles-and-agents/README.md) explains how a role guides initiative and who grants authority.
- [Workstreams](topics/workstreams/README.md) describes how projects move from an objective to a result.
- [Open work](todo/README.md) lists proposed changes and their tradeoffs.
