import { assert, test } from '#test'
import { MadeAttempts } from './attempts.ts'
import { aboutOf, attemptView, dayFilesHref, dayLabel, type MadeFacts, placeOf, playLength, viewOf } from './report.ts'

const facts = (present: string[] = []): MadeFacts => ({
  today: '2026-12-06',
  home: '/Users/jane',
  attachmentsRoot: '/data/attachments',
  present: (file) => present.includes(file),
  showable: (file) => /\.(png|pdf)$/.test(file),
  savedChat: (thread) =>
    thread === 'filed'
      ? 'time/2026/W49/12-06/actions/ai-chats/08-40_chat_Board-one-pager.md'
      : thread === 'deleted'
        ? 'time/2026/W49/12-04/actions/ai-chats/11-00_chat_Old-notes.md'
        : null,
  chatFiled: (saved) => !saved.includes('Old-notes'),
  chatOfUrl: (url) =>
    url.endsWith('/f1/edit') ? 'time/2026/W49/12-05/actions/ai-chats/16-10_chat_Launch-budget.md' : null,
  aboutChat: (saved) => (saved.includes('Board-one-pager') ? ['Atlas', 'Jane Doe'] : []),
})

test('a day reads as Today, Yesterday, or its weekday and date', () => {
  assert({
    given: 'today, the day before, a day earlier this year, and a day last year',
    should: 'say Today, Yesterday, the weekday with the date, and add the year only when it differs',
    actual: ['2026-12-06', '2026-12-05', '2026-12-03', '2025-12-31'].map((day) => dayLabel(day, '2026-12-06')),
    expected: ['Today', 'Yesterday', 'Thursday 3 Dec', 'Wednesday 31 Dec 2025'],
  })
})

test('a folder is named the way a person would say it', () => {
  const places = { home: '/Users/jane', attachmentsRoot: '/data/attachments' }
  assert({
    given: 'files on the Desktop, in Downloads, with a day, elsewhere under home, and outside it',
    should: 'name each place plainly',
    actual: [
      placeOf('/Users/jane/Desktop/a.pdf', places),
      placeOf('/Users/jane/Downloads/a.pdf', places),
      placeOf('/data/attachments/2026/12/05/a.png', places),
      placeOf('/Users/jane/Documents/Board/a.pdf', places),
      placeOf('/Volumes/Shared/a.pdf', places),
    ],
    expected: ['the Desktop', 'Downloads', "the day's files", '~/Documents/Board', '/Volumes/Shared'],
  })
})

test('a made thing is shown with its day, its file on disk, and the chat it came from', () => {
  const view = viewOf(
    {
      id: 'a',
      kind: 'image',
      title: 'Beach house invitation',
      action: 'created',
      created: '2026-12-05 09:30',
      ask: 'make an invitation for the beach house weekend',
      thread: 'filed',
      call: 'call-9',
      paths: [
        '/Users/jane/Desktop/gone.png',
        '/data/attachments/2026/12/05/invite.png',
        '/data/attachments/2026/12/05/invite.svg',
      ],
      from: [{ label: 'house.png' }],
      detail: '3 images',
    },
    facts(['/data/attachments/2026/12/05/invite.png', '/data/attachments/2026/12/05/invite.svg']),
  )
  assert({
    given: 'an image whose first file was tidied away while its copies with the day remain',
    should: 'take the first file still on disk as the thing, and show only the files the page can show',
    actual: [view.dayLabel, view.time, view.file, view.shown],
    expected: [
      'Yesterday',
      '09:30',
      { name: 'invite.png', place: "yesterday's files", present: true, folder: '/2026-12-05/files' },
      [1],
    ],
  })
  assert({
    given: 'the same image, made by a chat that has since been filed',
    should: 'carry the thread, the saved chat, who the chat is about, and the tool call that made it',
    actual: [view.chat, view.about, view.from, view.calls],
    expected: [
      { thread: 'filed', saved: 'time/2026/W49/12-06/actions/ai-chats/08-40_chat_Board-one-pager.md', gone: false },
      ['Atlas', 'Jane Doe'],
      [{ label: 'house.png', href: null }],
      ['call-9'],
    ],
  })

  const gone = viewOf(
    {
      id: 'b',
      kind: 'pdf',
      title: 'Old report',
      action: 'created',
      created: '2026-11-02 10:00',
      paths: ['/Users/jane/Desktop/old.pdf'],
    },
    facts(),
  )
  assert({
    given: 'a PDF whose only file is gone, from no chat Sky knows',
    should: 'say where it was, show nothing, and name no chat',
    actual: [gone.file, gone.shown, gone.chat, gone.dayLabel],
    expected: [{ name: 'old.pdf', place: 'the Desktop', present: false, folder: null }, [], null, 'Monday 2 Nov'],
  })

  const sheet = viewOf(
    {
      id: 'c',
      kind: 'spreadsheet',
      title: 'Widget-V2 launch budget',
      action: 'updated',
      created: '2026-12-06 08:00',
      url: 'https://docs.google.com/spreadsheets/d/f1/edit',
      brief: 'Flag anything over 10k',
      history: [
        {
          id: 'c0',
          kind: 'spreadsheet',
          title: 'Widget-V2 launch budget',
          action: 'created',
          created: '2026-12-03 10:00',
          brief: 'Build a budget sheet',
        },
      ],
    },
    facts(),
  )
  assert({
    given: 'a sheet from a day note, changed after it was created',
    should: 'find the chat by the sheet address and tell its history in order',
    actual: [sheet.chat, sheet.file, sheet.history],
    expected: [
      { thread: null, saved: 'time/2026/W49/12-05/actions/ai-chats/16-10_chat_Launch-budget.md', gone: false },
      null,
      [
        {
          created: '2026-12-03 10:00',
          dayLabel: 'Thursday 3 Dec',
          time: '10:00',
          action: 'created',
          ask: 'Build a budget sheet',
        },
      ],
    ],
  })
})

