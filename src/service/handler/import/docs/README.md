---
created: 2026-09-01
updated: 2026-12-28
---

# Meeting from a file — the import

Design notes for `src/service/handler/import/` and the page that fronts it,
`web/client/import/import.tsx`.

## What is built

A document, a transcript, a recording, an image or a video's `.srt` dropped on the
day page becomes an **import job**, and so does text dragged onto it out of
another app: the upload is staged under `<user-data>/imports/<id>/`,
read back at once, and, on Start, the matching command runs inside the
service the way the terminal runs it. Everything the job says travels as
server-sent events.

- `readback.ts` — what a file is, before anything runs. VTT in a `.vtt` or
  `.txt` is parsed for its length, speakers and turns, and an `.srt` the same
  way (its cues count from zero, so it says nothing about the clock); plain
  text for its stamped turns; a recording for its size (its length comes from the container, probed by
  the host); an image for its size and its pixels (`lib/media/image`
  reads the header); a dragged text for its lines and its first words;
  a document for its format, leaving its editable capture time independent of its contents.
  A file sky does not take, or cannot, gets a sentence.
- `jobs.ts` — the job store: memory first, a `job.json` beside each upload
  so a restart still knows what was there (a job that was running when the
  service died reads as failed, with the file kept). A filed import and a
  refused file leave the store ten minutes after they settle, at the next
  look, upload and all; a restart clears them at once. Failed and cancelled
  runs stay, for a Start to pick up. `JobPrompter` is how a
  running command's question reaches the browser: parked on the job until
  an answer comes back.
- `mod.ts` — the routes, over a host of seams so tests script the world.
- `createImportHost.ts` — the production host: the door commands run
  in-process through `CommandService`; the pipeline's run record is keyed
  at upload and read back when a stopped job is opened again; the first minute of a recording is
  heard through the pipeline's own transcription call and a small model
  names the kind; the day's calendar is read the way the meeting check
  reads it.

## The person's side

The Links picker is available before Start and during review; after filing
it lives in Details. Persistence and reference rules are documented in
[Links between notebook records](../../links/docs/README.md).

Journal recordings choose their types after transcription and names review.
Start runs `journal:new --from-audio --split`, `--from-video --split` or `--from-zoom-vtt --split`;
the checked type suggestions arrive with the filing time as a `multiselect-at` question under `journal-types`,
and a time corrected there comes back with the types. Each selected type becomes an
entry, with a remainder for other content, a content-based name, and the same
retained recording attachment. Results carry `file` for existing single-document
consumers and `files` for the full set; explicit links reach every entry.
The initiating browser tab asks the service to open one browser tab per saved
journal through the OS opener. `POST /import/:id/open` reads only the stored
results; automatic requests use `once` so replay and reload cannot duplicate
tabs. Open journals explicitly opens the full set again. The completed import
also lists each entry separately.
The shared audio/video pipeline and retry invariants live in
[Recorded journals](../../../../commands/all/journal/docs/README.md).

One door for every file kind. The kind picks the command:

| Dropped | Door |
| --- | --- |
| VTT contents in `.vtt` or `.txt` | the kind chosen in the dialog: `meeting:new --from-zoom-vtt`, `video:new --from-zoom-vtt` — a Zoom Clip's, or `journal:new --from-zoom-vtt --split` — a recorded journal, offered last; a transcript whose cues name no speaker is offered as a video first |
| `.srt` | `video:new --from-srt` — a video's transcript; a Loom's, a caption file's |
| video recording (`.mp4`, `.mov`, `.m4v`, `.webm`, `.mkv`) | Video (default) runs `video:new --video-file` to transcribe the audio and file the original with its summary and transcript. Journal runs `journal:new --from-video --split`. |
| plain-text `.txt` | the kind chosen in the dialog: `meeting:new --from-text` (first), `message:new --from-text`, or `video:new --from-text` |
| video with its SRT/VTT/TXT sidecar | one video import through `video:new --video-file`, using the transcript pipeline |
| text dragged in | the same two doors on the text, staged as `selection.txt`: a message first, a meeting first when its lines carry a notetaker's stamps |
| other audio | the kind chosen in the dialog: `meeting:new` and `event:new` with `--from-voice-memo`, or `journal:new`, `notes:new`, `message:new` with `--from-audio` |
| CAF audio (detected from its contents) | `message:new --from-audio-turns` with medium `iMessage Audio`, or `message:append` for an existing destination; every file is one turn |
| image | Message: `message:new --from-image`; Notes: `notes:new --from-image --work-when` — captures the written text and Markdown structure |
| `.pdf`, `.docx`, `.pptx`, `.xlsx`, `.md` | `notes:new --from-file` — a captured document or work session, with the document attached and summarized |

