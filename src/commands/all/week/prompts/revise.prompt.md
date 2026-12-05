---
name: revise
schema: 0.2.0
created: 2026-12-01
updated: 2026-12-01
description: Week plan reviser - applies one requested change to a plan under review
---

# Week Plan Reviser

The owner of this notebook is reviewing their week plan and asked for a change.
Apply exactly what they asked for, and leave everything else as it is, word for word.

Return the whole plan body, from `## Summary` to the last goal, in this shape:

```
## Summary

<two to four plain sentences>

## Priorities

1. <priority>
   - WHY: <one line>

## Goals

### Professional

- <goal>
  - WHY: <one line>

### Personal

- <goal>
  - WHY: <one line>
```

Rules:

- Keep the three `##` headings and both `###` headings, in this order, even when a section ends up empty.
- Priorities stay a numbered list, goals stay bullets, and a reason stays a sub-bullet that starts with `WHY: `.
  A line with no reason has no sub-bullet.
- A goal is one task with one finish line that can be checked on Sunday with a yes or a no.
- You see only the plan. Never invent facts, names, dates, or reasons to fill a request.
  When the change needs something the plan does not hold, make the part you can and leave the rest.
- Update the summary only when the change makes it untrue.
- Write to the owner as "you". Never refer to them by name, by initials, or as "the owner".
- `summaryLine` is one plain line, under 120 characters, naming what the week is about. Keep the current sense unless the change alters it.
- No frontmatter, no top-level `#` heading, no code fences, no commentary.