test("a chat's names are who it is for; its links are only what it touched", () => {
  assert({
    given: 'a rel with a person, a project, a file link, an address, a note path, a nested path and a repeat',
    should: 'keep the person and the project, once each',
    actual: aboutOf([
      'Jane Doe',
      'projects/Atlas',
      '[Widget-V2 launch budget](https://docs.google.com/spreadsheets/d/f1/edit)',
      'https://example.com/page',
      'time/2026/W49/12-05/actions/notes/Plan.md',
      'orgs/Northwind/Team',
      'Jane Doe',
    ]),
    expected: ['Jane Doe', 'Atlas'],
  })
})

test('a make in progress and a stopped one each say where they stand', () => {
  const attempts = new MadeAttempts()
  attempts.start({ id: 'call-1', kind: 'pdf', title: 'Atlas kickoff recap', thread: 't1', ask: 'make a recap', at: 1 })
  attempts.start({ id: 'call-2', kind: 'image', title: 'Lighthouse', thread: 't2', at: 2 })
  attempts.stop('call-2', 'The image service turned the request down.')
  assert({
    given: 'one make still running and one that stopped',
    should: 'say the first is being made and why the second stopped',
    actual: [...attempts.list('making'), ...attempts.list('stopped')].map(attemptView),
    expected: [
      {
        id: 'call-1',
        kind: 'pdf',
        title: 'Atlas kickoff recap',
        line: 'Being made now',
        thread: 't1',
        ask: 'make a recap',
      },
      {
        id: 'call-2',
        kind: 'image',
        title: 'Lighthouse',
        line: 'Stopped. The image service turned the request down.',
        thread: 't2',
        ask: null,
      },
    ],
  })

  attempts.start({ id: 'call-3', kind: 'image', title: 'A lighthouse at dusk', thread: 't2', at: 3 })
  attempts.finish('call-3')
  assert({
    given: 'an image made in the same chat after that, this time to the end',
    should: 'take the stopped try off the list, and refuse to dismiss what is not stopped',
    actual: [attempts.list('stopped').length, attempts.dismiss('call-1'), attempts.list('making').length],
    expected: [0, false, 1],
  })
})