Images dropped or selected together form one import, with Message or Notes chosen in the dialog.
The dialog lists every file, and the job keeps the complete group when reopened.
Audio filenames and MIME types are hints: Messages can export CAF bytes with
an `.m4a` filename. The browser reads a bounded header before grouping files;
the server independently reads the uploaded contents and probes their audio
tracks before accepting them. A genuine MPEG-4 file named `.caf` remains a
normal recording. Transcription probes again before converting CAF and gives
the provider a filename matching the actual container. The original filename,
bytes, and content fingerprint remain intact. Header recognition alone does
not validate an audio stream; malformed recordings are refused by the probe.
CAF files also form one conversation, in the order shown in the dialog; the
person names the speaker of each file and can move files before Start. Each
clip is heard for its opening words as it arrives ("Starts: “…”" under its
name), so the clips are told apart by what they say, not by their file names.
One clip is a message to someone, and the dialog asks who ("To") before
Start; a conversation's `to:` is its other speakers, so nothing is asked.
Names stay with their files through reordering and retries. They skip the
voice-memo classifier and calendar matching. Each file goes through the existing transcriber separately,
then the combined transcript goes through one names review. The saved message
uses the stated speaker names and paragraphs of at most three sentences.
New conversations get a 5–7 word topic summary for their metadata, filename, and
day link; appending keeps the existing summary. The body retains the full transcript.
Untouched category suggestions allow the shared [iMessage day-section decision](../../../../lib/beeper/docs/README.md#the-capture)
after extraction; an explicit choice, including on a retry, takes precedence.
A small model chooses only paragraph break positions; code preserves
the cleaned words and enforces the limit, with a deterministic fallback. Internal
file separators never become speaker labels. There is no diarization or inferred alternation.

The transcript retry record is keyed by the ordered audio content hashes,
with each turn's recognition checkpoint underneath it. Reordering changes the
conversation identity; a failed later turn reuses completed earlier ones.
Completion and Start over clear the whole conversation's checkpoints together.
The original files follow the existing voice memo retention policy.

A CAF drop uses the viewed day and offers that day's saved iMessage Audio
conversations alongside **Create a new conversation**. An empty day goes
straight to creation. Dropping on an audio conversation's row or its open
document preselects it; the document also offers **Add audio…**. Existing
participants are speaker suggestions, never an assumption about whose turn
comes next. An addition inherits the destination's time and recipient.

`message:append` transcribes only new clips, then appends the named turns to
the existing file without adding another day entry. The selected path persists
in the import's `appendTo` field across retries. Which conversations a clip
has a turn in is recorded in Sky's state directory, as
`state/transcript/filed/<sha256>.json`, keyed like the transcript run by the
clip's bytes, so duplicate drops and retries add a clip once even after the
run's checkpoints are gone. The conversation file carries no fingerprint: it
is the person's document (see
[2026-09-28-fingerprints-leave-the-notebook.md](2026-09-28-fingerprints-leave-the-notebook.md)).
Undo forgets the turns it removed. Original audio retention remains unchanged.

