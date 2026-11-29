---
created: 2026-10-02
updated: 2026-11-29
---

# Focused browser journaling

Today and dated day pages open `/<day>/journal`.
The session remembers the active topic and question, addressed by `/<day>/journal/<topic>?question=q2`.
Back, Continue, reload and direct links each open a single editor.
Earlier sessions and topic-only links resolve to an available question within the saved reflection.
Saved reflections created here reopen in this view.
Existing CLI journals remain ordinary documents. The shared WYSIWYG engine is
embedded by `web/client/editor/markdownEditor.tsx`; writing does not require Explorer.

New sessions start with Mood, then Health, preserving the selected day's recurring questions and subquestions in order.
A general feelings opener varies with the day. More specific authored prompts retain their wording.
New notebooks have defaults. The regular prompts remain available while Sky prepares questions from recent writing.
Continuing past the last Health prompt opens the first of those questions.
If it is still pending, the session remembers that step (`step=sky`) as well as the question to return to with Back.
Reloading or reopening resumes there. A failure offers a retry in place, and Done can leave the journal at any point.
Generation completing while someone is writing leaves their current editor in place.

Sky considers the regular prompts together and aims for two or three distinct invitations, with a range of one to five.
There is no per-category file quota. Source cards retain only exact quotations
from documents actually read. The observation connecting them remains an AI
interpretation. The CLI gather is uncapped, so the browser bounds the model
request to source excerpts, retaining pinned documents and giving remaining
room to the most recent material. Long documents contribute an opening and
closing excerpt. Quotes are verified against their original text.
On timeout or unusable output, curation retries once with shorter excerpts on the same configured model.
Go deeper uses the saved answers across the session; regular
questions and reflections with writing cannot be automatically set aside.

## Suggestions are private state; answers are notebook files

`lib/journal/` owns the domain model, Markdown boundaries, storage and worker.
The day's session lives under the notebook-specific local user-data state
folder. Opening a page is read-only; starting creates session state. A question
creates a Markdown file only when its first nonempty answer is saved. Passing,
reframing, generation and empty answers never create placeholder files. Each
reflection gets one file under the selected day; follow-ups share that file.
Autosave starts with the journal type.
Leaving a topic flushes the editor, then queues naming and enrichment so writing can continue.
The audio/video naming helper names the file `Type_Summary.md` and writes the summary to frontmatter. The same
journal tag and relationship helpers enrich the written answers, preserving
existing tags, links, and other frontmatter. A private fingerprint avoids
repeating enrichment until the writing changes; enrichment never renames an
already named file. Model results are applied only if the answers still match.
Naming failure uses a descriptive fallback from the answer. The name then stays stable
unless the owner requests Rename summary. These files remain readable
without the private session state, but session resume currently uses that state
on the same machine.

A short process lock serializes session updates. First saves reserve a filename
in durable state and publish it atomically without overwriting a collision. An
ambiguous interrupted first save requires review instead of overwriting or
duplicating a file. Rename intentions also live in private state so interrupted
renames can finish safely. Notebook files contain ordinary question headings,
not internal comments or IDs. Their publication order stays in private state;
only those known headings delimit answers, preserving other headings and code
inside the writing. Missing or ambiguous published headings require reviewing
the file instead of silently appending another answer. Earlier browser files are
read compatibly and lose their bookkeeping comments on saving or finishing.

Answer writes use the shared Markdown write lock, compare the answer's content
version and preserve other answers and raw-file additions. Force replacement
requires an explicit browser choice and still cannot bypass structural conflicts.
The editor keeps a browser recovery draft until the service acknowledges a save.
Continue and Go deeper flush the active writer. Unchanged polling leaves the editor
DOM intact; changed saved content refreshes only a clean editor.

## Question generation outlives the page

Question generation uses the shared [detached job runner](../../../../lib/jobs/docs/README.md).
The session records progress and a request ID before spawning. Retries with the
same ID do not create another producer. Prepare requests from multiple tabs join the running operation.
A completed preparation requires at least one new question. Earlier sessions marked prepared with zero questions can retry.
HTTP restarts and navigation do not
cancel generation; a stopped worker produces an actionable retry state. The
model runs outside session locks so writing remains available. Before applying
a follow-up, the worker checks the complete answer snapshot again. If writing
changed while the model ran, it preserves the new writing and asks for a fresh
follow-up instead of attaching a stale one. A nullable follow-up is a valid
stopping point, not a generation failure.
