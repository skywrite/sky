import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { makeTempDir } from '#shared/fs/mod.ts'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import dayDir from '#shared/nbfs/dayDir.ts'
import { assert, test } from '#test'
import type { PeopleIndex } from '../people/types.ts'
import {
  type ConversationView,
  isMessagePath,
  joinsDays,
  messageHref,
  messagePathOf,
  messageSlug,
  readAuthor,
  recordingsOf,
} from './conversation.ts'
import { createExplorerRoutes } from './mod.ts'

const OWNER = 'Alex Morgan'
const messages = (day: string) => `time/${dayDir(day)}/actions/messages`

const THREAD = '14-19_slack_Sam-Rivera-to-atlas-launch_Launch-checklist-review'
const THREAD_DAY_1 = `${messages('2026-03-09')}/${THREAD}.md`
const THREAD_DAY_2 = `${messages('2026-03-10')}/07-33_slack_Priya-Shah-to-atlas-launch_Rollback-test-passed.md`
const CHAT_DAY_1 = `${messages('2026-03-09')}/09-02_signal_Jane_Dinner-on-Friday.md`
const CHAT_DAY_2 = `${messages('2026-03-10')}/16-16_signal_Jane_Can-the-launch-move.md`
const CHAT_DAY_3 = `${messages('2026-03-12')}/08-05_signal_Jane_We-are-live.md`
const MAIL_DAY_1 = `${messages('2026-03-03')}/10-12_email_Dana-Whitfield-to-Alex-Morgan_Atlas-pilot-agreement.md`
const MAIL_DAY_2 = `${messages('2026-03-05')}/09-40_email_Alex-Morgan-to-Dana-Whitfield_Atlas-pilot-agreement.md`

const PLAIN = `${messages('2026-03-06')}/slack_Owen-Park-to-atlas-ops_Deploy-window.md`