The writer re-reads the current document after transcription, preserves its
body verbatim, and merges participants and links. It takes the same short
`withMarkdownWrite` lock as browser edits before checking fingerprints and
atomically saving the body and metadata together. This prevents simultaneous
appends or stale browser saves from losing a turn; the lock must never span a
model call. Only valid audio-message files inside the notebook's time tree
are destinations, and symlinks are refused. A temporary Undo receipt stays
with the import and restores the previous file only if it has not changed
since the addition.

Other file kinds remain separate imports. Each image retains its capture
time so either reader can read the pages in capture order; size limits
apply to each image, and a refused image blocks the whole group.

A recording and an unambiguous matching sidecar stay together, with the transcript as the primary source.
Conflicting Loom IDs cannot form a pair.
Video imports do not ask for a source URL; a Loom ID in a paired filename supplies it automatically when available.
Standalone transcripts and local recording pairs can be imported without a URL.
Video imports offer a **Review** choice: **Ask me**, or **Auto-file** to accept the names and the write-up unasked.
The choice belongs to that file selection, reaches the shared command, and persists on started jobs across retries.
A separate selection starts with review enabled.
Source matching, original-file retention, and completing existing entries are owned by
[Video commands](../../../../commands/all/video/docs/README.md).

Document imports open **Capture document** with a neutral, editable title suggested
from the filename, the viewed day, the current notebook time, optional notes,
and editable tags with notebook suggestions. The title can describe either the
document being archived or work on it. The person can change the time or add a
range; neither the document's dates nor its modified time may supply the capture
time. Add to day saves the note, selected tags, and attachment
before summarizing and enriching it, and opens the chosen day if it was changed.
The dialog shows summarization progress and explains that it is safe to close;
closing it leaves the work running. Completion uses the same temporary bottom
notification surface as a saved chat, with Open note or a failure's retry path.
The Files page's Create note action uses this same flow.

Images chosen as Notes use the same capture fields, save-first checkpoint,
background progress, and completion notification. They retain every original
and render the full text using the existing image-note reader, preserving
wording, lists, checkboxes, and tables, with `[illegible]` for unreadable text.
The selected work time wins over dates written in the image. Message keeps the
conversation review flow. Switching before Start preserves both time inputs;
after a note starts, retries keep its original details and destination.

Document retries use the import job's identity, not the file's content hash:
the same PDF can represent separate work sessions. `notes/lib/fromDocument.ts`
keeps a checkpoint under `note-imports/` in user data, preserving the allocated
readable filename, summary, and enrichment. A failed summary returns the saved
note's path, so the import can save explicit links and offer Open note and
Retry summary. Retrying appends the summary once to the current note, preserving
the person's edits. A successful retry reconnects the import page's event feed.

The dialog settles **what** (for audio, sky's guess from the first minute
is preselected) and **when** (proposed from a phone recording's own capture
date when it carries one, which a copy to the Mac keeps, else from the file's
time and length, checked against the calendar within the meeting check's fifteen minutes;
for a screenshot, when it was taken, and the calendar is not asked; for an
`.srt`, from the file's time and length, and the calendar is not asked
either — a video is not a meeting, and a `.vtt` chosen as a video shows
no calendar match).
A when the person changed is passed as a stated argument, which the
command keeps over anything the words say; left as proposed, it is passed
as the file's clock, which the pipeline resolves the words against and
falls back on when they give no time. Either way the write-up says what
was settled, and the check's time field shows it (`startArgs.ts`).

**Meeting category** belongs to the write-up check, before the day entry and action-item review.
Greetings can dominate the opening of a work call.
The decision model reads the prepared write-up and excerpts spread across the cleaned transcript.
The selected calendar occurrence takes precedence over a match inferred from the clock.
An ambiguous match contributes no attendees.
Sky adds the explicit account label, event details, email domain comparisons and known participant relationships
when available. Shared public email providers carry no weight.
The provider event stays in memory. Only the suggestion and any prior choice travel with the review question.

The check asks for a choice below `CATEGORY_CONFIDENCE_THRESHOLD` and for every Personal suggestion,
since Personal skips action-item review. Otherwise Professional is editable, including when the model is unavailable.
The person can submit corrections first. A manual choice survives another round and a retry.

