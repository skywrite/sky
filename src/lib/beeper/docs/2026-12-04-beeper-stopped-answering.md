---
created: 2026-12-04
updated: 2026-12-04
---

# Beeper stopped answering, and every sync stalled behind it

## What happened

Beeper Desktop stayed open and kept answering `/v1/info` and requests for other chats.
It never answered `GET /v1/chats/<id>/messages` for one chat.
The client set no time limit, so Bun's fetch waited for its own: 360 seconds in Bun 1.4.4,
ending in `TimeoutError: The operation timed out.`
`request()` read any failed fetch as `BEEPER_NOT_RUNNING`, so the command returned success with `{ unavailable }`.

The run died before its end-of-run save, so the scan it had started stayed open.
Each later run resumed that window, reached the same chat, and stalled again.
Chats with newer activity fell outside the window's `lastActivityBefore`, which delayed later captures.
The heartbeat records an unavailable Beeper without an error, so nothing flagged it.
The only sign was `beeper:inbox:sync` taking six minutes a run in the service log.

## How it was found

- Repeated sync runs took approximately the full fetch timeout.
- In `state/beeper/sync.json`, `lastRun.at` stopped just before the jump, and the open `scan` started at it.
- Beeper's own log, `~/Library/Application Support/BeeperTexts/logs/desktop-api/desktop-api-*.log`,
  lists each request it receives.
  The last line of every run was the same chat's messages request.
- `nettop` showed the connection to `127.0.0.1:23373` idle after that request.
  `sample` showed every thread of the process idle: no stuck file read, no child process.
- A dry run printed "Beeper Desktop is not running on this Mac" after the timeout, even while `/v1/info` answered.
- A local TCP server that accepts and never answers reproduced Bun's limit: `fetch` failed after exactly 360 s.

## What changed

- Each call gives up after 30 seconds and fails as `unresponsive`, apart from `unavailable`.
  Downloads wait on the network, so they get two minutes.
- On `unresponsive`, the sync restarts Beeper Desktop and runs again once.
  The README's "When Beeper stops answering" has the limits that keep a restart from becoming a loop.

## What the first run showed

After the restart, the stalled request answered and the open scan finished.
The next run captured activity from after the previous scan window.

Beeper can bring itself to the front after launch even with `open -g`.
The macOS WindowServer log identifies Beeper's own `SetFrontProcessWithInfo` request.
Someone typing at that moment could have typed into Beeper.

## Considered, not built

- Skip a chat that does not answer, note it, and retry it on the next run while the rest of the scan finishes.
  That would keep one broken chat from blocking the others even when a restart does not help.
  The restart was built first.
- Keep the front where it was: launch Beeper hidden (`open -j`), give the front back to the app that had it,
  or restart only after a minute without keyboard or mouse input.
  None of these has been tried against the live app yet.
