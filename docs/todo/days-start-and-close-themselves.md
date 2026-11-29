---
created: 2026-10-03
updated: 2026-11-29
---

# Days start and close by themselves

## The problem

A day in the notebook runs from the moment the person starts it until they
start the next one, past midnight when they stay up. That is the right
model for filing: a note at 00:40 belongs to the day still being lived. But
the model is spoken through two manual acts, `day:start` and `day:end`, and
for anyone who has not learned them the acts are strange. A new person who
never presses Start keeps a calendar notebook. One who presses it once is
stuck on that day until they find Start again. A day never pressed End
collects an amber "not ended" that never clears.

Starting and ending are the notebook's way of asking two questions it could
mostly answer for itself: have you slept, and is this day's record done.

The buttons moved onto the day pages on 2026-10-03 (see the day handler's
docs). That makes the acts findable. This note is the direction past them,
agreed on 2026-10-03. Automatic starts run in the service and Day Review opens on return.

## The shape of the fix

Three rungs, each its own decision.

**The day starts after time away.** When the system's date has moved past the open notebook day and the Mac has
been idle for the configured hours, the service runs `day:start` for the current date.
It uses the later of that date's midnight and the idle deadline as the effective start time.
On wake, it can record a cutoff that passed while the Mac was asleep.
The Day Review dialog can then offer the previous day when the person returns.

**A day closes itself.** The previous day stays open after the next one
starts; the person's tidying — meeting notes, imports — usually comes
after. The day's page lists what stands between it and its end: records
with no end time, calendar meetings with no notes, messages saved but not
imported, tasks still open. Each row is done or dismissed. When the list is
empty, `day:end` runs; a day left untouched for a few days closes anyway.
"Close Thursday" stays for closing early. Unfinished tasks go to Incomplete
and the summary gets written, as End does today.

**The words.** While the notebook's day and the calendar's disagree, the
sidebar names the days instead of saying Today and Tomorrow ("Thursday ·
still open", "Friday · not started"). A day waiting to be closed reads "not
closed" rather than "not ended": the day ended when the next one began.

The terminal's `day:start` and `day:end` keep working as they are.

## What it trades

Inference, and a wrong guess cannot be undone, because files never move
between days. An evening out followed by one note at 00:30 looks like a
morning. That is why nothing starts without either a long absence or the
person's answer, and why the threshold is a setting rather than a rule.
Automatic closing has to leave a closed day editable, or a sweep would
strike tasks the person still meant to tick. And the morning press is a
ritual for some; where it is missed, the button stays as an option on the
same page.

## Rulings so far

- 2026-11-29: the service starts the new day at the idle cutoff once the calendar date has advanced.
- 2026-10-02: starting a day must not end the previous one. Tidying comes
  first.
- 2026-10-03: for people new to Sky, starting and ending a day by hand is
  weird; days that start and close by themselves is the direction.
- 2026-10-03: not yet. The buttons first.
- 2026-11-05: the morning review's prompt starts the waiting day as it
  shows. Edge cases such as flights are handled as they come up.
