---
created: 2026-12-13
updated: 2026-12-31
---

# Project relationships

Resolving an existing link and choosing a project for a new activity have different rules.
Keep closed projects in the index so old links still work and an exact match to a closed project prevents a fuzzy
match to its successor.
For a new capture, `proposeRel` removes ineligible references from both resolved subjects and conversation history
before selection.
An open folder needs a named overview with no conflicting status.
An archived overview can lack a status entirely, in which case the document's default of open is misleading.

## Relevance

For each capture, the shared selector considers every eligible open project's purpose and definition of success.
Ask whether someone reviewing that project would benefit from finding the entry among its references.
Background research, alternatives, constraints and open questions can qualify even when the entry never names
the project and reports no progress.
A passing name, a common participant or earlier links alone are insufficient.

Project references have their own evidence in the same selection call as people, organizations and places.
Even when name extraction finds nothing, the selector still receives the project briefs.
Each project needs an exact eligible reference, an explanation and a verbatim passage from the visible entry or summary.
The automatic path saves the reference in `rel`.
The preview shares the relevance rules and evidence checks, and shows the explanation and passage for review.

## Historical eligibility

Build `ProjectHistory` once per evaluation and call `openProjectsAt` for each activity.
Timed transitions under Complete in day files define the intervals, including the opening minute and excluding
the closing or pause minute.
An explicit reopening begins a fresh interval.
Compare normalized times so an entry after midnight can still belong to the preceding notebook day.

A dated overview supplies a missing creation record.
When the creation time is unknown, the first full day after creation is the earliest verified activity day.
An activity with only a date requires coverage of the whole day.
Only a currently open project can have an interval with no recorded end.
A target date, archive year, edit time or `updated` stamp cannot establish when a project closed.
Keep verified earlier intervals when the last interval is uncertain.

## Read-only comparison

`sky projects:rel:preview --at "2031-03-16 14:00" --gaps` lists the local roster and history problems.
With an activity file instead, `--offline` compares saved project links against the roster locally.
Without that flag, Opus also sees the visible activity text and the eligible projects' purpose and success criteria.
The notebook has no version history for those sections, so a historical preview uses their current wording.
Conversation counts use strictly earlier days within the same opening when the local corpus is available.

This pass runs independently of name extraction.
It withholds the activity's saved links from the model and checks each proposed reference and quote against
the allowed list and source text.
A verbatim quote makes a reason reviewable but cannot establish that the model interpreted it correctly.
The preview has no write mode.
