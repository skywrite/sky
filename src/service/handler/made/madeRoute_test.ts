import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { MadeReportView } from '#lib/made/report.ts'
import { dayAttachmentsDir } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { madeFixture, SHEET } from './testHelpers.ts'

const fixture = () => madeFixture()

test('Sky Made — the page is the app shell and its list is under _api', async () => {
  const f = await fixture()
  try {
    const page = await f.app.request('http://localhost/made')
    const unknown = await f.get('/nothing-here')
    assert({
      given: 'a request for the page and one for a route the API does not have',
      should: 'serve the client shell under its own title, and a JSON 404 in place of the shell',
      actual: [
        page.status,
        (await page.text()).includes('<title>sky · Sky Made</title>'),
        unknown.status,
        unknown.headers.get('content-type')?.includes('json'),
      ],
      expected: [200, true, 404, true],
    })
  } finally {
    await f.dispose()
  }
})

test("Sky Made — the list joins Sky's records with the notes makers left in the days", async () => {
  const f = await fixture()
  try {
    const response = await f.get('/list')
    const report = (await response.json()) as MadeReportView
    assert({
      given: 'a record of a PDF, an image note and a mission note',
      should: 'list all three newest first, under the day each was made, and never cache the answer',
      actual: [
        response.headers.get('cache-control'),
        report.items.map((item) => [item.kind, item.title, item.dayLabel, item.time]),
      ],
      expected: [
        'no-store',
        [
          ['pdf', 'Atlas board one-pager', 'Today', '08:42'],
          ['image', 'Beach house invitation', 'Yesterday', '09:30'],
          ['spreadsheet', 'Widget-V2 launch budget', 'Thursday 3 Dec', '16:20'],
        ],
      ],
    })

    const [pdf, image, sheet] = report.items
    assert({
      given: 'the PDF a chat made, since filed',
      should: 'carry the words that asked for it, the chat by its thread and its file, and the PDF on the Desktop',
      actual: [pdf?.ask, pdf?.chat, pdf?.file, pdf?.shown],
      expected: [
        'turn the Q4 numbers into a one-pager for the board',
        { thread: 'thread-1', saved: 'time/2026/W49/12-06/actions/ai-chats/08-40_chat_Board-one-pager.md' },
        { name: 'atlas-board-one-pager.pdf', place: 'the Desktop', present: true },
        [0],
      ],
    })
    assert({
      given: 'the image from a day note, one of whose two files was tidied away',
      should: 'show the file that remains and give the prompt in place of the words Sky never heard',
      actual: [image?.ask, image?.brief, image?.file?.name, image?.shown, image?.detail],
      expected: [null, 'An invitation for the beach house weekend', 'beach-house-invitation.png', [0], '2 images'],
    })
    assert({
      given: 'the sheet from a mission note, which a saved chat links to',
      should: 'find that chat by the sheet address, who the chat is about, and the doc the mission read',
      actual: [sheet?.url, sheet?.chat, sheet?.about, sheet?.from],
      expected: [
        SHEET,
        { thread: null, saved: f.chat },
        ['Widget-V2', 'Maria Alvarez'],
        [{ label: 'Launch notes', href: 'https://docs.google.com/document/d/f3/edit' }],
      ],
    })

    const counts = [
      await f.get('/count'),
      await f.get('/count?since=2026-12-05%2009:30'),
      await f.get('/count?since=2026-12-06%2008:42'),
    ]
    assert({
      given: 'a browser that never opened the page, one that last saw the image, and one that saw everything',
      should: 'count nothing new, then the PDF, then nothing',
      actual: await Promise.all(counts.map((count) => count.json())),
      expected: [
        { total: 3, fresh: 0 },
        { total: 3, fresh: 1 },
        { total: 3, fresh: 0 },
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('Sky Made — a file is shown in place, revealed on request, and never guessed at', async () => {
  const f = await fixture()
  try {
    const report = (await (await f.get('/list')).json()) as MadeReportView
    const image = report.items.find((item) => item.kind === 'image')!
    const shown = await f.get(`/file/${encodeURIComponent(f.record.id)}`)
    const picture = await f.get(`/file/${encodeURIComponent(image.id)}?n=0`)
    assert({
      given: 'the PDF and the image that is still on disk',
      should: 'serve each inline with its type',
      actual: [
        shown.status,
        shown.headers.get('content-type'),
        await shown.text(),
        picture.headers.get('content-type'),
      ],
      expected: [200, 'application/pdf', 'pdf bytes', 'image/png'],
    })

    const gone = await f.get(`/file/${encodeURIComponent(image.id)}?n=1`)
    const unknown = await f.get('/file/no-such-thing')
    const sheet = await f.get(
      `/file/${encodeURIComponent(report.items.find((item) => item.kind === 'spreadsheet')!.id)}`,
    )
    const malformed = await f.get(`/file/${encodeURIComponent(image.id)}?n=-1`)
    assert({
      given: 'a file that was tidied away, an unknown thing, a thing that lives outside this Mac, and a bad position',
      should: 'answer each with a plain 404 or 400 and no file',
      actual: [
        gone.status,
        unknown.status,
        sheet.status,
        malformed.status,
        ((await gone.json()) as { message: string }).message,
      ],
      expected: [404, 404, 404, 400, 'Sky has no file to show for this.'],
    })

    const pictured = await f.get(`/preview/${encodeURIComponent(f.record.id)}`)
    const unpictured = await f.get(`/preview/${encodeURIComponent(image.id)}`)
    assert({
      given: 'a look at the PDF, and at a thing that is not a PDF',
      should: "serve a picture of the PDF's first page, and say there is none for the other",
      actual: [pictured.status, pictured.headers.get('content-type'), f.pictured, unpictured.status],
      expected: [200, 'image/png', [f.pdf], 404],
    })

    const crossSite = await f.post(`/reveal/${encodeURIComponent(f.record.id)}`, { origin: 'https://example.com' })
    const revealed = await f.post(`/reveal/${encodeURIComponent(f.record.id)}`)
    const nothing = await f.post('/reveal/no-such-thing')
    assert({
      given: 'a reveal from another site, one from Sky, and one for an unknown thing',
      should: 'refuse the first, show the PDF in the Finder for the second, and say there is nothing for the third',
      actual: [crossSite.status, revealed.status, f.revealed, nothing.status],
      expected: [403, 200, [f.pdf], 404],
    })
  } finally {
    await f.dispose()
  }
})

test('Sky Made — what is being made and what stopped are listed until done or dismissed', async () => {
  const f = await fixture()
  try {
    f.attempts.start({
      id: 'call-1',
      kind: 'pdf',
      title: 'Atlas kickoff recap',
      thread: 'thread-2',
      ask: 'make a recap',
      at: 1,
    })
    f.attempts.start({ id: 'call-2', kind: 'image', title: 'Lighthouse', thread: 'thread-3', at: 2 })
    f.attempts.stop('call-2', 'The image service turned the request down.')
    const report = (await (await f.get('/list')).json()) as MadeReportView
    assert({
      given: 'one make running and one that stopped',
      should: 'list each with its line',
      actual: [
        report.making.map((attempt) => [attempt.title, attempt.line]),
        report.stopped.map((attempt) => [attempt.title, attempt.line]),
      ],
      expected: [
        [['Atlas kickoff recap', 'Being made now']],
        [['Lighthouse', 'Stopped. The image service turned the request down.']],
      ],
    })

    const dismissed = await f.post('/dismiss/call-2')
    const again = await f.post('/dismiss/call-2')
    assert({
      given: 'the stopped make dismissed twice',
      should: 'take it off the list the first time and find nothing the second',
      actual: [await dismissed.json(), await again.json(), f.attempts.list('stopped').length],
      expected: [{ dismissed: true }, { dismissed: false }, 0],
    })
  } finally {
    await f.dispose()
  }
})

test('Sky Made — a picture tidied off the Desktop is found with its day, where a chat keeps its copy', async () => {
  const f = await madeFixture(async ({ attachments }) => {
    const withDay = path.join(attachments, dayAttachmentsDir(new PlainDate('2026-12-05')))
    await mkdir(withDay, { recursive: true })
    await writeFile(path.join(withDay, 'tidied-away.png'), 'the copy kept with the day')
  })
  try {
    const report = (await (await f.get('/list')).json()) as MadeReportView
    const image = report.items.find((item) => item.kind === 'image')!
    const copy = await f.get(`/file/${encodeURIComponent(image.id)}?n=1`)
    assert({
      given: 'an image run whose second file left the Desktop while its copy stayed with the day',
      should: 'show both files and serve the copy for the second',
      actual: [image.shown, image.file?.place, copy.status, await copy.text()],
      expected: [[0, 1], 'the Desktop', 200, 'the copy kept with the day'],
    })
  } finally {
    await f.dispose()
  }
})

test('Sky Made — a podcast is sent in the ranges a player asks for', async () => {
  const f = await madeFixture(async ({ desktop, store }) => {
    const episode = path.join(desktop, '2026-12-06_091400_Week-49-in-review.m4a')
    await writeFile(episode, '0123456789')
    await store.add({
      kind: 'podcast',
      title: 'Week 49 in review',
      action: 'created',
      created: '2026-12-06 09:14',
      at: 2,
      thread: 'thread-2',
      call: 'call-2',
      paths: [episode],
      seconds: 542.3,
      parts: [
        { title: 'The week in one line', start: 0 },
        { title: 'What slipped', start: 330.5 },
      ],
      tool: 'ai_podcast',
    })
  })
  try {
    const report = (await (await f.get('/list')).json()) as MadeReportView
    const podcast = report.items.find((item) => item.kind === 'podcast')!
    assert({
      given: 'a recorded episode among what Sky has made',
      should: 'list it with its length, its parts and a file the page can play',
      actual: [podcast.title, podcast.detail, podcast.seconds, podcast.parts.length, podcast.shown],
      expected: ['Week 49 in review', '9 min', 542.3, 2, [0]],
    })

    const url = `http://localhost/made/_api/file/${encodeURIComponent(podcast.id)}`
    const whole = await f.app.request(url)
    assert({
      given: 'a request for the whole episode',
      should: 'send it as sound and say ranges are welcome',
      actual: [whole.status, whole.headers.get('content-type'), whole.headers.get('accept-ranges'), await whole.text()],
      expected: [200, 'audio/mp4', 'bytes', '0123456789'],
    })
    const byCall = await f.app.request('http://localhost/made/_api/call/call-2', { redirect: 'manual' })
    const noCall = await f.get('/call/no-such-call')
    assert({
      given: 'a chat asking for what one of its tool calls made, and for a call that made nothing',
      should: 'lead the first to the episode and answer the second with a plain 404',
      actual: [byCall.status, byCall.headers.get('location') === new URL(url).pathname, noCall.status],
      expected: [302, true, 404],
    })
    const middle = await f.app.request(url, { headers: { range: 'bytes=2-5' } })
    assert({
      given: 'a request for four bytes from the middle, as a player jumping to a part makes',
      should: 'send only those bytes and say where they sit in the whole',
      actual: [
        middle.status,
        middle.headers.get('content-range'),
        middle.headers.get('content-type'),
        await middle.text(),
      ],
      expected: [206, 'bytes 2-5/10', 'audio/mp4', '2345'],
    })
  } finally {
    await f.dispose()
  }
})
