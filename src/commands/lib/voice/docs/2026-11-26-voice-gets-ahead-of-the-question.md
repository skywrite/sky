---
created: 2026-11-26
updated: 2026-11-26
---

# Voice gets ahead of the question

## The question

With answers from the page down to about a second, the slow moments left were lookups (6 to 9 s) and
research (20 to 47 s). The idea on the table was to have five to ten agents research adjacent questions in
the background, so answers would be ready before they were asked. What was built instead, and why.

## What was built

- **Ready answers** (`service/handler/voice/followUps.ts`). After each answer, two short model calls on
  Sol at low effort: one guesses up to three likely next questions from the page and the last exchange,
  the other answers them from read-only notebook searches and short reads run in between. Sol gets the
  answers as evidence; Live gets one silent "Ready if asked" note and may answer from it when the user
  asks one of those questions. A call gets eight rounds. The calls are tagged `voice:followups` in the
  usage meter.
- **The trigger.** Live has no end-of-answer event. The browser already samples Sky's audio level, so Sky
  going quiet with nothing pending, and staying quiet for 1.2 s, counts as a finished answer and is
  reported to `/voice/:id/turn`. A pause mid-answer resets the wait.
- **Likely reads at the start.** Sol's snapshot now carries the latest meetings (the newest three with the
  start of their notes) and the week's journal entries, and this week's inbox senders and subjects arrive
  as a note once the call is connected, so a slow Gmail read never delays the hello.
- **One thing worth knowing.** The most pressing message still worth a reply is said once, right after the
  hello. The greeting stayed bare on purpose until the owner asked for this; one sentence is the limit.
- **Research that outlives the call** and a `stop_research` tool for stopping it mid-call (below).
- **A clock for Sol** (`current_time`) and **the search index built at start-up**, so the first lookup
  after a restart does not pay the full build.

## Rejected

- **Five to ten research agents per question.** Research is the slow, expensive path: each run is a full
  agent with its own reads. Most of the answers would never be asked for, and the cost would grow with
  every question. The speaking model can also take little: a mid-call note holds at most 500 tokens, and
  more context makes it invent more. Cheap lookups around the last answer serve the same moment.
- **Researching likely topics when the call starts.** The page already answers the common questions with no
  model call; guessing topics spends tokens on things never raised.
- **Listening for answers on the server's own connection** to Live instead of the browser's audio. The SDK
  types allow it, but whether transcripts reach that connection is unverified, while the browser's audio
  edge is already proven by the speaking indicator.

## Saying a message aloud

The heads-up can be overheard: a call may happen anywhere. An email gives only its subject, and a chat
message only who sent it and where; the message text stays on the page, where Sky answers from it if asked.

## Filing research after the call: the traps

Research used to stop when the call ended. Letting it finish and land in the chat ran into the chat
lease's lifecycle, each trap with a real cost:

- **Late writes revive closed chats.** The lease's `record` and `persist` kept working after it closed. A
  late snapshot would rewrite the autosave of a chat already saved and closed, so it came back after a
  restart, or overwrite a rewound thread with the old turns. Both are now no-ops once the lease has closed,
  and one filer (`fileBackgroundResult`) writes instead, looking the chat up by id.
- **Holding the chat during the handoff loses the transcript.** The browser posts its final transcript
  right after the call ends; a chat held busy at that moment refuses it, and the spoken transcript is never
  saved. The filer waits for the handoff first, for up to 30 seconds so a page that never hands off cannot
  hold it forever.
- **A context message added now breaks a save.** Appending the findings to the model history at once leaves
  a trailing user message, and a Save & close before the next turn would then save no provider history at
  all. The findings are queued instead (`ChatSession.queueContext`), kept in recovery, and delivered ahead
  of the person's next message.
- **No lone assistant message.** Turns must alternate, so the findings never become a turn of their own.
- **A typed turn ended every open run.** Its end swept all runs still open to "success", which had been
  safe while no run outlived its turn. Research left running by a call now does, so a turn ends only its own
  runs (on the page too), and the research's late output lines still reach its card.
- **A hang-up in the first second lost the chat.** The call's chat was looked up after the second the turn
  waits for a quick failure, and ending the call forgets it; it is now noted when the run starts.

Building the search index at start-up has its own trap: one hand-edited date that does not parse made the
build, and with it the service's boot, fail. The build is now allowed to fail (the first search builds the
index instead), and a record whose date does not parse is listed undated.

A run that outlives its call holds service reloads while it runs, so it is cut off after five minutes.

## A regression the page caused

Giving Live a page made answering from it the default, and the rewrite of its delegation rules swapped "private
context" for "facts beyond the page". Asked for a good memory about a family member the page did not mention,
Live then made up a story and said it had no memories, where it used to hand the question off and search. The
private-context rule is back, questions about the user's own life are handed off even when asked as a favor or
a story, and Live may not say it does not know something about the user without asking. Tested on a live call:
both requests searched the notebook and answered from a journal entry, while page questions stayed at about a
second.

