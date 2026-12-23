---
created: 2026-09-26
updated: 2026-12-23
---

# Extensions

Extensions add commands, screens and settings to Sky.
**Only install code you trust.** An extension runs inside Sky with the same access to your notebook and accounts.
Version 1 assumes the author and user are the same person. It has no sandbox or per-extension permissions.

Install a folder from a local checkout with `sky extensions:add <folder>`.
The [extensions repository](https://github.com/skywrite/extensions) groups examples by author and slug,
including `extensions/skywrite/hubspot`.
The [implementation guide](../../../../src/lib/extensions/docs/README.md) covers the manifest, shared packages
and how Sky loads commands and screens.

## Notes

- [2026-09-26 — Security, sandboxing, networking and permissions, later](2026-09-26-security-sandboxing-and-permissions-later.md) —
  what was considered and set aside, with the sandbox rules measured on
  macOS, for the day a second author appears.
