---
created: 2026-12-06
updated: 2026-12-06
---

# Restarts while the Mac slept

## What happened

The restart from the 2026-12-04 note fired three more times on its first afternoon, each time with the lid closed.
Beeper had not hung.
With the lid closed on battery, the Mac sleeps and wakes for 5–10 seconds about every quarter hour,
and the heartbeat runs during those wakes.
A sync that started in one wake still had a call waiting when the Mac went back to sleep.
`AbortSignal.timeout` counts the time the Mac sleeps, so at the next wake the 30 seconds had long passed.
The call read as unanswered, and Sky restarted Beeper.

One restart fell in an 8-second wake.
Beeper reopened, then exited when the lid was opened, and stayed closed.
Every run after that found it closed and recorded "not running" without an error,
so nothing was saved for a day and a half and nothing said so.

## How it was found

- `state/beeper/sync.json` had an open scan and a `lastRun.at` two days old.
  Beeper's process was gone, and `/v1/info` refused connections.
- One run's `command-start` and `command` events were 30 minutes apart, yet it logged `durationMs` 17092.
  Command timing uses `performance.now()`, which stands still while the Mac sleeps.
- `pmset -g log` placed each restart within a second of a `DarkWake` or a sleep.
  Its capability letters tell the two apart: a maintenance wake is `[CDNP]`, a full wake `[CDNVA]` (video and audio).
- loginwindow logged Beeper's exit (`appDeath`) in the second of the restart, and a second exit as the lid opened.
  There was no crash report, and the app bundle was unchanged, so no update had installed.

## What changed

- The limits count awake time: an interval checks `performance.now()` and aborts a call after 30 awake seconds.
  Bun's own timeout also counts sleep, so its `TimeoutError` now reads as a closed app (a quiet retry next run),
  not as `unresponsive`.
- Sky neither restarts nor opens Beeper unless `pmset -g systemstate` lists `Graphics`, which only a full wake has.
  Not yet observed: the `systemstate` output during a maintenance wake itself; the log's capability letters are the
  evidence.
- When the sync finds Beeper closed, Sky opens it, at most every 10 minutes.

## The front app

`open -g -j` keeps Beeper's windows hidden, but Beeper still makes itself the front app about two seconds after launch.
The app in use gets the keyboard back on the next click.
`NSRunningApplication.hide`, called from another process, returns false on this macOS, so Sky cannot hand the front
back.