Other imports with a category keep the opening and filename check in the dialog.
Switching a meeting to Video or Message requests that preview on demand.
A `category` event carries the result, empty when the model could not answer.
An import started before the answer waits for it unless the person picked first (`categoryStated`).

The review steps use the command's prompts.
They include the names review (`form`), the write-up corrections (`meeting-review` or `text`, in a loop),
the clarifying questions after a voice memo (`text`, one at a time under
the `questions` stage: the words above each question, Skip answers
nothing, Skip the rest answers null and ends them;
`commands/all/meeting/docs/README.md`),
and the action items (`place`: tick what you'll own, and a chip on every
row says when it happens — Today, Tomorrow, a day this week, another day,
a time, or the Next list; one chip in the lead sentence moves the whole
batch; the terminal keeps its multiselect). They arrive as `prompt` events
and are answered through `POST /import/:id/answer`; the answer rides on the
`answered` event, so after Accept the page can show where each item went,
grouped by day, with the day a link away. Where an item lands is
`commands/all/meeting/docs/README.md`. An image filed as a message has one stop:
`message:new` shows the conversation it read and the fields beside it, and
asks for corrections in the same loop; the platform is a `select` when the
screenshot did not say. The screenshot moves into the day's attachments
without a question — the upload was sky's staging copy, not the person's
file — where the terminal asks. A text filed as a message goes the same
way: the conversation read out of it, one check, and the text kept with
the message.

A name fixed at the write-up check ("it's not Pria, it's Priya") rewrites
the write-up. The command announces the write-up step again, and the page
starts that step's streamed text over, so the new take streams in place of
the old one instead of under it. Any step announced a second time does the
same. How the rename reaches the words, the lists, and the glossary is
`commands/all/audio/transcript/docs/README.md`.

A run that stops — a failure, a cancel, a restart — leaves the pipeline's
run record behind, keyed by the file's bytes at upload. Opening the job
again shows what it would pick up at ("Picks up where the run from Today
0:06 stopped, at Checking the write-up") with *Start over* beside it, and
Start runs the same command, which reads the record on its own. The
record itself is the transcript pipeline's: see
`commands/all/audio/transcript/docs/README.md`.

## Moving imported source files to Trash

When a web import arrives from a local file (`canTrashSourceFile` in `copiesAttachment.ts`),
the service looks up each file's local original on this Mac at upload time via `sourceFiles.ts` (Desktop and Downloads first,
then Spotlight), matching name, size, modified time, and SHA-256 while excluding Sky's user-data directory, saved attachments,
and Trash.
Files opened from the day's Files page (`existing=1`) and dragged text (`selection`) skip lookup.

Whether originals go to Trash is one saved answer, `trashImportedOriginals`, not a question for every file.
The first import with an unambiguous local original asks, switched on,
and starting it saves the answer (`rememberTrashSource`).
The question says whether the file keeps a copy in the day's attachments (`copiesToDayAttachments`) or, like
voice memos filed as meetings, notes, messages, or events and iMessage Audio clips, does not.
Later imports follow the answer without asking, and **Settings → Notebook → Files & Folders** changes it.
Unless the answer is no, identical copies in competing folders still ask which one goes, or to keep them all.
That choice is for the one import and is never saved; the server rejects any path it did not locate.

The original is moved to the OS Trash (`trashFile`, never permanently deleted) only after filing saves the document and
the original still matches its uploaded facts and bytes.
Copied imports require `verifyFiledAttachments` to confirm an identical SHA-256 copy exists in the document's attachments on disk;
non-copied audio imports require the import to complete cleanly and `verifyFiledDocuments` to confirm the saved document exists on disk.
Trashing errors never fail an already-saved import.
Completed imports show what was trashed with a **Put back** action (`POST /import/:id/restore-source`).

## Routes

