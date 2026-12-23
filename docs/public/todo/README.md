---
created: 2026-09-06
updated: 2026-12-23
---

# Open Work

Keep one file per open item. Describe the remaining work, the tradeoffs and how to tell when it's done.
When it ships, remove the entry and its file. Keep lasting design decisions with the relevant subsystem.

- [Browser signup and checkout](browser-signup-and-checkout.md) — verify accounts and orders after a restart
  without submitting twice.
- [Standalone distribution](standalone-distribution.md) — install and update Sky without Git while preserving
  the source history needed for notebook migrations.
- [Assignments from Slack and email](roles-and-agents.md) — follow a request through research, contributor replies
  and final review, then test what the agent learns on a second assignment.
- [Remove the bundle retry](bundle-retry-leaves-with-bun-fix.md) — verify the web build on Linux without the
  workaround for Bun's resolver.
- [Chat context](chat-context-improvements.md) — skip unnecessary notebook reads and show what each turn used.
- [Resume a waiting import](import-survives-a-restart.md) — restore the unanswered question after a service restart.
