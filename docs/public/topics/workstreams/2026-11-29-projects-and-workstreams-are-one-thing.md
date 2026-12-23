---
created: 2026-11-29
updated: 2026-12-23
---

# Projects and workstreams are one thing

All names and situations here are fictional.

## What was wrong

Sky had two things that meant almost the same.

A **project** was a folder in the notebook, `projects/open/Atlas/`, with an optional overview.
Thousands of notes, messages and meetings point at it by name (`rel: projects/Atlas`).
Its page was a plain list of folder names.

A **workstream** was a record in Sky's own storage with an outcome, activities, decisions, Sky's help,
a Map and a Timeline.
Nothing in the notebook could point at it, and it sat behind an experimental switch.

A person with an open project and a workstream for the same work kept two definitions of it.
The owner's ruling: they are one thing, it is called a project, and a project can hold other projects.

## What this step does

The Projects page is now the Map and Timeline.
Every visible folder directly inside `projects/open` appears there as a project.
The word "workstream" is gone from what a person reads.
Code names, file names, storage paths and the API still say `workstream`; that rename is a later, mechanical step.

## The rule that makes it one thing

**The folder defines the project. The record follows it.**

| The notebook folder says | Sky's record holds |
| --- | --- |
| The name (the folder's name) | Activities, decisions and their results |
| The outcome (the overview's "done" section) | History, Sky's settings and authority |
| The status (which status folder it sits in) | Relationships, sources, reports, card position |

`lib/workstreams/notebookProjects.ts` reads the folders and brings the records in line, one way only.
It runs when the page asks for its list.
Nothing in the notebook is written.

- An open folder seen for the first time gets a record.
  Its identity is the folder's name when that name can be one, so the address reads `/projects/Atlas`.
- An edited overview updates the record's outcome on the next read.
- A folder moved to `hold`, `completed/<year>` or `canceled/<year>` keeps its record, in the matching state.
- A folder that only ever sat in `hold`, `whiteboard` or a closed year is not added.
  The page starts from what is open.

Because the folder defines them, the page refuses to change a folder-backed project's name, outcome or status,
and refuses to delete it.
The server says why and where to change it.
A different value saved here would be undone by the next read, which is worse than a clear refusal.

## What was tried and set aside

- **Copy the overview into the record once, then let the page edit it.**
  That makes two definitions the moment someone edits either one. The one-way rule has no such moment.
- **Require an overview file for a folder to count.**
  Project completion already settled this the other way
  ([open folders](../../../../src/service/handler/explorer/docs/2026-09-06-project-completion-uses-open-folders.md)):
  a visible folder directly inside `projects/open` is a project, named by the folder, overview optional.
  The page follows the same rule through the same helper, `openProjectNames`.
- **Write the page's edits back into the overview.**
  Overviews are hand-written and their headings vary. Rewriting a section safely is its own piece of work.
  It belongs with the step that lets a person close and reshape a project from the page.
- **Add every project in every status folder.**
  Years of closed projects would bury the open ones. A closed folder is read only to follow a project the page
  already knows.
- **Keep the experimental switch as a way back to the old list.**
  Two Projects pages would have kept the split this change removes.

## Names that stay for now

These are saved formats, so they change together in the rename step, with the old form still read:

- Day files link an activity as `/workstreams/<id>?activity=<id>` and keep it in a list named `Workstream Todos`.
  The app opens that address as `/projects/<id>`.
- The automation is named `workstreams` and runs `workstreams:scan`.
- The legacy migration messages name the old `workstreams/` notebook directory, which is what they are about.

## Known limits

- Work started with **Add** on the page still has no notebook folder, so notes cannot point at it yet.
- A folder renamed outside Sky shows up as a new project. The old record keeps its last known name until it is
  removed from the page.
- Pausing, closing and deleting a folder-backed project happen by moving the folder.
