---
created: 2026-08-30
updated: 2026-11-28
---

# Voice over the web — service side

The browser sends its SDP offer to `POST /voice/:id/session`. This handler
creates one GPT-Live WebRTC session with the trusted configuration and returns
its SDP answer. The project key stays on the server; audio travels directly
between the browser and OpenAI. Sol selects tools through managed Responses
delegation, and the browser relays completed function calls to `/tools`.

The chat route supplies the owning session's tool runtime, approval policy,
file grants, and artifact hooks. Voice has no separate command allowlist; it
adds `search_notebook` and the spoken approval tools, and pages `read_file`
([browser voice](../../../../commands/lib/voice/docs/README.md#conversation-and-processing)).
Spoken approvals use the same prepared summaries as chat cards. Large and
multimodal outputs go directly to Live over the trusted server sideband;
backend continuation follows all tool outputs on that same connection.
Ending a call through `/end` aborts running tools and rejects late requests;
a running tool holds service reloads until it settles and the chat lease then
releases. New calls use new IDs. Heartbeats clean up abandoned leases.
The `/_api/audition` routes create previews with generated silent input,
no microphone access, and no notebook context or task backend.

The sideband attaches when the session is created and also carries the
service's own notes: page updates after tools and heartbeats, and the results
of research that ran in the background. Each note has an event ID starting
`sky-note-`; Live answers a rejected one with an `error` naming that ID, which
the sideband logs and skips and the browser skips. Every other error still ends
the call. Background research runs under its own stop, outside the tools that
ending a call waits for: `/end` returns at once and leaves it running, and when
it finishes after the call it is filed into the call's chat through the chat
routes' `fileBackgroundResult` (wired as `fileResult`). `stop_research` aborts a
run mid-call; `BACKGROUND_MAX_MS` cuts off one that hangs, since it holds
reloads. `/turn` receives each finished answer for the call's after-turn work.
`/continue` logs a failed continuation and answers it with a JSON message.

Every call is recorded for improving voice later, one JSON line per event, in
`<userDataDir>/logs/voice-calls.jsonl` (`callLog.ts` lists the events): what
the speaking model was told at the start and in each note, every tool Sol ran,
every round of prepared answers in full, and each finished exchange, with its
latency on Live's audio clock, what was looked up for it, and the prepared
question nearest to the one asked. An exchange that a prepared answer covered
but that was still looked up is the case to tune. Only the service passes
`logVoiceCall` (as `callLog`); routes built without it, as in tests, record
nothing.

The owning design and Live protocol invariants are in
[browser voice](../../../../commands/lib/voice/docs/README.md).
Calendar preparation, receipts, and confirmation follow the
[calendar workflow](../../../../lib/calendarScheduler/docs/README.md#chat-and-voice).

- Tool curation and the spoken-confirm gate:
  [2026-08-30 — tools and the spoken confirm](2026-08-30-tools-and-spoken-confirm.md)
