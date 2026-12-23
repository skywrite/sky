---
created: 2026-10-01
updated: 2026-12-23
---

# Chat Context

“Shorten the attached draft” should need only the draft.
“Revise the draft using yesterday's Atlas meeting” also needs the meeting if the conversation lacks that evidence.
With the experimental [preflight check][preflight] enabled, Sky decides whether a message needs a notebook lookup.

- [ ] **Give the check enough context.** Include attachment types, the active document, writing drafts,
  legal review and source references outside the live plan.
  Keep the [input](../../../src/_shared-ts/models/Chat/ChatContext/preflight.ts) bounded while retaining the
  proposal the person is answering, even when it falls beyond the first 400 characters of a reply.
- [ ] **Defer the first read.** [ChatSession](../../../src/_shared-ts/models/Chat/ChatSession/mod.ts) gathers the
  baseline before preflight, either at startup or when the budget first rises from zero.
  Defer gathering until a turn needs notebook context. Preserve restored sessions and allow later reads.
- [ ] **Identify missing evidence before searching.** On the
  [first turn](../../../src/commands/all/ai/context/prompts/context-sel.prompt.md) and
  [follow-ups](../../../src/commands/all/ai/context/prompts/context-evolve.prompt.md), require the query generator
  to name the missing notebook evidence. If nothing is missing, skip the search.
  Read a known external document directly when the task needs its current contents.
- [ ] **Show what this turn used.** Distinguish attachment reads, reused context and new searches in inline activity.
  In both [Chat](../../../src/web/client/chat/chatActivity.tsx) and [Context](../../../src/web/client/chat/context.tsx),
  distinguish carried queries from fresh ones even on skipped or unchanged turns.
  Keep raw GraphQL and budget adjustments available in the details.

## Evaluate each change

Use synthetic attachment edits, approvals, personal questions and mixed requests like the Atlas example.
Run the actual routing model and measure unnecessary reads, missed evidence and latency separately for first reads
and follow-ups. Compare each change with the current behavior before adjusting thresholds.

[preflight]: ../../../src/service/handler/chat/docs/README.md#ask-first-whether-a-message-needs-the-notebook-experimental
