---
created: 2026-10-01
updated: 2026-12-23
---

# Chat context improvements

Ideas to revisit for reducing unnecessary notebook work during attachment edits and conversation follow-ups.
The current design lives in the
[chat host's notes](../../../src/service/handler/chat/docs/README.md#ask-first-whether-a-message-needs-the-notebook-experimental).

- [ ] Give Jev better input while keeping the decision input bounded.
  *Shipped:* `PreflightState.task` passes bounded live-plan state (`title`, `outcome`, `status`, `note`, `nextSteps`,
  `resources`), preflight distinguishes local files/attachments and service tools from missing notebook records, and web
  uploads append attachment filenames into the user message text.
  *Still open:* pass structured attachment types, the active document, writing drafts, legal review, and non-plan source
  references to `ChatSession.preflightOf()`, and retain the proposal the user is answering instead of clipping turn
  excerpts at the first 400 characters (`TURN_CHARS = 400`).
- [ ] Require the query generator to identify missing notebook evidence before producing new queries.
  Editing supplied content or working on a known external document should allow no additional notebook lookup; read that
  document directly when its current contents are needed.
- [ ] Defer baseline gathering until the preflight decides a first notebook reading is needed.
  Open sessions still seed the baseline eagerly at startup, and reopening from budget 0 still seeds before preflight.
  Preserve restoration and the ability to gather later.
- [ ] Distinguish using attachments, reusing existing context, and running new searches in chat activity, keeping raw
  GraphQL and token-budget adjustments available in details.
  *Shipped:* `timelineOf()` and the Context panel now separate entry kinds (`seed`, `grew`, `same`, `closed`, `skipped`,
  `failed`), show new-search counts and context budget adjustments, and display transient inline states when reading
  attached files or skipping the notebook.
  *Still open:* stop carried-forward queries from looking like fresh searches in `ChatActivity` and the Context panel
  (including on unchanged and skipped turns), and surface attachment use, context reuse, new searches, and
  budget-adjustment details in inline chat activity.
- [ ] Evaluate routing with synthetic attachment edits, approvals, new personal questions, and mixed requests such as
  revising an Atlas draft using a newly requested meeting.
  Measure unnecessary reads, missed evidence, and response latency separately for first readings and follow-ups.
  Mocked probabilities test wiring, not the model's judgment.

These changes trade retrieval cost against missing evidence and conversation continuity.
Evaluate them individually before combining them or raising thresholds further.
