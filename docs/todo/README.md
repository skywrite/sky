---
created: 2026-09-06
updated: 2026-12-21
---

# Open work

One file per item: what is wrong or missing, the shape of the fix, and what it trades.
Written when the item is named, not when it is built.
When an item ships, its file goes, and the subsystem's own docs carry the story from there.

- [Browser tasks for account creation and checkout](../todos/browser-signup-and-checkout.md) — create and verify
  accounts, review purchases and recover interrupted submissions without repeating them.
- [Updating Sky without Git](automatic-updates.md) — distribute signed builds with enough source history to review
  migrations for a notebook that skipped releases.
- [Roles and agents](roles-and-agents.md) — isolated SmolVM agents, host model sharing, shared collections, and direct
  Chat/Work assignments are built; standing initiative, external Slack/email intake, scheduled browser/research tools,
  delegated external coordination, cross-project prioritization, and role learning remain before the unattended
  press-release trial.
- [The client build's retry leaves with Bun's resolver fix](bundle-retry-leaves-with-bun-fix.md) — `src/web/bundle.ts`
  retries once when a build fails only on unresolved files, around a `bun test` bug (oven-sh/bun#22941); on Bun 1.4.4
  (macOS), removing the retry passed 41/41 scan-mode runs with 0 failures, so it is ready to remove once confirmed on
  Linux CI.
- [Chat context improvements](chat-context-improvements.md) — better retrieval decisions, deferred baseline gathering,
  and clearer activity.
- [A waiting import survives a restart](import-survives-a-restart.md) — an import stopped to ask the person is re-asked
  after a restart, not failed.
