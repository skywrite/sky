---
created: 2026-12-24
updated: 2026-12-30
---

# Needs You

`/needs-you` lists what only the owner can settle: replies, decisions, approvals, questions and promises.
This folder gathers the rows; `web/client/needsYou/` is the page.
Its count sits under Today in the sidebar, and in the sheet behind the day's date on a phone.
[Waiting On](../../../../lib/waitingOn/docs/README.md) is its counterpart: what others owe the owner.

Agent requests stay visible above the folded list.
**Waiting on You** comes first for work blocked on the owner, including
[code reviews awaiting approval](../../../../lib/agents/docs/README.md#requesting-an-owner-review), followed by urgent items.
**From Agents** holds the remaining requests and questions the agent can keep working through.
The category describes the owner's decision. Questions ask for facts, decisions ask for a choice and problems need help.
Approvals come from the system that controls the action. Improvements are proposed code changes.
These labels never select an action or confer authority.
When maintenance and Work refer to the same open question, Work provides its wording and the only row.
When the agent withdraws it, the matching maintenance alert must not recreate the row.
Independent requests stay visible, including other questions on the same work.
An unavailable assignment leaves the host's maintenance alert visible.
The agent’s **Needs You** tab leads with interactive work in **Ready for Review**.
A preview can show the title, item count and first linked photo without running the agent’s code.
The same registration’s approvals, questions, problems and improvements each have their own section.
Both views open the same controls and use the same revision to settle each request.

**Blocked**, **Continuing** and **Finished** describe the work behind a request, independently of its deadline.
An approval holds the specific action. If a to-do names that approval and another step is ready, the batch can continue.
A finished draft still needs review. None of these states grants approval or describes the agent’s other assignments.

**Request History** reads recent decisions on demand from Work, the owner’s code reviews, Activity, Software and Money.
The guest sends bounded summaries of recorded changes and answers without including the full conversation or draft.
A missing row or unavailable guest cannot settle a request. **Set Aside** keeps deferred requests separate and reversible.

The parent keeps the last verified assignment summaries in `state/agent-requests/` for each registration.
A timeout or restart can reuse those summaries. A successful response replaces them, including an empty result.
An invitation keeps its own revision across progress updates. Actions still require current details from the source.
A question with an explicit, matching [app target](../../../../lib/agents/docs/README.md#reviews-in-apps)
opens that screen directly from either list. Details still opens the original request.
An app’s presence alone cannot settle a question or replace an approval.

## Where Requests Are Settled

Each source keeps its own records and its own way to settle them.
A reply goes through [Needs Response](../../../../lib/needsResponse/docs/README.md), a decision through Future,
an agent's draft through that agent.
So settling something here or on its own page is the same act, and the page can't fall out of step with the rest of Sky.

`state/needs-you/` holds only what no source knows:

- `readings.json`: what a model made of each request, kept until the request's words change.
- `promises.json`: the promises found in the daily summaries, kept until a summary changes.
- `aside.json`: what the owner took off the page and why.
  Each entry carries the version of everything the row stood for, so new words bring it back early.

One source out of reach leaves the rest of the page standing, and the page names what it could not read.

## Needs Response stays as it is

Today's card lists every message that expects a reply.
Needs You leaves out the ones that ask nothing of the owner, and counts them at its foot with a way to put each back.
Clearing a message in either place clears it in both. Putting it off until tomorrow only affects this page.

Only the open page asks Sky to go through the conversations again (`?look=1`).
The sidebar shows its count on nearly every page, and a check from there made Today's card change at other moments than
its own.

## What a model does

The `needs-you` task turns each request into one sentence: who wants what, by when, and the two answers it comes down to.
A request is read once per version, and stays off the page until then so nobody sees it half read.
When no model can read it, the message's own words stand in for the sentence.
Raise `RULES` in `readings.ts` when the instructions change, so requests already read are read again.

People ask twice: a reminder in the thread, a second person beneath it, the same words sent again elsewhere.
Messages from one conversation or one person are read side by side, and the model gives a repeated ask the sentence it
already has. Messages with one sentence, from the same thread or the same sender, are one row.
Its newest message gets the reply, and settling the row in any way settles all of them.
Two different asks must therefore never share a sentence, and the instructions say so.

`{from}` marks the sender's place, so a name on the page is always the one Sky knows.

Promises come only from the **Commitments Made** of the last two weeks of daily summaries.
Anything a later day shows as done is left out, and so is anything unclear: a wrong reminder costs more trust than a
missing one.
There is no form for adding a promise. **Tell Sky** opens a chat instead.

## What can't wait

A row is urgent when it is due today, or was due in the last two days.
A message Today marks as time-sensitive counts for the day it came in and the day after.
The mark itself stays for as long as the message does, so by itself it would call week-old messages urgent.

Deadlines follow `daytime()`: a day left open past midnight is today until 04:00, then the calendar's day takes over.
The notebook's own clock runs on until a day is started, and would call this morning's deadlines tomorrow's.
Recording a decision uses the day Future counts as today, because Future refuses a later one.

## What the page may say

"Nothing needs you" is a promise, so the page makes it only after a complete look.
It says so when a source failed, when Sky is still reading or looking after a longer break, when no account is connected,
and when no day has been started yet.

A row opens its work in a dialog at its own address, and what was settled on this visit stays where it stood.
