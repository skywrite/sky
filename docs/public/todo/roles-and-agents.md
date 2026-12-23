---
created: 2026-11-04
updated: 2026-12-23
status: proposed
---

# Assignments from Slack and Email

> Please have the Atlas press release ready for review by Friday.

A request like this in Slack should become one assignment.
The agent should verify claims, obtain missing quotes and bring a sourced draft to the owner on time,
without anyone having to chase it.

Use the existing [agent setup](../../../src/lib/agents/docs/README.md) and
[role brief](../topics/roles-and-agents/README.md).
Heartbeat can propose work from standing duties and shared material.
Projects prioritizes accepted agent assignments, searches their authorized sources and resumes interrupted drafts.
The missing connection is between an external conversation and the work the agent takes responsibility for.

## Accept the right requests

- [ ] Start with one Slack channel and named requesters. Let the owner specify which requests the agent may accept,
  which sources it may use and when to ask about ambiguous scope or conflicting deadlines.
- [ ] Turn [captured messages](../../../src/lib/agents/broker/delivery.ts) into assignments with a project, deadline,
  next action and links to the original conversation. Keep the provider's account, thread and message identifiers.
  A correction should update the existing assignment. A second request in the same thread can start separate work.
- [ ] Report missed messages, incomplete capture and disconnected accounts. Recover outstanding work after several
  days offline. A quiet channel and a failed poll should look different to the owner.
- [ ] Apply the same rules to email once Slack passes the trial.

## Verify a claim

- [ ] Extend [assignment research](../../../src/lib/workstreams/assignmentLoop.ts) beyond linked project references
  and shared documents. Let scheduled assignments search permitted notebook records and check an approved website.
  Return the source, finding and any uncertainty to the assignment.
- [ ] Before each action, recheck the assignment, account, grants, remaining effort and pause state.
  If sign-in needs help, preserve the session and tell the owner what will unblock the work.

## Ask a contributor and follow up

- [ ] Draft a request for a missing quote in [Outbox](../../../src/lib/outbox/docs/README.md).
  Let the owner delegate routine questions and updates for this assignment in a specific thread.
  Keep the agent's identity, destination and revocation controls visible.
  A report grant or approval of the final wording cannot authorize the question.
- [ ] Track who owes a reply, when to follow up and when to escalate a deadline risk.
  Keep working on independent tasks. Attach the answer to the right assignment and revise the draft.
  Stay quiet when nothing has changed and no follow-up is due.
- [ ] Record each intended send before dispatch. After an interruption, check the provider for delivery evidence.
  If the result is uncertain, ask for review before another attempt.
  Preserve the link from the request through sources, decisions, approved revision and delivery receipts.
  Require separate evidence for publication.

## Learn across assignments

- [ ] Compare each release with the brief. Record delays, corrections and owner interventions.
  Let the owner inspect, correct or retire a proposed lesson and decide whether it applies beyond the assignment.
- [ ] Try the lesson on a later release and check whether it helped.
  Keep facts, quotations and decisions specific to each project.
  See [memory evaluation](../../../src/_shared-ts/models/Memory/docs/README.md#evaluation-sky-aimemoryevaluate).

## First trial in SmolVM

Use one persistent guest with dedicated test accounts and a shared launch brief.
Keep its notebook path, [project state](../../../src/lib/workstreams/storagePaths.ts) and grants across restarts.

1. **Establish a baseline.** Assign a release in Chat, close the conversation and check that Projects produces
   a sourced draft, flags a missing fact and revisits the work when the brief changes.
2. **Test intake.** Send one request alongside unrelated chatter and repeat the scan.
   Expect one assignment with the correct deadline and next action. Correct the deadline in the same thread.
3. **Test follow-up.** Omit a quote, authorize a routine question and restart the guest while it waits.
   Reply later in the same thread. Expect one question, one revised draft and a progress update.
4. **Test authority and recovery.** Change a claim after approval and verify the revised text needs fresh review.
   Interrupt a send and revoke a pending grant. Check for duplicate or unauthorized messages.
5. **Repeat with another release.** Compare reminders, corrections and interventions.
   Verify that useful feedback carries over and launch facts stay separate.

For a routine release, the owner should need only one final review.
If the deadline or evidence is at risk, the agent should raise the specific decision early enough to act.

## Separate follow-ups

The trial can use a single assignment. Two broader scheduling questions can be tested independently.

- How should an agent manage its own goals, reminders and standalone to-dos?
  Keep a project activity linked to Today so either view can complete the same commitment.
- Which interrupted project runs outside the assignment queue can safely resume?
  The [runner](../../../src/lib/workstreams/runner.ts) currently asks for review when it cannot confirm the result.
