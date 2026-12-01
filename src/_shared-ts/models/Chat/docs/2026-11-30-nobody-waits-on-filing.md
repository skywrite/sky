---
created: 2026-11-30
updated: 2026-11-30
---

# Nobody waits on filing

## What was wrong

On 2026-11-28 a change meant to make voice calls faster moved a chat's tag pick and every capture's rel pick onto
Sol's Ultrafast tier at low effort.
A voice call ends by saving a chat, so the save's steps were counted as part of the call.
But that save is the one every chat uses, and the rel pick is the one every capture uses.
Slack, email, meetings, notes, videos and recaps moved with it.

The tier costs six times Sol's standard price and buys speed.
Tags and rel are written once, after the conversation has ended, and read for years.
The owner had asked for neither the tier nor the low effort outside voice.

## What was measured

Twenty-eight saved chats, fourteen of them tagged by hand before automatic tagging existed, were run read-only
through each model at the effort its profile sets.
The tag pick read the whole chat against every tag in the notebook.
For rel, every model picked from the same extracted names, with today's limit of two.

| Model (effort)                     | Hand tags matched | Hand rel found | Same rel on a second run | One tag pick  |
| ---------------------------------- | ----------------- | -------------- | ------------------------ | ------------- |
| Opus 5.5 (xhigh)                   | 60%               | 59%            | 100%                     | 7 s, 12¢      |
| Gemini 4 Neon (xhigh)              | 60%               | 54%            | one run only             | 231 s, 44¢    |
| Sonnet 5.5 (high)                  | 57%               | 62%            | 82%                      | 3 s, 5¢       |
| Sol 6.2, standard tier (high)      | 55%               | 59%            | 96%                      | 9 s           |
| Sol 6.1, standard tier (high)      | 50%               | 59%            | 96%                      | 17 s, 4¢      |
| Haiku 5.5 (low)                    | 47%               | 38%            | 82%                      | 2 s, under 1¢ |
| Sol 6.1 Ultrafast (low), as it ran | 51%               | 59%            | 96%                      | 1–2 s         |

Fourteen hand-tagged chats is a small set: a ten-point gap in the first column is two or three tags.
Opus, Neon and Sonnet are level on accuracy.
Steadiness, time and cost are what separate them.

A trial prompt graded each tag as a main subject, a secondary one or a passing mention.
Run twice, Opus kept the same main tags on 75% of chats and the same full set on 50%.
Sonnet kept its full set on 14%, Neon on 29%.
Only the low-effort Sol run was steadier (96% and 61%), and it was no more accurate.

Effort did not move accuracy.
Neon matched the same share of hand tags at low and at xhigh.
It moved steadiness on the main tags, from 57% to 79%, and the cost of a pick, from 7¢ to 44¢.

One rel pick cost 2.4¢ on Opus and 3.7¢ on the Ultrafast tier, which was no faster on a prompt that small.

## What was rejected

- **Gemini 4 Neon at xhigh.**
  It matched Opus's picks at four minutes and four times the cost.
  The save waits on the tag pick with a 60-second limit, so most of its picks would have been cut off.
- **Following the reasoning role.**
  Filing would move whenever that role is repointed, and a model that takes minutes a pick times out without a
  word, leaving the chat untagged.
  `OPUS` names the profile instead.
- **Sonnet 5.5.**
  It is quick and cheap, but its secondary tags changed between runs on 86% of chats.
- **Haiku 5.5 for the pick.**
  It found the fewest hand tags and the fewest hand rel, and it picks too many.
- **Opus for the name-finding step before the rel pick.**
  Its instruction asks for "the one to three subjects" the text is "fundamentally about".
  Opus obeys it: 2.5 names a chat where the fast role offered 6.5, and none at all for three chats.
  The picker then saw 62% of the hand rel instead of 75%, and found less.
  Extraction stays on the fast role until that instruction asks for every name discussed.

## Why the change works

`OPUS` in `ai/models.ts` is the Opus 5.5 profile at its own effort.
A chat's tag pick (`CHAT_ENRICH.role`) and the rel pick (`autoRel.ts`) use it.
It ties for the most accurate tag pick, repeats its rel pick on every chat, and costs less a rel pick than the
tier it replaces.

Three of the save's steps still run on the Ultrafast tier: references to dated records, memory updates and
people-profile updates.
They were not measured here.

The model is not what limits either pick.
A chat can only be given a tag another chat already carries, the tag pick reads a clipped transcript, and rel
keeps two of the names extraction offers.
Every model found the same share of hand rel for that reason.

The measurement scripts read real chats and stay in the session scratchpad, not the repo.