const FILES: Record<string, string> = {
  [PLAIN]: `---
from: Owen Park
to: "#atlas-ops"
when: 2026-03-06 9:05
medium: Slack
summary: Deploy window moves to Friday
---

# Deploy window moves to Friday

The deploy window moves to Friday at noon.

Tell me if that breaks anything.
`,
  'people/Jane-Doe.md': '---\nname: Jane Doe\ntitle: Head of Product\n---\n',
  'people/Sam-Rivera.md': '---\nname: Sam Rivera\n---\n',
  [THREAD_DAY_1]: `---
from: Sam Rivera
to: "#atlas-launch"
when: 2026-03-09 14:19
medium: Slack
summary: Launch checklist review
follow: 2026-03-09_slack_atlas-launch_Launch-checklist-review
link: https://example.slack.com/archives/C0SAMPLE/p1700000000000100
rel:
  - Jane Doe
tags: Atlas/Launch
attachments:
  - file: launch-checklist-review/rollback-plan.pdf
---

# Launch checklist review

A note kept with the thread.

## Conversation

<a id="message-slack-C0SAMPLE-1700000000-000100"></a>

### 2026-03-09 14:19 - **Sam Rivera**

Checklist status for <b>Thursday</b>. <!-- a marker the reader never sees -->

[rollback-plan.pdf](#attachment-slack-F0SAMPLE1) and [a trap](javascript:alert%281%29)

<a id="message-slack-C0SAMPLE-1700000100-000200"></a>

### 2026-03-09 14:40 - **${OWNER}**

I will read the customer note in the morning.

## Attachments

<a id="attachment-slack-F0SAMPLE1"></a>

### rollback-plan.pdf

[Original file](<launch-checklist-review/rollback-plan.pdf>)
`,
  [THREAD_DAY_2]: `---
from: Priya Shah
to: "#atlas-launch"
when: 2026-03-10 07:33
medium: Slack
summary: Rollback test passed
follow: 2026-03-09_slack_atlas-launch_Launch-checklist-review
previous: 09/actions/messages/${THREAD}
tags: Atlas/Launch; Atlas/Checklist
---

# Rollback test passed

## Conversation

### 2026-03-10 07:33 - **Priya Shah**

Rollback test passed on the second run.

### 2026-03-10 07:40 - **-**

Set the review to Approved.
`,
  [CHAT_DAY_1]: `---
from: Jane Doe
to: ${OWNER}
when: 2026-03-09 09:02
medium: Signal
summary: Are you two still free for dinner on Friday?
chat: "!sample-chat-1:local-signal.example"
---

## 2026-03-09 09:02 - **Jane Doe**

Are you two still free for dinner on Friday?
`,
  [CHAT_DAY_2]: `---
from: Jane Doe
to: ${OWNER}
when: 2026-03-10 16:16
medium: Signal
summary: Can the launch move to Thursday?
previous: 09/actions/messages/09-02_signal_Jane_Dinner-on-Friday
chat: "!sample-chat-1:local-signal.example"
attachments:
  - file: 2026-03-10_Signal_Jane-Doe.m4a
  - file: 2026-03-10_Signal_Jane-Doe.jpg
  - file: 2026-03-10_Signal_Jane-Doe_2.caf
---

## 2026-03-10 16:16 - **Jane Doe**

Can the launch move to Thursday?

## 2026-03-10 16:32 - **${OWNER}**

Thursday is fine with me.

📎 2026-03-10_Signal_Jane-Doe.jpg

## 2026-03-10 25:10 - **Jane Doe** (voice note, 1:10)

🎤 Thank you. One more thing while I have you.

## 2026-03-10 25:12 - **${OWNER}** (voice note, 0:05)

🎤 Noted.
`,
  [CHAT_DAY_3]: `---
from: Jane Doe
to: ${OWNER}
when: 2026-03-12 08:05
medium: Signal
summary: We are live.
previous: 10/actions/messages/16-16_signal_Jane_Can-the-launch-move
chat: "!sample-chat-1:local-signal.example"
---

## 2026-03-12 08:05 - **Jane Doe**

We are live.
`,
  [MAIL_DAY_1]: `---
from: Dana Whitfield
to: ${OWNER}
when: 2026-03-03 10:12
medium: Email
subject: Atlas pilot agreement
summary: Dana sends the first draft of the pilot agreement
threadId: "1700000000000000001"
---

## 2026-03-03 10:12 - **Dana Whitfield**

Attached is our draft of the pilot agreement.
`,
  [MAIL_DAY_2]: `---
from: alex@example.com
to: Dana Whitfield
cc: Leo Brandt
when: 2026-03-05 09:40
medium: Email
subject: "Re: Atlas pilot agreement"
summary: A 60-day term and a named contact
threadId: "1700000000000000001"
---

## 2026-03-05 09:40 - **alex@example.com**

We would like the term at 60 days.
`,
}

async function notebook() {
  const base = await makeTempDir({ prefix: 'sky-conversation-' })
  for (const [file, content] of Object.entries(FILES)) {
    await mkdir(path.dirname(path.join(base, file)), { recursive: true })
    await writeFile(path.join(base, file), content)
  }
  await mkdir(path.join(base, 'orgs'), { recursive: true })
  const dirs = ['people', 'orgs', 'time'].map((name) => path.join(base, name))
  const store = await MarkdownStore.build({ peopleDirs: [dirs[0]!], orgDirs: [dirs[1]!], timeDirs: [dirs[2]!] })
  const jane = { id: 'people/Jane-Doe.md', type: 'person', slug: 'jane-doe', name: 'Jane Doe' }
  const app = createExplorerRoutes({
    markdownBaseDir: base,
    markdownDirs: dirs,
    conversation: {
      timeDir: dirs[2]!,
      store: () => store,
      profiles: () => ({ index: async () => ({ people: [jane], orgs: [] }) as unknown as PeopleIndex }),
      ownerNames: async () => [OWNER, 'Alex'],
      ownerAddresses: async () => ['alex@example.com'],
      sound: { userDataDir: path.join(base, 'user-data') },
    },
  })
  const view = async (file: string) => {
    const day = /(\d{2})-(\d{2})\/actions/.exec(file)!
    const response = await app.request(
      `/conversation?day=2026-${day[1]}-${day[2]}&slug=${encodeURIComponent(messageSlug(file))}`,
    )
    return { status: response.status, view: (await response.json()) as ConversationView }
  }
  return { app, view }
}

