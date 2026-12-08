---
created: 2026-12-08
updated: 2026-12-08
---

# A conversation has a page

Until today a saved message was only a file.
In the explorer every message read as a large heading made of a timestamp and a name,
and a thread that ran over several days was several files, each opened on its own.
The ask was a good page for one message file, with a thread's days brought together on it.
A page listing every conversation was ruled out for now.

## Where the page lives

`/<day>/messages/<slug>`, where the slug is the file's name without `.md`:
`/2026-03-10/messages/07-33_slack_Jane-Doe-to-atlas_Launch-review`.
Every day's file of a thread has its own address, and each opens the same page on that day.
The day page's Messages rows and search results go there.
The explorer is unchanged: a typed view never replaces the file's own view, it gets a route
(see `2026-09-27-a-meeting-has-a-page.md`).

## Which files are one page

A day is the notebook's unit, so a conversation is filed a day at a time.
Each day's file names the one before it in `previous:`, and files of one thread share a
`follow:` (Slack, email) or a `threadId:` (email).

- **Slack and email are joined.** A thread starts and ends, so its days read as one page,
  oldest first. The page opens on the day it was reached from, with the earlier days above.
- **Messenger chats are not.** A Signal, iMessage, WhatsApp or Telegram chat is filed a day
  at a time too, and its files carry `previous:` and a shared `chat:`, but the chat never
  ends. Joined, it would be every day ever spent talking to that person in that app.
  Its page is the one day; the nearest days before and after are links in Details.

The medium decides, not the key: `joinsDays` is true for Slack and email only.
A thread never crosses into a chat through a stray `previous:`, nor a chat into a thread.
The index of what links to what is built once per store version (`conversationIndex`).

## What the page shows

The meeting page's frame: the day as the way back, a face with the app's mark in its
corner, a title and one line of who, where and when; Details beside it.
A thread in a channel or an email thread is titled by its subject, the first day's
`summary:`. A direct conversation is titled by the people in it.

Each day is a section: the date, linking to that day; the day file's own `summary:` when
the thread has several days and the summary says more than the title; a link to that
day's notebook file. No text on the page is written by a model.

Messages keep the minute in a left column, as the day page sets a time beside a row.
Other people's are plain text under their name; the owner's are set to the right.
Between two people the other side is named once a day.
An hour past 24 is shown as written.

## What a message may contain

Message bodies come from other people, so they are rendered as text, not as markup:
saved HTML is escaped, a link leads only to the web, the notebook or a file kept with the
notebook, and a remote image is never loaded.
A Slack message names a file by its anchor under `## Attachments`; the page links the
file itself.

The message boundaries come from `parseSlackConversation`, which also reads the dated
`##` headings the other media write. A heading inside a quotation or a code block is not
a message.

## Voice notes

A voice note plays where it was sent, through the app's one player (`web/client/made/`),
so it carries on while the page is read and takes the person's own speed.

A messenger file does not say outright which recording is which voice note.
It lists what it kept in `attachments:`, in the order it arrived; a message names a file it
kept after 📎, and a voice note's words follow 🎤 with no file name.
So the recordings no message names are the voice notes with words, in order (`recordingsOf`).
When the two counts differ, a recording was not kept and nothing says which, so none is
guessed and the voice note is only named.
A Slack voice memo's words carry the id of their file, which needs no counting.

`GET /explorer/_api/conversation/sound?path=&file=` sends the recording, and only a file
the message's own document names.
An iMessage voice note is a `.caf`, which only Safari plays: it is converted once with
ffmpeg and the copy kept in the system's temporary folder, keyed by the file as it is now.
Everything else goes out as saved, in the byte ranges a player asks for.

## Left out

A list of every conversation. Replying from the page is not wanted at all.
