---
created: 2026-12-24
updated: 2026-12-24
---

# Waiting On

`/waiting-on` lists what other people owe the owner, so they can stop keeping track of it.
`lib/waitingOn` keeps the list, `service/handler/waitingOn` turns it into rows, and `web/client/waitingOn` is the page.
[Needs You](../../../service/handler/needsYou/docs/README.md) is its counterpart: what waits on the owner.

## One list, and every message read once

Nothing else in Sky records what somebody promised the owner, so this list is the record: `state/waiting-on/list.json`.
It also holds what the owner settled, and can't be rebuilt from the notebook.
An unreadable file is therefore an error on the page, and never replaced by an empty one.

A check gathers the last two weeks (`evidence.ts`) and leaves out every message it has read before.
What remains goes to the model in batches, oldest first, so a request is always read before its answer.
Each batch is saved when it is done, and a check that is cut off goes on from there.
When nothing is new, no model is asked.

The model returns changes, never the list, and `changes.ts` decides what they may do:

- Every step points at a message the model was shown, and its words are taken from that message.
- What the owner closed while the model was reading stays closed.
- Something asked and answered within one reading was never waited for, so it is not added.

Messages carry the time on the wall. A check reads by that clock too, even while yesterday's day is still open.

## Answers arrive elsewhere

People answer where it suits them. What was asked for in a chat often comes as a mail with a subject of its own.
Each check therefore also looks for mail from everyone who still owes something,
and reads the conversation a thing was asked in even when only the answer is recent.
Without that, the page says "hasn't sent" about something the owner already has, which costs more trust than a missed row.

Channels the owner only reads, and mail from people who owe nothing, are left out.

## The clock decides what has slipped

The model names the day: the one people agreed on (`due`), or the first day that silence counts (`check`).
`standing.ts` compares it with today, so a row moves without another reading.

- **Off Track**: a day somebody named has passed.
- **Gone Quiet**: nobody named one, and there was no word for too long. It is a guess, and kept apart for that reason.
- **On Track**: everything else, with the day it comes up again. The page promises the owner can leave it alone.

Asking again gives the person until the next working day before the row calls for attention again.

When somebody can't go on without the owner's answer, that question counts once.
If Needs You has the message, this page only points there. Otherwise it is listed here, with the way to answer it.

## The rules are the owner's

`automations/waiting-on.md` holds what belongs on the list, in words the owner can change or give to their agent.
The model gets them ahead of Sky's own instructions, and changed rules go over the whole list once.

The page puts the automation in the notebook on the first visit, and only then.
One that was renamed keeps working, one that was paused stays paused, and one that was deleted stays deleted.
Automations run one after another, so a run reads one batch and leaves the rest to the next.
Apart from the automation only the open page starts a check (`?look=1`). The sidebar's count never does.

## Asking again

A note goes through the [reply service](../../needsResponse/docs/README.md#replies-from-today), with the roles turned
around: one way to write, review and send, and one place where permissions are checked.
Nothing goes out before the owner has seen it whole, and a sent note has no Undo.

Where it goes is settled when the thing is found (`places.ts`):

- In Slack it answers the message itself, so it lands in that thread. In a direct message it is simply the next one.
- In a mail thread it goes to the address of the person who owes it. Others are often in the thread.
  When Sky can't tell which address is theirs, there is no note to send.
- Something from a meeting takes the latest conversation with that person alone.