test({ name: 'conversation - a message file has its own address under its day' }, () => {
  assert({
    given: 'a message file under a day, a meeting, and a profile',
    should: 'give the page address for the message only',
    actual: [
      isMessagePath(THREAD_DAY_1),
      messageHref(THREAD_DAY_1),
      messageHref(THREAD_DAY_1.replace('/messages/', '/meetings/')),
      messageHref('people/Jane-Doe.md'),
    ],
    expected: [true, `/2026-03-09/messages/${THREAD}`, null, null],
  })
  assert({
    given: 'a day and a slug, and two that are not',
    should: 'name the file under that day, and refuse a bad day or a slug that climbs out',
    actual: [
      messagePathOf('2026-03-09', THREAD, '/nb/time', '/nb'),
      messagePathOf('2026-3-9', THREAD, '/nb/time', '/nb'),
      messagePathOf('2026-03-09', '../x', '/nb/time', '/nb'),
    ],
    expected: [THREAD_DAY_1, null, null],
  })
})

test({ name: 'conversation - a heading says who wrote, and whether it was a voice note' }, () => {
  assert({
    given: 'a name, a voice note with its length, one without, and a heading with no bold',
    should: 'read the name apart from the note',
    actual: [
      readAuthor('**Jane Doe**'),
      readAuthor('**Jane Doe** (voice note, 1:10)'),
      readAuthor('**Jane Doe** (voice memo)'),
      readAuthor('Jane Doe'),
    ],
    expected: [
      { author: 'Jane Doe' },
      { author: 'Jane Doe', voice: { length: '1:10' } },
      { author: 'Jane Doe', voice: { length: null } },
      { author: 'Jane Doe' },
    ],
  })
})

test({ name: 'conversation - threads join their days, messenger chats do not' }, () => {
  assert({
    given: 'Slack, email and messenger media as files write them',
    should: 'join only Slack and email',
    actual: ['Slack', 'slack', 'Email', 'Gmail', 'Signal', 'iMessage', 'WhatsApp', undefined].map(joinsDays),
    expected: [true, true, true, true, false, false, false, false],
  })
})

test({ name: 'conversation - a Slack thread filed over two days reads as one page' }, async () => {
  const { view } = await notebook()
  const second = (await view(THREAD_DAY_2)).view
  const first = (await view(THREAD_DAY_1)).view

  assert({
    given: 'the second day of a thread whose file names the first as previous',
    should: 'show both days oldest first, named for the first day, with the channel and every tag',
    actual: {
      path: second.path,
      title: second.title,
      direct: second.direct,
      channel: second.channel,
      days: second.days.map((day) => [day.day, day.summary, day.href]),
      tags: second.tags,
      neighbors: [second.earlier, second.later],
    },
    expected: {
      path: THREAD_DAY_2,
      title: 'Launch checklist review',
      direct: false,
      channel: '#atlas-launch',
      days: [
        ['2026-03-09', 'Launch checklist review', `/2026-03-09/messages/${THREAD}`],
        ['2026-03-10', 'Rollback test passed', `/2026-03-10/messages/${messageSlug(THREAD_DAY_2)}`],
      ],
      tags: ['Atlas/Launch', 'Atlas/Checklist'],
      neighbors: [[], []],
    },
  })
  assert({
    given: 'the first day of the same thread, whose file alone carries the link to Slack',
    should: 'show the same two days, and the link from either day',
    actual: [first.days.map((day) => day.day), first.link, second.link],
    expected: [
      ['2026-03-09', '2026-03-10'],
      'https://example.slack.com/archives/C0SAMPLE/p1700000000000100',
      'https://example.slack.com/archives/C0SAMPLE/p1700000000000100',
    ],
  })
  assert({
    given: 'the people the files address, the people who wrote, and a workflow that posted under a dash',
    should: 'list the others in the order they appear, and leave out the owner and the name that is no name',
    actual: second.people,
    expected: [{ name: 'Sam Rivera' }, { name: 'Priya Shah' }],
  })
  assert({
    given: 'a rel that names a person with a profile page',
    should: 'link what the thread is about',
    actual: second.about,
    expected: [{ label: 'Jane Doe', href: '/people/jane-doe' }],
  })

  const [sam, mine] = first.days[0]!.messages
  const file = `/docs/_api/file/${messages('2026-03-09')}/launch-checklist-review/rollback-plan.pdf?document=${encodeURIComponent(THREAD_DAY_1)}`
  assert({
    given: "a message from someone else and one of the owner's",
    should: 'read each with its minute and mark only the owner’s as theirs',
    actual: [
      [sam!.time, sam!.author, sam!.mine, sam!.date],
      [mine!.time, mine!.author, mine!.mine, mine!.html],
    ],
    expected: [
      ['14:19', 'Sam Rivera', false, '2026-03-09'],
      ['14:40', OWNER, true, '<p>I will read the customer note in the morning.</p>'],
    ],
  })
  assert({
    given: 'a message with saved HTML, a hidden marker, a file named by its anchor, and an unsafe link',
    should: 'show the HTML as text, drop the marker, link the file itself, and leave the unsafe link as words',
    actual: sam!.html,
    expected: `<p>Checklist status for &lt;b&gt;Thursday&lt;/b&gt;. </p>\n<p><a href="${file.replaceAll('&', '&amp;')}" target="_blank" rel="noreferrer">rollback-plan.pdf</a> and a trap</p>`,
  })
  assert({
    given: 'a file with a title, a note of its own, and attachments',
    should: 'keep the note apart from the messages and list the file once',
    actual: [first.days[0]!.lead, first.days[0]!.files, first.days[1]!.lead],
    expected: ['<p>A note kept with the thread.</p>', [{ name: 'rollback-plan.pdf', href: file }], ''],
  })
})

