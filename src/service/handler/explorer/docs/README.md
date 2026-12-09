---
created: 2026-08-30
updated: 2026-12-08
---

# Explorer — the notebook's files as pages

Design notes for `src/service/handler/explorer/` and the page it serves,
`web/client/explorer/explorer.tsx`.

## What is built

The explorer is the notebook on the web: a tree in the sidebar, and the
column showing the page the URL names. A page is its path —
`/explorer/projects/Atlas.md` is that file rendered to read (or, after
Edit, open as blocks); `/explorer/projects` is that directory as the
files it holds, one row per entry; `/explorer` itself lists the roots.

- `mod.ts` — the wire types and routes. `GET /explorer/_api/dir` lists
  one level (the roots without `path`, a directory's entries with);
  `GET /explorer/_api/doc` is one file rendered — frontmatter kept
  aside, comments left out, relative images and file links pointed at
  the file API.
- `remove.ts` — Delete, the last item of the ⋯ menu.
  It is available while reading or editing and directly on a meeting's page.
  Editing finishes pending saves before the file moves, so Undo restores the latest edits.
  `POST /explorer/_api/remove` moves the file to the Trash and takes every
  line of its day that links to it off the day file; `POST …/undo` puts
  both back while the toast still holds Undo. See
  `2026-09-25-delete-from-the-menu.md`.
- `web/client/explorer/explorer.tsx` — the tree, the reading column, and the
  editor mount. The column resolves its path as a file first, then as
  a directory, and re-reads whichever it shows every few seconds, so a
  save or a new capture from another session lands in place. The ⋯ menu
  opens with Chat about this…: a new chat with the file's link, under
  its title, waiting in the composer. The chat finds the file through
  its ordinary reading of the notebook — the link is not a pin — so a
  chat set to read nothing will not see it.
- `web/client/explorer/explorerFind.tsx` — find and replace, a box floating over the top right of the open file.
  ⌘F opens it, ⌥⌘F opens it with Replace showing, and the ⋯ menu's Find and replace… does either for anyone who doesn't know the keys.
  The search is `web/client/editor/find.ts`; a replace goes through the editor's `replaceText`.
  Asking for Replace while reading switches to the editor.
- `meeting.ts` — the view behind a meeting's page, `/<day>/meetings/<slug>`.
  `GET /explorer/_api/meeting?day=&slug=` (or `?path=`) answers what the
  file's frontmatter says, resolved: who as profiles with their route,
  title, organization and which meeting this is; when, how long, on what;
  what it is filed under; the meetings before and the first after, chosen
  by what they share with this one, each linked to its own page; tags.
  `meetingHref(path)` is the page's address, used by search results. See
  `2026-09-27-a-meeting-has-a-page.md`.
- `web/client/meetings/meetingPage.tsx` — that page: the person page's header
  above the document, its column beside it, the document's own title line
  and its Time/Date and Attendees sections not drawn twice. The explorer
  is not involved: `/explorer/<path>` shows the same file as written, and
  the page's Edit opens it there with the editor on (`?edit`).
- `conversation.ts` — the view behind a conversation's page, `/<day>/messages/<slug>`.
  `GET /explorer/_api/conversation?day=&slug=` (or `?path=`) answers a message file as
  messages: who wrote each, at what minute, whether the owner did, and the body as safe HTML.
  A Slack or email thread filed over several days comes back whole, oldest day first;
  a messenger chat comes back as its one day, with the days around it as links.
  `messageHref(path)` is the page's address, used by the day page and by search.
  It lives in `lib/notebook/messagePage.ts` with the rule for which files are one thread, so
  `lib/shell/openSavedFiles.ts` can use both: a followed email or a Slack saved item opens on
  this page after capture, once per thread.
  `conversationSound.ts` sends a voice note's recording in a form a browser plays. See
  `2026-12-08-a-conversation-has-a-page.md`.
- `web/client/messages/` — that page: the meeting page's header and Details column, a
  section per day, the owner's messages set to the right. The explorer is not involved:
  `/explorer/<path>` shows each day's file as written, and Edit opens it there.
- `web/client/frontmatter/` — the identity line under the title and
  the rail beside the document: tags, links, what links here, files,
  the outline, the raw YAML behind a switch. The rail's Files section
  lists `attachments:` and, while editing, adds to it — a pad to drop a
  file on, or a dialog of what is beside the document to tick, with a
  way in from this Mac; a brought-in file's original moves in when this
  Mac has it — see `2026-09-02-add-a-file-from-the-rail.md`.

The Add files dialog puts **Not Attached** first and **Attached** below it,
with a count in each heading and alphabetical order within each section.
For a day document, Not Attached means no note in that day references the
file: the dialog uses the same `readListing` response and `listedBy` marks
as the day's Files page. Files attached elsewhere show the referring note
and remain selectable; only files already on the current document are
checked and disabled. Local additions count as attached before autosave.
Other documents use their own attachment list. Headings stay visible while
scrolling their section. See `2026-09-06-attachment-groups-use-the-whole-day.md`.

## The rules it lives by

The Links section uses the shared [record picker](../../links/docs/README.md)
while editing, with readable titles, date/type filters and chat branch context.

- Nothing walks the whole notebook: a directory is listed when it is
  opened, a file read when it is looked at.
- Only what the roots allow: every path is checked against the notebook
  root and the configured directories before anything is read.
- A directory's rows are plain links. The app turns the page in place;
  a middle click still opens a tab.
- The buttons in the header — Edit, the ⋯ menu, and the rail's chevron
  while the rail is folded — belong to a file. A directory's page has none.
- Nothing is deleted outright: Delete is a move to the Trash, undone from
  the toast, and the day whose line pointed at the file lets the line go
  rather than keep a link to nothing.
- Find searches the text a reader sees, block by block, and paints matches with the CSS Custom Highlight API.
  Nothing is added to the page, so the editor's DOM and the selection are untouched.
  In the editor it skips the hidden markdown: a link's address or a `**` never matches.
  A match that hidden syntax splits is left out, because replacing it would break the markup; an escape's backslash goes with the character it escapes.
  The title line and the rail's properties are not searched.
  Replace all is one step on the editor's undo stack, and its toast offers Undo.

## Verified

2026-09-25: Delete in the ⋯ menu — the file to the Trash, its lines off
its day, the page turned to the folder, Undo for a moment. Route unit
tests (5), typecheck and `dev:check`, and a headless run through the menu
and the toast's Undo; see `2026-09-25-delete-from-the-menu.md`.

2026-09-06: Links shares the VS Code extension's project source: visible
folders directly under `projects/open`, named by folder, including ones
without an overview. Other statuses are excluded, and completion stops
after a second slash. See `2026-09-06-project-completion-uses-open-folders.md`.

2026-09-06: completion names and hints occupy separate lines in a bounded,
scrollable menu, with a soft selection highlight and full text on hover.
Selection happens after the menu opens so the first result is visible on
reopening. See `2026-09-06-completion-rows-keep-their-shape.md`.

2026-08-30: directory pages added — a dir URL had answered "There is no
file at…". Route tests (`explorerRoute_test.ts`), typecheck and lint,
plus a live headless-browser run: a directory listed, a row click
opening the file in place, back returning to the listing, the roots at
`/explorer`, and a path that names nothing still saying so.

2026-09-01: the who field's suggestions showed rows of earlier answers on top
of the current one, several people twice. One row per document from the
vocabulary, rows keyed by document, and only an answer to the search so far
shown — see `2026-09-01-ghost-rows-in-the-who-field.md`. Unit tests, then a
headless run against the live service with writes blocked: the dropdown holds
exactly the server's rows and React logs no key warning.

2026-09-01: the panel remembered every completion and name resolution for the
page's life, so a hint could name a state the notebook had left long ago. An
answer now stands in for ten seconds — a burst of typing — and is asked again
after; see `2026-09-01-completion-answers-expire.md`.

2026-09-01: every `when` row read "not a date or a range" in a browser
without `Temporal` — Safari, Firefox, an older Chromium — because the date
helper behind the hint reached for it even for a full date; see
`2026-09-01-when-row-without-temporal.md`.

2026-09-02: a file could be taken off a document's list in the rail but not
put on it. The Files section now carries a pad while editing, and a dialog
of what is beside the document to tick, with a way in from this Mac: the
original moves in when this Mac has it, else a copy lands; either way the
name joins `attachments:` — see `2026-09-02-add-a-file-from-the-rail.md`.
Route and model unit tests, and a headless run through the rail: the dialog
listing the day's files with the listed one marked, a chosen file moved out
of the stand-in Downloads folder and listed, a ticked one listed, bytes from
nowhere copied and listed, Remove unlisting.