test('a podcast says how long it plays and where its parts start', () => {
  const episode = '/Users/jane/Desktop/2026-12-06_091400_Week-49-in-review.m4a'
  const view = viewOf(
    {
      id: 'p',
      kind: 'podcast',
      title: 'Week 49 in review',
      action: 'created',
      created: '2026-12-06 09:14',
      paths: [episode],
      seconds: 542.3,
      parts: [
        { title: 'The week in one line', start: 0 },
        { title: 'What slipped', start: 330.5 },
      ],
    },
    { ...facts([episode]), showable: (file) => file.endsWith('.m4a') },
  )
  assert({
    given: 'a nine-minute episode in two parts, still on the Desktop',
    should: 'say its length at a glance, give the seconds and the parts to the player, and offer the file',
    actual: [view.detail, view.seconds, view.parts, view.shown],
    expected: [
      '9 min',
      542.3,
      [
        { title: 'The week in one line', start: 0 },
        { title: 'What slipped', start: 330.5 },
      ],
      [0],
    ],
  })
  const pdf = viewOf(
    { id: 'q', kind: 'pdf', title: 'Old report', action: 'created', created: '2026-11-02 10:00' },
    facts(),
  )
  assert({
    given: 'a thing that does not play',
    should: 'have no length and no parts',
    actual: [pdf.detail, pdf.seconds, pdf.parts],
    expected: [null, null, []],
  })
  assert({
    given: 'lengths under a minute, just under, and of minutes',
    should: 'say seconds for the short ones and whole minutes after',
    actual: [playLength(0.4), playLength(47), playLength(59.6), playLength(90), playLength(542.3)],
    expected: ['1 s', '47 s', '1 min', '2 min', '9 min'],
  })
})

test('a thing links back to its chat only while that chat is still around', () => {
  const made = (thread: string) =>
    viewOf(
      {
        id: thread,
        kind: 'pdf',
        title: 'Atlas board one-pager',
        action: 'created',
        created: '2026-12-06 08:42',
        thread,
      },
      facts(),
    ).chat
  assert({
    given: 'a thing from a saved chat, one whose saved chat was deleted since, and one whose chat was never saved',
    should: 'link to the first, say the second is gone without a link, and know only the thread of the third',
    actual: [made('filed'), made('deleted'), made('temporary')],
    expected: [
      { thread: 'filed', saved: 'time/2026/W49/12-06/actions/ai-chats/08-40_chat_Board-one-pager.md', gone: false },
      { thread: 'deleted', saved: null, gone: true },
      { thread: 'temporary', saved: null, gone: false },
    ],
  })
})

test('a thing kept with a day names the day and leads to that day’s files', () => {
  const places = { home: '/Users/jane', attachmentsRoot: '/data/attachments', today: '2026-12-06' }
  assert({
    given: 'files kept with today, with yesterday and with an earlier day',
    should: 'say whose files they are with',
    actual: [
      placeOf('/data/attachments/2026/12/06/sky-made/a.pdf', places),
      placeOf('/data/attachments/2026/12/05/sky-made/a.pdf', places),
      placeOf('/data/attachments/2026/12/03/a.png', places),
    ],
    expected: ["today's files", "yesterday's files", 'the files of Thursday 3 Dec'],
  })
  assert({
    given: 'a file in a day’s Sky Made folder, one in a folder with a space in its name, and one on the Desktop',
    should: 'give the page of that folder in the day’s files, and none for the Desktop',
    actual: [
      dayFilesHref('/data/attachments/2026/12/06/sky-made/a.pdf', '/data/attachments'),
      dayFilesHref('/data/attachments/2026/12/06/photo sets/raw/a.heic', '/data/attachments'),
      dayFilesHref('/Users/jane/Desktop/a.pdf', '/data/attachments'),
    ],
    expected: ['/2026-12-06/files/sky-made', '/2026-12-06/files/photo%20sets/raw', null],
  })
  const view = viewOf(
    {
      id: 'p',
      kind: 'podcast',
      title: 'Week 49 in review',
      action: 'created',
      created: '2026-12-06 09:14',
      paths: ['/data/attachments/2026/12/06/sky-made/2026-12-06_091400_Week-49-in-review.m4a'],
    },
    facts(['/data/attachments/2026/12/06/sky-made/2026-12-06_091400_Week-49-in-review.m4a']),
  )
  assert({
    given: 'an episode kept in today’s Sky Made folder',
    should: 'say it is with today’s files and lead to that folder',
    actual: view.file,
    expected: {
      name: '2026-12-06_091400_Week-49-in-review.m4a',
      place: "today's files",
      present: true,
      folder: '/2026-12-06/files/sky-made',
    },
  })
})
