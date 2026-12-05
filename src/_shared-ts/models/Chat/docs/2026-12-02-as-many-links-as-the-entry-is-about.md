---
created: 2026-12-02
updated: 2026-12-05
---

# As many links as the entry is about

## What was wrong

The picker was told to choose 0–2 links and to treat one link as typical.
Chats, Slack, email, meetings, notes, videos and journals shared that rule.
In a synthetic example, a chat compares Atlas and Beacon with a proposal from Widget Co.
All three could be ways to find the chat even when the picker has room for only two.

## What was rejected

- **A bigger number.**
  The instruction that one link is typical biases the pick even when there is room for more.
- **"Every entity discussed", the rule whole-day digests use.**
  It links passing references alongside the entry's subjects.
- **Opus for name-finding.**
  Higher recall during extraction did not improve the final selection enough to justify the cost of a slower model.
- **Chats only.**
  Applying the rule in the shared picker gives the same behavior across capture types.

## Why the change works

The picker is asked for the entities the owner would later look the entry up under, as many as it is really about.
Passing mentions are excluded. A narrowly focused entry can have few links, and a broader entry can link every main subject.

`countRules` in `lib/notebook/enrich/select.ts` holds the wording.
`proposeRel` in `autoRel.ts` reads every capture as a digest is read: every window, every name, projects of any
status, the whole text to the picker.
The picker applies the relevance rule above.
Long entries can cost more because selection reads the whole source.