test({ name: 'conversation - an email thread joins on its thread id and is named for its subject' }, async () => {
  const { view } = await notebook()
  const { view: mail } = await view(MAIL_DAY_2)

  assert({
    given: 'two emails of one thread, neither naming the other as previous',
    should: 'join them, drop the reply prefix from the subject, and mark a message from the owner’s address as theirs',
    actual: {
      title: mail.title,
      days: mail.days.map((day) => day.day),
      people: mail.people.map((person) => person.name),
      mine: mail.days.map((day) => day.messages.map((message) => message.mine)),
    },
    expected: {
      title: 'Atlas pilot agreement',
      days: ['2026-03-03', '2026-03-05'],
      people: ['Dana Whitfield', 'Leo Brandt'],
      mine: [[false], [true]],
    },
  })
})

test({ name: 'conversation - a messenger chat is one day a page, with the days around it' }, async () => {
  const { view } = await notebook()
  const { view: chat } = await view(CHAT_DAY_2)

  assert({
    given: 'the middle day of a chat filed on three days',
    should: 'show that day alone, named for the other person, with the day before and the day after as links',
    actual: {
      title: chat.title,
      direct: chat.direct,
      days: chat.days.map((day) => day.day),
      people: chat.people,
      earlier: chat.earlier,
      later: chat.later,
    },
    expected: {
      title: 'Jane Doe',
      direct: true,
      days: ['2026-03-10'],
      people: [{ name: 'Jane Doe', href: '/people/jane-doe', title: 'Head of Product' }],
      earlier: [
        {
          day: '2026-03-09',
          href: `/2026-03-09/messages/${messageSlug(CHAT_DAY_1)}`,
          title: 'Are you two still free for dinner on Friday?',
        },
      ],
      later: [{ day: '2026-03-12', href: `/2026-03-12/messages/${messageSlug(CHAT_DAY_3)}`, title: 'We are live.' }],
    },
  })
  assert({
    given: 'a voice note sent past midnight of a day that ran late',
    should: 'keep the hour as written, say it is a voice note with its length, and link the author’s profile',
    actual: chat.days[0]!.messages.map((message) => [message.time, message.voice ?? null, message.href ?? null]),
    expected: [
      ['16:16', null, '/people/jane-doe'],
      ['16:32', null, null],
      ['25:10', { length: '1:10' }, '/people/jane-doe'],
      ['25:12', { length: '0:05' }, null],
    ],
  })
  const sound = (file: string) => ({
    src: `/explorer/_api/conversation/sound?path=${encodeURIComponent(CHAT_DAY_2)}&file=${encodeURIComponent(file)}`,
    href: `/docs/_api/file/${messages('2026-03-10')}/${file}`,
  })
  assert({
    given: 'a day that kept a photo named in its message and two recordings named nowhere',
    should: 'give each voice note its recording in the order they were sent, and leave the photo a file',
    actual: chat.days[0]!.messages.map((message) => message.sounds ?? null),
    expected: [null, null, [sound('2026-03-10_Signal_Jane-Doe.m4a')], [sound('2026-03-10_Signal_Jane-Doe_2.caf')]],
  })
  assert({
    given: 'the words of a voice note that plays, and a message that names a photo it kept',
    should: 'drop the mark that only said a recording was there, and keep the photo’s line',
    actual: [chat.days[0]!.messages[2]!.html, chat.days[0]!.messages[1]!.html],
    expected: [
      '<p>Thank you. One more thing while I have you.</p>',
      '<p>Thursday is fine with me.</p>\n<p>📎 2026-03-10_Signal_Jane-Doe.jpg</p>',
    ],
  })
})

