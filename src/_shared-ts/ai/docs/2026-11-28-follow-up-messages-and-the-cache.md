---
created: 2026-11-28
updated: 2026-11-28
---

# Follow-up messages and the cache

2026-11-28. The ask: find why a person's next message so often pays for the whole conversation again, and fix it,
Gemini included.

## What was measured

The first request of each follow-up message was compared with the reply before it, over several days of chats.
Steps inside one reply, seconds apart, read 90% or more from the provider's cache on every provider.
Follow-up messages often did not:

- After a service restart, no follow-up read from the cache, on any provider.
  The service reloads after every code change, so on a machine where code is being worked on it restarts many times
  a day.
- Claude follow-ups missed whenever the person took more than five minutes to answer.
- OpenAI, which keeps a cache for 30 minutes, served nearly every follow-up sent within that time.
- Gemini missed most follow-ups even with nothing changed and no restart, and in large chats almost all of them.

## Gemini keeps its cache for minutes

Gemini 4 has only Google's automatic cache, with no guarantee, and no explicit cache to create
([context caching](https://ai.google.dev/gemini-api/docs/caching)).
Sky's requests were captured and compared one after another, through the engine and through the web chat as the
service builds it.
Every follow-up started with the previous request exactly, tool calls included, so nothing in Sky changes what Gemini
has cached.

The same scripted chat was then sent with pauses before each message:

| Chat size      | Read from cache after a pause of                                |
| -------------- | --------------------------------------------------------------- |
| 44,000 tokens  | 20 s, 1, 2 and 3 minutes: 95%. 5 minutes: 0%.                   |
| 372,000 tokens | 30 s and 90 s: 99%. 3 minutes: 0%.                              |

So Gemini keeps a chat's cache for a few minutes at best, and how long varies: another run of the large chat still
read 99% after four minutes, and two follow-ups missed with an identical start 40 seconds after the reply before.
A person who reads the reply and thinks before answering pays the full price on Gemini unless the cache is kept.

## Gemini's cache is kept warm

Gemini 4 Neon bills input at $3 per million tokens and a cache read at $0.15, a twentieth
([pricing](https://ai.google.dev/gemini-api/docs/pricing)).
`withGeminiKeepWarm` sends a chat's last request again every minute, through the plain `generateContent` endpoint,
with the request's own settings and `maxOutputTokens: 1`.
The settings matter: refreshes at a lower thinking level missed the cache every time, were billed in full, and left the
next message to miss as well.

The large chat, refreshed every minute with its own settings:

| Run                  | Each refresh                          | Second message, 4 minutes later |
| -------------------- | ------------------------------------- | ------------------------------- |
| Refreshed, twice     | 369,725 of 371,774 tokens from cache  | 99% from cache                  |
| Not refreshed        |                                       | 0%                              |
| Low-thinking refresh | 0 from cache                          | 0%                              |

A refresh of that chat costs about 6¢ against $1.12 for sending it again, so up to 18 refreshes cost less than one
miss.
Refreshing runs for 15 minutes after the chat's last request: most follow-ups come within that, and a person who does
not come back costs at most 15 refreshes.
Every refresh pays the full price for the last 2,050 tokens, so chats under about 50,000 tokens are not refreshed.
One refresh that misses does not stop it: that refresh paid to write the cache again, and in a check of the built-in
version Gemini dropped a chat's cache between two refreshes a minute apart, then served the next message 99% from the
cache the missed refresh had written.
Two misses in a row stop it.

## Claude's cache is kept warm

Claude keeps a cache for five minutes from the start of the last request that read or wrote it, and a read refreshes
it.
`ai/keepWarm.ts` sends a chat's last request again, 4½ minutes after it started, with `max_tokens: 0`: Claude reads
the prompt, refreshes the cache and generates nothing
([pre-warming](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#pre-warming-the-cache)).
It repeats every 4½ minutes for 30 minutes after the chat's last request of its own, then stops.
It also stops when the chat ends, when a refresh fails, when two refreshes in a row miss the cache, and when the chat
sends a request of its own, which then becomes the one kept.

- Only a chat's own request is kept: `requestBudget.ts` marks the call with the conversation's key, so a model a tool
  calls between steps never replaces it.
- A request Claude would refuse without a reply is not kept: a thinking budget, a forced tool, a structured output.
  The refresh is never streamed.
  Adaptive thinking and effort stay as they were, since Claude reads them as part of the prompt.
- The wrapper sits inside the key, so a refresh is signed, and inside the token count, so it is never counted first.
- Each refresh is logged as usage under the chat's source with `:keep-warm` added, so its cost shows in
  `sky ai:usage`.

A refresh costs a cache read of the whole conversation: a tenth of the input price on most models, a twentieth on
Opus and Sonnet 5.5, and a fortieth on Fable.
A rewrite costs 1.25 times the input price.
Six refreshes over half an hour cost less than one rewrite on every model, so a person who answers within the half
hour saves money, and one who does not pays a few reads for nothing.

## A restart sends what the chat sent before

A restored chat used to render its system prompt again, with a new clock, gather the day's calendar and prices again,
and rebuild its notebook documents with the token ratio learned since.
Each of these changed the start of the request, so the first message after a restart was billed in full on every
provider.

`ChatSession` now keeps what it sends ahead of the conversation beside its snapshot, in `…_<thread>.prompt.json`
(`ChatStore/autosave.ts`): the base prompt, the context prompt and the token ratio.
It writes the file only when one of them changes, which is at the start and after a refit or a compaction.
When the service brings a thread back, the host reads the file and the session sends those two prompts unchanged,
counted with the same ratio.
A thread that was never running before, such as a branch or a chat reopened from its file, has no file and renders
afresh.
Ending the chat removes the file with the snapshot, and the sweep reaps it with old snapshots.

The prompts are the ones the chat was started with, as they would be without a restart: a chat open since yesterday
keeps yesterday's calendar either way, and each message carries its own time stamp.

## What it leaves

- Refreshes stop with the service: a chat brought back after a restart is kept warm again from its next request.
- A refit or a compaction still changes the context prompt, and costs one full request on every provider.

## Verified

Unit tests drive both keep-warm wrappers with a clock and timers moved by hand: the refresh, its body and signature,
when it ends, a replacing request, an ended chat, the requests and chats it leaves alone, a failed refresh, one that
finds the cache gone, and two chats kept apart.
A session test brings a chat back with a new clock, a new day and a new ratio, and checks that it sends the kept
prompts unchanged, keeps the ratio, and removes the file when it ends; it fails without the change.

The same Claude Opus 5.5 chat, at medium effort with adaptive thinking, was sent twice with a pause of 6¼ minutes
before its second message.
Kept warm, the second message read all 10,861 tokens from the cache but 18; not kept, it wrote 10,855 tokens again.
The refresh was logged as a cache read of 10,839 tokens with no output.
