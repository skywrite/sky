---
created: 2026-09-10
updated: 2026-12-25
---

# Chat prompt and tools

`src/commands/lib/chat/` holds what every chat host shares: the system
prompt (`prompts/chat.prompt.md`, rendered once per session by
`systemPrompt.ts` with the people and group lists, standing memory, and the About Me
profile) and the notebook, file, and web tools. The engine, session, store,
and context pipeline are documented in
[the Chat model](../../../../_shared-ts/models/Chat/docs/README.md); the web
host in [the chat handler](../../../../service/handler/chat/docs/README.md).

The read-only `group_lookup` tool reads current membership from the service in pages.
See [Groups](../../../../service/handler/people/docs/README.md) for membership and activity search semantics.

Research inherits standing instructions and the current reading budget; its
bounded tool results and model requests are described in
[research context limits](../../../all/ai/research/docs/README.md).

Web page snapshots, section reads, and continuation positions follow the
[shared web reader contract](../../web/docs/README.md).

Explicit requests to remember use `memoryTools.ts` in both full chat hosts and persist during the current turn.
See the [memory store's write contract](../../../../_shared-ts/models/Memory/docs/README.md#write-side).

## Local file organization

The two full chat hosts also expose [terminal delegation](../../../lib/agents/docs/README.md#terminal-delegation)
when running inside a managed Sky agent VM.

The terminal and web chat, including voice, use `createChatFileTools` for reading documents,
writing text files, listing folders, creating folders, and moving files or folders.
The browser task retains `createFileTools`, its restricted document reader; adding a chat capability must not expand
the private browser worker's filesystem access.
Notebook source relationships follow the [chat model's read rules](../../../../_shared-ts/models/Chat/docs/README.md#relationships-to-records-discussed-in-the-chat).
Already requested folder changes run directly through structured tools.

Notebook attachments in model context carry a ready-to-use `read_file` input with the source document and stored path.
Chat and the document viewer share the same lookup, including grouped files under the capture day and older media paths.
A filename alone resolves against admitted records, explicitly read notes and conversation clips.
Several versions return dated source references. A missing original reports its source and the locations checked.

For a live Slack document, use the `read_file` input (`slackFile` and `workspace`) or the Slack file link.
The filename alone does not identify a Slack upload.
Chat verifies the file ID through `files.info`, checks the download host, size and format, and saves the original in
the day's attachments before running the local document reader.
Follow-up tools use the saved path. A conversion failure reports where the original was saved.

For XLSX attachments, `inspect_workbook` uses the same file lookup and the
[spreadsheet inspection contract](../../../all/google/agent/docs/README.md#spreadsheet-inspection).

### Reading PDFs

The chat's `read_file` normally returns page-numbered JSON so older results can be compacted like other tool evidence.
Browser uploads and reference files put a saved path in the conversation. Only a read opens the PDF.
The isolated browser worker keeps its own restricted file access and native inputs.

A local worker extracts text and form values, searches for a phrase, and renders scans or a specific page for inspection.
One read returns up to 200,000 characters of text, the room `read_file` gives any other document.
A PDF whose text fits comes back whole, with or without a question, and no model is called.
A longer PDF returns its first part with a cursor.
Voice passes its own page size, so a call still reads 8,000 characters at a time.
Pictures on a text page are left out of the text and named in a warning.

The PDF reader is a model call for what the text cannot answer: scanned pages, one page's pictures or layout,
and a question about a PDF longer than one read.
It follows the chat that called it, including its effort, unless Settings → AI → Models → By Tool says otherwise.
It receives only the question and a bounded set of pages, without tools, file paths or chat history.
A quote must match the extracted text of the cited page.
Its reply has no limit of its own.
A 3,000-token limit also counted the model's thinking and cut a longer answer off mid-JSON.
The read then fell back to plain text and needed a second call.
Search covers the text layer only. Pair `page` with `question` to inspect layout and visual details.
The next cursor belongs to the file contents and read options, so an edited copy cannot silently resume halfway through.
An optional `model` selects a role or named preset for that call. It leaves the Read File assignment unchanged.
Only successful interpretations are reused in the session, keyed by the request and resolved model.

For direct inspection, `originals=true` requires one explicit `page` and bypasses the reader model.
The worker renders that page as a JPEG capped at 1,800 pixels on the long edge and 1 MiB of encoded data.
The [chat request budget](../../../../_shared-ts/models/Chat/docs/README.md#fitting-a-conversation-to-its-model)
keeps at most two such images in a request, including replays.
Each image carries the saved PDF path and page number so a deferred read reopens the PDF through `read_file`.

### Reading images

Full chat hosts share one `ImageReader` per conversation across `read_file` and `read_image`.
Both use the same attachment lookup and the [Read Image assignment](../../../../_shared-ts/ai/docs/README.md).
The selected model sees each image independently so its reading stays valid
when a different conversation uses that image. A forwarded screenshot can belong to someone else.
Keep visible names and time labels literal and avoid resolving them against the notebook owner or today's clock.

`read_image` takes an ordered array of local or Slack image inputs (`path`/`document`, or `slackFile`/`workspace`
returned by `slack_read_*`, or a Slack file URL). Slack-hosted images are verified through `files.info`, downloaded over
the saved Slack session with strict host and magic-byte checks, and copied into today's day attachments while keeping
the private browser worker restricted to `allowedRoot`. It joins matching dialogue at adjacent screenshot boundaries
and records each source and its visible time. A failed item leaves successful readings available.
The text is an ordinary tool result that survives later steps and recovery.
Use `originals=true` to inspect the pixels directly, including when the selected model is unavailable.
See [how chat fits native files](../../../../_shared-ts/models/Chat/docs/README.md#fitting-a-conversation-to-its-model).

Only general readings of saved conversations are reusable on disk under `state/ai/image-reads`.
The key hashes the image bytes, model identity, resolved options and instructions.
Paths, transcript context and batch membership
stay out of these entries. Temporary chats and answers to focused questions use only the session cache.

### Writing and moving files

`write_file` saves exact UTF-8 text at a requested path and creates missing parents.
It stages and verifies the bytes on the destination volume before exclusively linking the complete file into place.
Existing files, directories and symlinks are never replaced, including when writers race for the same name.
An interrupted write publishes no partial destination; temporary-copy cleanup problems are reported separately.

`find_downloads` discovers the selected browser's configured download folder and
checks it together with Desktop, Downloads, and requested task/destination folders.
See [browser download ownership](../../../../lib/browser/docs/README.md#credential-backed-tasks)
for the shared discovery and native collection contract.

`move_path` takes an exact destination and never merges or overwrites it.
Exclusive directory creation and file links reserve destinations, including
when calls race on a case-insensitive volume. Cross-volume files use exclusive
copies checked against the source before unlinking it. Symlinks and special
files are rejected during preflight. Folder moves can finish partially after
an error or Stop; their results identify both paths, and retries must inspect
them first. Source directories are removed only while empty, so newly added
files are preserved. A filesystem move is not evidence of an upload.

## Past chats

A session's context carries each saved chat as its card. `read_chat`
(`readChat.ts`) opens one whole and read-only, by the path the card came
under, in both hosts; see
[ChatContext admission](../../../../_shared-ts/models/Chat/ChatContext/docs/README.md).

The web host also supplies `find_chats` and live `read_chat` access through `liveChats.ts`.
See [reading another open conversation](../../../../service/handler/chat/docs/README.md#reading-another-open-conversation)
for discovery, freshness, and attribution rules.

## What the prompt rules on

- Time: notebook days run past midnight; the newest message stamp is "now".
- Coverage: an empty result describes the record, never the world.
- Evidence grades: the user now, then captured words and actions, then the
  user's turns in past chats, then Sky's own past turns and memory notes.
  A saved chat is past output, never evidence about a person or event.
- Assessing people: what they said or did with source, the strongest
  contrary facts, observed versus inferred, no supplied motives. A
  diagnosis in the question is tested before the response to it is judged.
- Output: ASCII, short sentences, no banned devices, drafts as blockquotes.

## Notes

- A Stop reaches the command: `runToolCommand` runs it on a scope carrying the call's abort signal.
  [2026-09-23 — Stop reaches the command](../../../../_shared-ts/models/Chat/docs/2026-09-23-stop-reaches-the-command.md)

- Test the premise before the response, and weigh saved chats as past output:
  [2026-09-10 — past chats are not evidence](2026-09-10-past-chats-are-not-evidence.md)