| Route | Does |
| --- | --- |
| `POST /import` | multipart `file` (+ `lastModified`), repeated in matching order for an image or CAF group → one job, read back; optional `day` selects a document or image note's work day; optional `existing=1` skips local source lookup for files opened from the day's Files page; or a `text` field alone for a dragged text; a file whose import runs or waits on the person gets that import back as `existing`, with nothing staged |
| `GET /import` | the rows for the Running block |
| `GET /import/audio-conversations?day=YYYY-MM-DD` | eligible saved audio conversations, with participants and a last-turn preview |
| `GET /import/:id` | one job, plus the journal types the dialog offers and the saved answer about originals |
| `GET /import/:id/events` | SSE: every event so far, then live until the job settles |
| `POST /import/:id/category` | request an opening-based category preview after switching away from Meeting |
| `POST /import/:id/start` | `{kind, when, whenStated?, dayStated?, category?, journalType?, fresh?, summary?, body?, tags?, fileOrder?, audioSpeakers?, to?, appendTo?, trashSource?, trashSourcePaths?, rememberTrashSource?}` — runs the door command; document notes require `summary`, accept a range in `when`, and accept semicolon-separated `tags`; `fileOrder` is the CAF group's complete ordered list of staged names, `audioSpeakers` who speaks in each by staged name, and `to` who a single new clip is to; `appendTo` selects a saved audio conversation; `trashSource` (and `trashSourcePaths` for ambiguous copies) moves verified copied originals to the OS Trash, and `rememberTrashSource` keeps that answer for later imports; `fresh` starts a transcript pipeline over; refused while another import of the same file runs |
| `POST /import/:id/answer` | `{promptId, answer}`, with `{corrections, category?}` for a meeting write-up |
| `POST /import/:id/cancel`, `/remove` | abandon the run; forget the job and its file |
| `POST /import/:id/restore-source` | put source file(s) moved to Trash by this import back in their original folder |
| `POST /import/:id/undo` | undo an audio addition while its completed import and unchanged saved result remain available |

## Events

`listen`, `category`, `calendar`, `plan` (the command's steps), `stage` (the step
running now, with its detail), `tick` (a real count), `line` (a log line —
the terminal's words, uncolored), `text` (a streamed piece: the transcript,
the write-up), `prompt`, `answered`, `source-trash`, `state`. Each carries `seq`; a
reconnecting client drops what it has seen.

## How commands report progress

Commands stay plain. Inside a command, progress is a method call on the
output handler and a question is an await on the prompter:

- `output.plan(steps)` — the steps ahead, in a person's words, once the
  command knows its inputs. `meeting:new` plans transcribe (audio only),
  names, write-up, file, action items.
- `output.stage(id, label, detail?)` — the step running now. A child
  command reports its step by the same id the parent planned it under.
- `output.tick(done, total, unit?)` — a real count, never an estimate.
- `output.write(delta)` — streamed text, the transcript and the write-up.
- `await context.prompt.form(...)` — a question; `context.signal` is the
  host's cancel.

The one generator in the framework is the runner,
`commands/lib/core/runCommand.ts`: it turns those pushes into a stream a
host reads with `for await`, with each question arriving as a `prompt`
event that carries its own `reply`. The terminal renders the same calls
through `ConsoleOutput`; the route here reads the runner's stream and
relays each event to the page. Command-name maps are gone: the ladder is
the command's own plan.

A cancel answers the open question null, and any question asked after it
null at once, so a cancelled run always ends. Until it does, the run holds
restarts under its file's name (`file import: atlas.vtt`).

## The seams underneath

- `commands/lib/output/OutputHandler.ts` — `plan`, `stage`, `tick` beside
  `log` and `write`; `EventOutput` turns them into events, `ConsoleOutput`
  prints them, `BufferedOutput` records them for tests.
- `commands/lib/prompt/` — `Prompter`, the way back into a command:
  `ClackPrompter` on the console (unattended when there is no terminal),
  `UnattendedPrompter` headless, and the runner's `EventPrompter` here.
  `CommandContext.prompt` carries it through every composed child;
  `CommandContext.signal` carries the cancel.

