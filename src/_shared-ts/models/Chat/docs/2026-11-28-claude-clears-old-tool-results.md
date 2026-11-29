---
created: 2026-11-28
updated: 2026-11-28
---

# Claude clears old tool results itself

2026-11-28. The ask: let Claude clear old tool results itself, as the
[2026-11-22 note](2026-11-22-a-full-chat-is-compacted-once.md) left open.

## Why Claude, and not only Sky

Sky's compaction edits the request it sends: older tool results become excerpts.
On the models with preserved thinking (Fable 5.2 and 5.1, Opus 5.5, Sonnet 5.5, Haiku 5.5), a change to an earlier
turn makes the model's reasoning from every later turn unusable, so the reply after a compaction works without it.
Claude's own clearing happens on Anthropic's side after the request arrives, and never invalidates that reasoning
([context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing)).

## What changed

`ChatEngine` asks Claude for `clear_tool_uses_20250919` on every chat request, when the model's window is known:

- **Trigger: 70% of the window.**
  Sky compacts at about 82% (`requestBudget.ts`), so Claude clears old tool results first, and Sky's compaction is
  left for the notebook documents.
- **Keep the newest 20 tool results** on a window of 500,000 tokens or more, and 10 on a smaller one.
- **Clear at least 15% of the window**, or nothing.
  Clearing breaks the cache from the first cleared result on, so a clearing that frees little is not worth it.
  A chat whose size is mostly notebook documents is then left to Sky's compaction.
- Tool calls stay visible; only their results are cleared, so Claude can call a tool again for what it needs.

Claude counts the cleared request: `withAnthropicTokenCount` sends the same `context_management` with the token
count, and the count comes back as the request will be read.
Without it, Sky would measure the uncleared conversation against its own limit and compact anyway.

Claude reports what it cleared with each response, as the number of tool results cleared from that request.
The same results stay cleared on every later request, so the number only grows.
The engine keeps the largest number seen in the working context, which a snapshot saves, and reports the difference
as a compaction: the conversation shows the same line as for Sky's own, `compacted to make room · cleared 8 older
tool results`.
A restart therefore does not report the same clearing again.

## What was rejected

- **Claude's compaction (`compact_20260112`).** It replaces the conversation with a summary; the chat keeps the
  person's words and the replies whole.
- **Clearing at Sky's own limit.** Both would then act on the same request, and Sky's edit would still break the
  reasoning.

## Verified

Unit tests check the option each provider gets, the count's request, and that a clearing is reported once and later
clearing by the difference.

A scripted chat ran on Claude Sonnet 5.5 with the window set to 60,000 tokens, so the trigger was 42,000.
Each message made one tool call returning about 2,300 tokens.
At the eighteenth message the request passed the trigger: Claude cleared 8 tool results and kept the newest 10, the
conversation went from 40,789 tokens to 25,041, the compaction line was reported, and the answer was right.
That message read 62% from the cache; Sky's own compaction did not run.

A second run went six messages further, each with a new tool call.
The same 8 results stayed cleared and nothing more was cleared: each of those messages read 95–97% from the cache and
wrote only its own new content.
