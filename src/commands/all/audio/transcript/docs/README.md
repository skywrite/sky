---
created: 2026-09-02
updated: 2026-11-27
---

# The transcript pipeline

Design notes for `src/commands/all/audio/transcript/`: the three commands a
recording or a transcript goes through on its way to a meeting, a journal
entry, a note, a message, an event, or a video, and the pieces under `lib/`.
The run record is written up so far. Extend this file as other parts of the
group need a mental model — the glossary's rulings live in the header of
`lib/glossary.ts`, the deterministic correction pass in
`lib/applyCorrections.ts`.

## The three commands

- `audio:transcript:create` — a recording in, the words out. Transcribes
  with the glossary's vocabulary as a guide, streams the text when it goes
  to a file, and writes a `.md` beside the recording with `--save`.
- `audio:transcript:clean` — the words in, the words corrected. Feeds the
  transcript (a Zoom `.vtt`, an `.srt`, a notetaker's `.txt`, or the
  transcriber's output) to an analysis that finds the misheard names and
  terms, puts the unsure ones to the person as one review, remembers the
  rulings in the glossary, and applies every correction as a literal
  find-and-replace. Never an AI rewrite.
- `audio:transcript:summary` — the corrected words in, the write-up out.
  Writes the notes, extracts the fields (title, time, length, medium, who,
  rel, action items), shows them, and takes corrections a line at a time
  until the person is satisfied.

Each composes the one before it: `summary --from-audio` runs `clean`, which
runs `create`. The doors — `meeting:new`, `journal:new`, `notes:new`,
`message:new`, `event:new`, `video:new` — run one of the three and file what
comes back.

An explicit `--accept-all-reviews` accepts offered corrections in `clean` and the write-up in `summary`.
It records the same review answers as accepting the suggestions manually; issues without suggestions stay unchanged.
The owning video's source identity, preservation, and retry rules live in [Video commands](../../../video/docs/README.md).

Meeting, note, and message voice memo imports file only the resulting document. The spoken words pass
directly from transcription to cleaning, without a sidecar transcript or
recording metadata in the text. Composed runs leave no transcript or summary
dumps in `/tmp`, and meetings, notes, and messages do not attach the audio or
append a transcript. Recorded journals retain their original recording and
organize the cleaned words into entries after review; see
[Recorded journals](../../../journal/docs/README.md).
Explicit standalone transcript exports still save the requested file. Retry
checkpoints remain until completion, as described below.

An audio conversation (`--from-audio-turns`) files the cleaned words under the
speaker names supplied by the person, with short paragraphs. The body keeps the full transcript.
Its topic label, grouping, ordering, and retry boundaries
are described in the [web import design](../../../../../service/handler/import/docs/README.md).

## Provider selection

`lib/audio.ts` reads `ai.models.transcription` for each new recording. The CLI,
import previews, and Slack voice-note fallback all use this entrypoint, so a
settings change applies without restarting the service. The browser's upload
check and the server's import read-back use that provider's file-size limit too.
`--provider` overrides
the saved choice for that command. `lib/models.ts` lists supported choices;
the old, unused `openai/gpt-4o-transcribe` default resolves to `gpt-transcribe`
to preserve the model that was actually running. Live voice uses its own model.
A saved retry transcript remains reusable after changing providers; `--fresh`
(or Start over in an import) explicitly requests new recognition.

MacWhisper choices use `macwhisper/<engine>:<model-id>`. The settings pane
discovers installed local models through `mw models list` only when selected
or refreshed; it must not launch MacWhisper during unrelated settings reads.
`macwhisper/default` uses the selected local model, falling back to the first
installed local model. Recognition always passes the resolved ID to `--model`
without changing the app's own selection. Only known local engines use the
uncapped upload path; cloud engines must not inherit it. The CLI needs a
temporary audio file, removed on completion, failure, or cancellation. Plain
text export works without Pro; `--persist` is deliberately omitted so Sky
does not create a second library copy. Cancel sends SIGINT to the CLI.

## What the caller states wins; what sky reads only fills

A start the person stated — `--when` typed on the command line, or the
When row of the import dialog changed by hand — reaches the summary as
`--when`. The write-up's Time/Date section says it, the extraction takes it
as the time and resolves "Friday" against it, and the check shows it in the
time field. Only a correction typed at the check replaces it.

Dropping on the Meetings section chooses only a date, passed as `--day`.
The extracted meeting time is kept on that date; the proposed recording
time is not promoted to a stated start. The original recording clock still
anchors phrases about when the notes were made. A manual time edit or a
drop on an individual calendar slot states the full start instead.

A start sky read off the file — the dialog's proposal, left as it was — is
not a statement, and reaches the summary as `--clock`. The prompts get it
as the fact it is: when a recording was made, or when a transcript's clock
says the meeting began. A memo's clock is when the notes were dictated,
after the meeting they recount, so a time the speaker gives is the
meeting's, and the clock only anchors the date ("Wednesday", "this
morning"). The clock fills the time field when the words give none, and
replaces nothing. `lib/timeField.ts` holds the rule.

Whatever the pipeline returns as the time is the door's last word at
filing: the stated start folded in, then whatever the check settled on. No
door keeps a dialog value over it.

## What counts as a transcript file

`lib/ZoomVTT/` reads `.vtt`, `lib/SRT/` reads `.srt`, `lib/plainText.ts`
reads a notetaker's `.txt`. The sniff is on the content, not the name. A
VTT announces itself with a `WEBVTT` header, or by opening on a cue's times:
some live captioners save their transcript that way, with no header, no cue
numbers, whole seconds, and the time of day in place of an offset from zero.
Such a file's length runs from its first cue, not from zero, and that cue
is also when the meeting began, which the web import proposes as the start.
A numbered cue with no header is an SRT.

A Zoom Clip's `.vtt` is Zoom's dialect with no names: one person talking,
cues numbered from zero. Its cues are its turns — merged on speaker, the
whole clip would be one block — and the web import offers it as a video
before a meeting. A meeting's `.vtt` names a speaker on every cue.

## A name matched is a name corrected

The analysis returns the people — who was there, who was discussed, each
matched to a contact — and, separately, the issues to fix in the text. The
two used to be independent: the model could match a misheard first name to
its contact for the rel list and raise no issue for the spelling, and the
transcript kept the mishearing, on into the write-up, whose prompt trusts
the transcript's names. Now every person carries the spellings the
transcript got wrong for them, and `lib/misheardNames.ts` turns each into a
high-confidence correction the replacer applies with the rest: a one-word
mishearing lands on the one token of the contact's name it stands for, a
longer one on the full name. The match is the evidence; the correction
follows from it in code.

A high-confidence name fix that lands on a contact — the full name or one
token of it, `lib/contactNames.ts` — enters the glossary as a confirmed
correction, so it replays without being re-derived and its right side
guides the transcriber next time. Other auto-fixes are applied once and
forgotten, as before: a wrong fix cemented is a wrong fix forever.

Not covered: a person matched for who/rel whose name never appears in the
transcript in any spelling the model listed. That needs a review question
of a new shape ("which word is this person?") and is not built.

## A name fixed at the check is fixed in the words

The write-up check used to change fields only. "It's not Pria, it's
Priya" put Priya in rel, while the write-up and the corrected transcript
kept Pria, and a glossary ruling the names review had just made kept
pointing at the wrong spelling. Now the check's line is read on the
reasoning role into the fields it changes and the renames it asks for
(`lib/parseCorrections.ts`). A rename lists every spelling the write-up
uses for the name, including one it notes as "also transcribed as". It
reaches four places (`lib/renames.ts`):

- **The transcript**, by the same literal find-and-replace the names step
  uses. Never a model rewrite.
- **The people lists.** An entry with a wrong spelling takes the right one.
  A single name that exactly one profile answers to becomes that profile's
  full name, so it links. A list typed out with `who:` or `rel:` in the same
  line stays as typed.
- **The write-up**, rewritten by a model that carries only the rename. It
  also drops the notes the wrong spelling caused, like "also transcribed
  as" or a Loose End about the spelling. A literal replace would leave
  those reading as nonsense, so it is only the fallback when the model
  fails. The rewrite streams where the write-up is shown.
- **The glossary**, when the check ends: each wrong spelling to the right
  one. A names-review answer from the same run that produced a spelling now
  called wrong is re-ruled from the word the transcriber actually wrote.
  Renames made in later rounds fold into earlier ones.

A changed field is never read as a rename, and a fact is never one ("95%,
not 90%"). Other fixes to the write-up's text are still not acted on.

## Picking up a run

A run of the pipeline costs minutes of model time and, for a recording, a
transcription — and it asks the person questions along the way. When it
stops before it files (a dropped connection, a cancel, the service
restarting under it), running it again must not pay for the same work twice
or ask the same questions twice. So every expensive stage keeps its result,
and a rerun of the same file picks up where the last one stopped.
`lib/transcriptRun.ts`.

- **Keyed by the file's bytes.** The record lives under
  `<user-data>/state/transcript/runs/<sha256>/`. A rename, a move, or the
  same recording dropped on the day twice all find it; an edited or
  re-exported file does not, and rightly starts from nothing.
- **One JSON file per stage**, written when the stage finishes and read
  first when it starts: `raw` (the transcription), `analysis` (what the
  model found), `review` (the person's answers), `writeup` (rewritten when a
  rename at the check carries into it), `extract` (the fields — rewritten
  after every round of corrections, so a rerun shows the corrected ones —
  and the renames, which a rerun applies to the words again), `questions` (the clarifying questions asked after the
  check, and the write-up with the answers folded in), and `filed` (the
  document on disk, with the action items still to accept). Each carries the notebook time it was kept at.
- **A cancel keeps nothing.** The model library ends a cancelled stream
  quietly, with whatever text had arrived and no error, so a stage checks
  the signal before it keeps its result. A stage a cancel cut short is
  redone by the rerun, never reused as finished.
- **A model can reach its output limit while still thinking.**
  When Gemini supplies a continuation token at its default limit, the names check and write-up can resume the same
  prompt once, with up to one more streaming response's worth of tokens inside the remaining context window.
  Both requests share a deadline, and an explicit output budget still applies.
  Only a completed, nonempty answer can become an analysis or write-up checkpoint.
- **What a rerun skips and what it still asks.** The transcription, the
  analysis and the two write-up calls are skipped when kept. The names
  review is skipped only when a person answered it; a review nobody was
  there for, or one quit early, is asked again. The write-up check is always
  asked, with the kept fields on screen, so nothing is retyped. Questions
  already settled — answered, skipped, or none to ask — are not asked again.
- **Filed is filed.** Once `meeting:new` has written the meeting and its day
  item it keeps `filed`; a rerun that finds it does not write a second
  meeting — it says so, offers the action items that were left, and ends.
- **Deleted on completion.** The command that started the run deletes the
  record when it files: the doors, or a transcript command run on its own.
  Nothing outlives a finished run, the raw transcription included. A record
  untouched for thirty days is deleted on open instead of resumed.
- **Starting over.** `--fresh` on any door or transcript command deletes the
  record up front; the import dialog offers the same as *Start over*. A
  parent passes the key down (`run`, hidden) so every command in the
  composition works on one record, and passes `fresh` down so the first
  command to touch the record is the one that clears it.

What a person sees: the terminal prints one line up front — "Picking up the
run from 00:06 at Writing it up. Pass --fresh to start over." — and a gray
line at each stage it reuses. The import dialog says "Picks up where the run
from Today 0:06 stopped, at Checking the write-up" with a *Start over* link;
Start runs the same command, which finds the record on its own.

## Narrative

- `service/handler/import/docs/2026-10-21-a-cancelled-run-kept-its-hold.md`
  — a cancelled run went on into the write-up, kept an empty one as
  finished, then waited on a question no page would ask.
- `2026-09-26-a-name-fixed-at-the-check.md` — a name corrected at the
  write-up check changed rel and nothing else; how the fix now reaches the
  transcript, the write-up, and the glossary.
- `2026-09-05-a-match-owes-the-text-a-correction.md` — the rel list named
  the right contact while the write-up kept the transcriber's misspelling;
  why the two outputs diverged, and what now ties them.
- `2026-09-02-picking-up-a-run.md` — why the record exists, what it keys
  on, and the cases that shaped it.
- `2026-09-02-a-transcript-without-a-header.md` — the captioner dialect
  the sniff refused, and where a clock-stamped file's length is measured
  from.
- `2026-09-02-the-stated-time-carries-through.md` — the start chosen in
  the dialog reached the filing step but not the write-up or its check.
- `2026-09-03-a-default-is-not-a-statement.md` — the dialog's untouched
  proposal was passed as a stated start: it beat the memo's own words at
  the check and the person's correction at filing.