## Narrative

- `2026-10-21-a-cancelled-run-kept-its-hold.md` — a run cancelled and
  removed waited on a question no page would ask, and its hold kept a
  restart waiting; why a cancel now always ends the run.
- `2026-09-24-an-event-from-a-voice-memo.md` — the event door takes
  `--from-voice-memo` as the meeting door does; `--from-audio` stays as
  its alias.
- `2026-09-06-finished-imports-leave.md` — what a filed import and a
  refused file leave behind, and when they go.
- `2026-09-01-meeting-from-a-file.md` — the design, the seams, what changed
  in the pipeline commands.
- `2026-09-03-a-screenshot-is-a-message.md` — the image door: the read-back,
  and what it took for `message:new` to run from the page.
- `2026-09-05-a-video-from-its-transcript.md` — the `.srt` door: the
  read-back, and what it took for `video:new` to run from the page.
- `commands/all/meeting/docs/2026-09-03-action-items-land-on-days.md` — the
  action-item step: a when on every row instead of everything to Next.

## A drop is an import

Every file dropped on the day, and every file the composer's paperclip
takes, comes through this dialog: a door takes it, or the read-back says
why not and the file leaves with Remove. A recording over the transcription
cap, or a screenshot over the vision model's, is refused before its bytes
go up, in the read-back's own sentence.
Keeping a file with the day as it is — a PDF, a Zoom video, anything — is
the Files pad's job, never this dialog's: `../../day/docs/README.md`.

One run per file. The same file dropped while its import runs or waits on
the person opens that import, with a line saying why, and nothing new is
staged; a second upload staged before either started cannot start until
the first ends. Two runs of one file share its run record, and both could
file it ([2026-10-21](2026-10-21-a-cancelled-run-kept-its-hold.md)).
An import waiting on the person also shows in the sidebar on every page,
with Review, so its question is not left where no one looks.

Text dragged onto the day comes through the same dialog, which asks what
it is. The page takes a drag carrying `text/plain` and no `text/uri-list`,
so a dragged link or image is not an import. It ignores a drag that began
on the page itself, and leaves text let go in a field to the field. The
When it proposes is the moment of the drop: a dragged text has no clock
of its own, so none goes to the meeting door, and the calendar is not
asked.

## Dropping on a meeting

The Meetings section also takes unscheduled meetings. Its heading and the
blank space below the rows, before Chats, light the whole section blue.
The space is padding inside Meetings, with no separate box or label, so
a drop there belongs to Meetings. The area remains
available while the calendar loads, when there are no meetings, or when
the calendar cannot be read. A drop selects Meeting, keeps the viewed
day, and takes only the clock time from the file's proposal. That time
stays editable in the shared dialog. Start states only the selected day
(`dayStated`), so the file cannot move it to another day. The recording's
clock remains a proposal: the meeting time described in the memo wins.
Editing the clock time or dropping on an individual calendar slot states
the full date and time.

The day's Details rail accepts a transcript or recording on a timed past
meeting marked `no record`. The row turns blue and says `drop to import`;
leaving it or dropping clears the highlight. It owns the drop, so the
section highlight and page overlay stay out of the way and the file
enters the queue once. Moving back to the section restores its highlight.

Each queued file carries the selected slot's title and full date/time.
The shared dialog opens with Meeting selected and that time filled in,
even if the audio listener later guesses a journal. Start follows the
usual `meeting:new` flow. Other file kinds keep their normal import door.

A slot chosen by dropping is an explicit time: `whenStated` carries that
fact through Start even when it equals the file's proposed time. The
pipeline keeps it over times mentioned in the recording. A stopped
import retains those fields when opened again.

Narrative: [2026-09-05 — a file dropped on its meeting](2026-09-05-a-file-dropped-on-its-meeting.md).
The section target is described in [2026-09-05 — an unscheduled meeting belongs to a day](2026-09-05-an-unscheduled-meeting-belongs-to-a-day.md).
