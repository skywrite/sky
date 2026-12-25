---
created: 2026-11-23
updated: 2026-12-25
---

# The decision wizard

The wizard is how a decision is added from the Future screen.
Someone still deciding can investigate a question over several visits.
Someone recording a decision already made can reconstruct what they knew at the time.

| Piece | Where |
| --- | --- |
| The plan, the answers, the steps, the record, Sky's thinking | `src/lib/decisionWizard/` |
| The prompts | `src/commands/all/decisions/prompts/decisions-*.prompt.md` |
| Runs, routes, saving | `src/service/handler/future/wizard.ts`, `mod.ts`, `decisionCommands.ts` |
| The page | `src/web/client/future/wizard/` |

## Investigate before recommending

New open decisions carry a `guide`.
Older runs without one keep their original steps, ranking and saved answers.
Decision framing prepares the question, alternatives, possible outcomes, tradeoffs and suggested answers.
Decision research handles notebook queries, evidence gathering and routine follow-ups.
Both tasks follow the Frontier model by default, with high effort for framing and medium for research when supported.
An explicit preset or another role keeps its own effort.

After the question, options and first instinct, guided runs share one editable overview.
An older run saved at priorities, a check or the forecast opens there without rewriting its answers.
Opening an editor is local to the tab. The list and the overview use `overviewFocus` to point to the next question.
A pivotal missing fact takes precedence. It pauses advice and recording while the person keeps comparing and investigating.

Framing can identify one assumption worth checking first and explain how the answer could change the decision.
Show the remaining dependencies of shortlisted options beside the person's checks.
They are suggestions until investigated. Inserting them into `guide.questions` on load would shift existing answer indices
and make every suggestion a prerequisite for deciding.
An investigation of a suggestion keeps Sky's attribution, even when the person supplies the evidence.

Each investigation reads the current answers, recent notebook passages and relevant project documents.
Use framing to challenge a person's assumption or revisit a pivotal, disputed or revised assumption.
Keep routine follow-ups and implementation details on research.
The project index identifies candidates. Read the saved files again and match quotes to those passages before citing them.
The person can also supply an assumption and evidence directly.

Verification to-dos link to the decision name and the question’s append-only index.
That extra path segment distinguishes a request for evidence from a first step after deciding.
Completing the to-do asks the research model to check the same belief.
Day Review can also flag recent passages for linked questions during its existing scan.
A new verified quote goes on the original question, invalidates earlier advice and brings the decision back for review.
The person alone changes the status, evidence they supplied and estimates.
Neither checking off a task nor receiving a quote counts as deciding or starting the first action.

If a constraint might only affect implementation, ask what would change without it first.
Keep implementation follow-ups in the record without using them to eliminate or rank alternatives.
A fact calls for evidence. An unresolved question can stay open with a note about what would settle it.
Only predictions ask for odds. Keep the person's first estimate alongside revisions and reveal Sky's estimate afterwards.
This is separate from forecasting the outcome of each alternative.
Older unanswered questions begin with relevance. Preserve estimates that were already recorded.

Completing a check and having enough evidence to decide are separate questions.
An open check can be saved, revisited and followed by more research.
`readiness.ts` looks across the remaining alternatives for missing facts the person says could change the decision.
Those facts pause both Frontier and the guided save until the person resolves the check or revises its relevance.
Other open facts and uncertain forecasts suggest further research without requiring proof of a future event.
The wizard, the list and the server use the same rule.
Recording a decision made elsewhere remains available.

The first instinct stays in the server's run until the decision is recorded.
Keep it out of the open Markdown, chat brief and responses sent back to the wizard.
Both model requests use the explicit fields from `decisionFacts`, which also omit the provisional pick and earlier advice.
After the person weighs the alternatives, Frontier independently assesses the facts at its highest supported effort.
Changes to the framing and research assignments never affect which model makes this assessment.
Changing those facts invalidates the assessment.
Changing only the provisional pick leaves the independent assessment valid.
The server captures `beforeAssessment` when it accepts the first valid recommendation.
That snapshot survives later edits and reassessments, stays out of model inputs and appears in the completed record.
The editable `call` can change after advice, so never use it to reconstruct a missing snapshot for an older decision.
Only an eligible option can be recommended, and the person confirms the final decision.

## The plan is Sky's, the answers are the person's

`plan.ts` holds the initial analysis, the questions investigated so far and any current assessment.
`answers.ts` is what the person chose: places in the plan, or their own words.
`screens.ts` works the steps out from the two, so a step with nothing to ask is left out.
`flow.ts` determines where to resume, the next action and which answers a save or model request needs.
Use those rules for the list, the wizard and the service so returning to a decision leads to the same question.
Apply suggested answers on step entry only. A person who cleared a suggestion must find it cleared on return.
`record.ts` builds the record from the two, and both the page's preview and the server's save call it.
What is shown is what is saved; do not build the record in two places.