test({ name: 'conversation - a recording is matched to its voice note only when the file says which it is' }, () => {
  const words = ['Hello.', '🎤 First note.', '📎 photo.jpg\n\n📎 clip.m4a', '🎤 Second.\n\n🎤 Third.']
  assert({
    given: 'three voice notes with words, a photo and a recording named in a message, and four recordings kept',
    should: 'give the named recording to its message and the others to the voice notes in order',
    actual: recordingsOf(words, ['a.caf', 'photo.jpg', 'clip.m4a', 'b.caf', 'video.mp4', 'c.ogg'], new Map()),
    expected: [[], ['a.caf'], ['clip.m4a'], ['b.caf', 'c.ogg']],
  })
  assert({
    given: 'the same messages when one recording was not kept',
    should: 'guess nothing for the voice notes, and still play the recording a message names',
    actual: recordingsOf(words, ['a.caf', 'photo.jpg', 'clip.m4a', 'b.caf'], new Map()),
    expected: [[], [], ['clip.m4a'], []],
  })
  assert({
    given: 'a Slack voice memo whose words carry the id of its file',
    should: 'play the file that id names',
    actual: recordingsOf(
      ['*(voice memo transcript)*\n\n<!-- voice-memo-transcript:attachment-slack-F0VOICE -->\n\nShip it.', 'Ok.'],
      ['thread/memo.mp4'],
      new Map([['attachment-slack-F0VOICE', 'thread/memo.mp4']]),
    ),
    expected: [['thread/memo.mp4'], []],
  })
})

test({ name: 'conversation - a capture with no dated headings is one message' }, async () => {
  const { view } = await notebook()
  const { view: plain } = await view(PLAIN)

  assert({
    given: 'an older capture: a title line and the words, with who and when only in its front matter',
    should: 'read the words as one message from that person at that time, and keep nothing aside',
    actual: [plain.title, plain.days[0]!.lead, plain.days[0]!.messages],
    expected: [
      'Deploy window moves to Friday',
      '',
      [
        {
          id: 'm-2026-03-06-0',
          date: '2026-03-06',
          time: '09:05',
          author: 'Owen Park',
          mine: false,
          html: '<p>The deploy window moves to Friday at noon.</p>\n<p>Tell me if that breaks anything.</p>',
        },
      ],
    ],
  })
})

test({ name: 'conversation - what is not a message under a day is refused' }, async () => {
  const { app, view } = await notebook()

  assert({
    given: 'no file named, a day with no such message, and a path that is not a message',
    should: 'answer 400, 404 and 404',
    actual: [
      (await app.request('/conversation')).status,
      (await view(`${messages('2026-03-09')}/nothing-here.md`)).status,
      (await app.request('/conversation?path=people/Jane-Doe.md')).status,
    ],
    expected: [400, 404, 404],
  })
})