## Personal or Professional

A decision's category decides which side of the day its day line, its first step and its look-back to-dos go to.
Sky's pick comes from the decision model once the plan is written (`category.ts`).
It is judged on the person's own words and the plan's situation,
by the same judge that sorts day items, messages and chats.
The plan's prompt gives the framing model no rule for the category,
so the `category` it returns is only the stand-in for when the decision model cannot answer.
Guided decisions keep their original category when settled.
The older wizard and the path for recording a past decision start with Sky's suggestion.

## A decision typed in at the call in the older wizard

At "Which one?" the last choice is "Something else…": a decision that is not among the options, with a box for the
person's own "because".
Sky works it out like any added option, and it then becomes the call (`add` with `call`, in `wizard.ts`).
Sky rewords an option it is given; a decision the person has made keeps their own wording (`inOwnWords`).
A real run on a made-up notebook took a little over five minutes, which is what the page says to expect.

The reason is the person's, so it lives in the answers (`because`, by option) and is written as its own line under
the call in the decision's file.
Sky is not given the reason when it works the option out.
Its read of the option has to stay its own, for the same reason its pick is held back until the person has chosen.

An entry in `because`, even an empty one, also marks the option as typed in at the call.
Such an option was chosen before Sky worked it out, so the step that asks for the person's odds on it may be skipped,
and Sky's odds for it stay hidden until they give their own.

## The first step

Right after the call, the wizard asks for the first step: one of Sky's suggestions (`firstSteps` on each option, from
the same think), the person's own, or nothing when deciding it was the action.
Saving keeps it on the decision and puts it on today's to-dos; the decisions design note
(`src/_shared-ts/models/Decision/docs/README.md`) says how checking it off marks the decision actioned.
A plan made before first steps has no suggestions, so the step offers only the person's own words and "nothing".
Recording a decision already made asks the same after whether it still binds, with "Nothing to do now" for one that
was the whole of it or is already under way; its to-do goes on today, the day it is written down.

## The shape of the answer travels in the prompt

A provider's constrained structured output refused the plan's schema: "The compiled grammar is too large".
So the schema is printed into the prompt as JSON Schema, and the answer is read with `extractJson` and checked
against a lenient schema (`wire.ts`), which converts it into the plan the page uses.
The wire schema is plain strings and lists on purpose, with the model naming options and wants by key.
Do not move this back to `Output.object` without running the real prompts again.

## Why the thinking is functions, not commands

A command runs in-process only once the command manifest lists it, and the manifest is rebuilt per machine.
The thinking writes nothing to the notebook, so it is plain functions the Future handler calls.
Everything that does write goes through a command or the write core:

- A new decision: `decisions:create`.
- An open decision being settled: the write core's `settles`.
  `decisions:decide` asks at a terminal prompt, so it cannot be run from the page.
- A check kept as a to-do, and a to-do on each day chosen to look back: `day:items:add`.
  A look-back is a to-do and not a reminder, because a to-do has the decision's category.
  It goes to that category's to-dos, or to that category's schedule when the day is more than a week out,
  and it stays on its day once checked.
  Reminders are one list with no category, so a far-off one waits in the personal schedule,
  and a checked one is deleted.

## A run is Sky's working state

A run is one JSON file under the user data dir, `future/decisions/runs/`, never in the notebook.
Its id is an opaque job id, not a content record, so it carries no date or title.
A run outlives the page, the tab and a service restart, and unfinished runs are listed on the Decisions tab.
The thinking holds the service from reloading while it runs.
A think that a restart cut short is reported as such and can be started again.

Each tab sends the revision of the run it last read or successfully changed.
Check it under the run lock before any mutation, including save and discard.
Background results take the same lock when published. Model calls run outside it.
The revision tracks the plan, answers, step and job state. Polling and notebook bookkeeping leave it unchanged.
The browser queues writes and stops on a conflict so a stale draft remains available for comparison.
Leaving the page flushes the debounce queue. A tab keeps a recovery copy of unacknowledged edits across a reload,
excluding first instincts. A receipt identifies the exact save that produced the current revision.
Replay only at the original revision or after the specific preceding save from that tab.
A receipt for the pending edit itself means it already landed. Any other change requires explicit conflict recovery.

## The decision is in the notebook from the second step

A decision being made is written to the notebook as an open decision once the person moves past the first step.
It is rewritten when they change steps, save an edit on the overview or finish later, and settled when they save.
So it is a real record while it is worked on: listed under To Decide, pinned in every chat like any open decision,
and there for a chat's `rel:` to point to.
The first version wrote nothing until the final save, and a chat opened on the decision had no record to pin.

The run remembers the file's text as it last wrote it (`openText`).
A file that reads differently was changed by hand, and the wizard leaves it alone from then on.
The file is created through `decisions:create --no-editor`, because the person is working in the page.
A decision already made is written once, when it is saved: it was never open.

## What Sky reads

Active goals, decisions in force, open decisions, a topical search on the decision's words, and the last 14 days
read directly: each day's summary or day file, its journals, and its chat titles.
The direct read exists because the topical search missed the journal entries where the decision first came up,
which are the evidence the plan most needs.

## Saved as open, then picked up

Choosing to check something first stops the wizard there: the open decision gets a day to decide by, and the
checks become to-dos.
The run stays, and coming back lands on the call.
The answers then carry `hinge: 'checked'`: the wizard does not know how the checks came out, and the record says
the belief was set aside to check, without claiming a result.

## Talking a decision through

"Talk it through" opens a Sky chat about the decision, in a new tab.
The chat is the thread `decision-<run id>` (`thread.ts`): the id is the tie, so no thread state has to remember it.

- Each turn the chat host asks `createDecisionChat` (`chat.ts`) for the decision as it stands and sends it as
  reference data: everything in the plan and every answer so far (`brief.ts`).
  It marks what the wizard has not shown yet, and tells the chat to hold Sky's odds and pick until asked.
- Each save asks for the decision's reference, so the saved chat's `rel:` carries `decisions/<Name>`.
  A chat filed before its decision was gets the reference added when the decision is written.
- The chat cannot change the wizard. A new option goes in through "Add an option".
- A chat that was closed and filed is reopened from its file, not started again.
  The thread id is free once a chat is filed, so the button first asks whether the decision's thread is live, then
  where its chat was filed, and only then starts a new one.
  The run keeps that path (`chats/<run>.json`), which is also how the reopened chat, now under another thread id,
  is known to be the decision's.
  The first version went by the thread id alone: after the morning review filed a long conversation, the button
  opened an empty chat.

The raw notes the long think read are not replayed into the chat; it finds notes the way every chat does.

## A decision's own page

`/future/decisions/<name>` is one decision's page (`web/client/future/DecisionPage.tsx`).
Every decision has one: where it stands, its record section by section as its file holds it, the goals it weighs
on and the decisions its `rel:` names.

A decision that went through the wizard also shows how its options stand against what the person wants
(`Weighing.tsx`, counted in `tally.ts`): options across, wants down, and in each cell Helps, Costs or No effect
with one line of why.
The weighing comes from the run while one is open on the decision.
When the call is saved the run ends, so the plan and the answers are kept beside the wizard's runs
(`weighed/<name>.json`) and the page still shows what was weighed, with the call marked.

- The one-line reasons are part of the plan (`effectsWhy`), asked for since 2026-11-24.
  A plan made before then shows the marks without them.
- The page holds back what the wizard holds back.
  Sky's odds show only beside the person's own, and Sky's pick is said only once the wizard has shown it.
- The wordings Sky gave that are wider than the one kept show as the bigger questions the decision sits under.
- Continue deciding resumes the wizard, which asks for the person's answer before showing Sky's pick.
  Mark as decided records a choice already made elsewhere.
  It edits the current Markdown, preserving handwritten changes and the wizard's analysis.
  A saved wizard answer can differ from that call, so `recordedSeparately` labels it as an earlier leaning.

Day Review can suggest calls for open decisions from the last 14 days of journal entries, meetings, messages
and saved chats.
Only the person's turns count as chat evidence.
Suggestions live in local state until the person confirms or edits one.
Confirmation checks the quote against the source again and the decision against the version reviewed.
Still deciding suppresses suggestions based on the same or earlier days.

## Reviewing outcomes

The recorded expectation and earlier estimates remain available when reviewing the outcome.
A review appends a dated entry to the decision's Outcome section.
The handler checks the revision of the record the person reviewed before writing.
Elapsed time to action comes from the decision and first-step completion timestamps.
Adding an outcome never counts as taking that action.

## Notes

- 2026-11-23: on a small made-up notebook, the plan for an open decision took 650 s and for a made one 356 s;
  finding decisions in the last two weeks took 11 s at the role's normal effort.
  A real notebook with far more to read took about 14 minutes for an open decision.

## Not here yet

- Ending or retiring a decision in force from its page: no command ends one yet.
- Decisions that wait on each other.
