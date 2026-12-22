// Run with `bun test service/handler/http-message-page-e2e_test.ts` (a real browser).
import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import sharp from 'sharp'
import { createSlackEmojiStore } from '#lib/emoji/mod.ts'
import dayDir from '#shared/nbfs/dayDir.ts'
import { env } from '#shared/sys/mod.ts'
import { assert, test } from '#test'
import { runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const OWNER = 'Alex Morgan'
const messages = (day: string) => `time/${dayDir(day)}/actions/messages`

const THREAD = '14-19_slack_Sam-Rivera-to-atlas-launch_Launch-checklist-review'
const THREAD_DAY_1 = `${messages('2026-03-09')}/${THREAD}.md`
const SECOND = '07-33_slack_Sam-Rivera-to-atlas-launch_Rollback-test-passed'
const THREAD_DAY_2 = `${messages('2026-03-10')}/${SECOND}.md`
const CHAT_1 = '09-02_signal_Jane_Dinner-on-Friday'
const CHAT_2 = '16-16_signal_Jane_Can-the-launch-move'
const CHAT_3 = '08-05_signal_Jane_We-are-live'

const VOICE_NOTE = '2026-03-10_Signal_Jane-Doe.wav'
const SLACK_IMG_1 = 'launch-checklist-review/architecture_diagram.png'
const SLACK_PDF = 'launch-checklist-review/rollback-plan.pdf'
const SLACK_IMG_2 = 'rollback-test-passed/status_chart.png'
const SIGNAL_IMG = '2026-03-10_Signal_whiteboard.png'

/** A crisp synthetic diagram PNG for visual thumbnail and lightbox checks. */
function sampleDiagramPng(width: number, height: number, fill: string, accent: string, title: string): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="100%" height="100%" fill="${fill}"/>
    <rect x="64" y="64" width="${width - 128}" height="${height - 128}" rx="28" fill="#ffffff" stroke="${accent}" stroke-width="6"/>
    <rect x="116" y="136" width="${Math.round(width * 0.36)}" height="96" rx="16" fill="${accent}" opacity="0.18"/>
    <rect x="${Math.round(width * 0.54)}" y="136" width="${Math.round(width * 0.32)}" height="96" rx="16" fill="${accent}" opacity="0.32"/>
    <rect x="116" y="292" width="${width - 232}" height="${height - 416}" rx="20" fill="${fill}"/>
    <text x="${Math.round(width / 2)}" y="${Math.round(height / 2 + 80)}" text-anchor="middle" font-family="sans-serif" font-size="44" font-weight="600" fill="${accent}">${title}</text>
  </svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
}

/** A third of a second of silence, as a recording every browser plays. */
function silentWav(): Buffer {
  const rate = 8000
  const data = Math.round(rate * 0.3) * 2
  const wav = Buffer.alloc(44 + data)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(36 + data, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(data, 40)
  return wav
}

const explorer = (file: string) => `/explorer/${file.split('/').map(encodeURIComponent).join('/')}`

const FILES: Record<string, string> = {
  'me/about.md': `---\nname: ${OWNER}\n---\n`,
  'people/Jane-Doe.md': '---\nname: Jane Doe\ntitle: Head of Product\n---\n',
  'people/Sam-Rivera.md': '---\nname: Sam Rivera\ntitle: Engineering Lead\n---\n',
  [THREAD_DAY_1]: `---
from: Sam Rivera
to: "#atlas-launch"
when: 2026-03-09 14:19
medium: Slack
summary: Launch checklist review
follow: 2026-03-09_slack_atlas-launch_Launch-checklist-review
link: https://example.slack.com/archives/C0SAMPLE/p1700000000000100
tags: Atlas/Launch
attachments:
  - file: ${SLACK_IMG_1}
  - file: ${SLACK_PDF}
---

# Launch checklist review

## Conversation

### 2026-03-09 14:19 - **Sam Rivera**

Checklist status for Thursday:

- Rollback test: one run left
- Customer note: drafted, needs a read

[architecture\\_diagram.png](#attachment-slack-F0IMG1)

[rollback-plan.pdf](#attachment-slack-F0PDF1)

### 2026-03-09 14:31 - **Priya Shah**

Onboarding copy is on track.

### 2026-03-09 14:40 - **${OWNER}**

I will read the customer note in the morning.

## Attachments

<a id="attachment-slack-F0IMG1"></a>

### architecture\\_diagram.png

[Original file](<${SLACK_IMG_1}>)

<a id="attachment-slack-F0PDF1"></a>

### rollback-plan.pdf

[Original file](<${SLACK_PDF}>)
`,
  [THREAD_DAY_2]: `---
from: Sam Rivera
to: "#atlas-launch"
when: 2026-03-10 07:33
medium: Slack
summary: Rollback test passed
follow: 2026-03-09_slack_atlas-launch_Launch-checklist-review
previous: 09/actions/messages/${THREAD}
tags: Atlas/Launch
attachments:
  - file: ${SLACK_IMG_2}
---

# Rollback test passed

## Conversation

### 2026-03-10 07:33 - **Sam Rivera**

Rollback test passed on the second run.

[status\\_chart.png](#attachment-slack-F0IMG2)

### 2026-03-10 08:08 - **${OWNER}**

Customer note looks good. Two small edits, then send it.

## Attachments

<a id="attachment-slack-F0IMG2"></a>

### status\\_chart.png

[Original file](<${SLACK_IMG_2}>)
`,
  [`${messages('2026-03-09')}/${CHAT_1}.md`]: `---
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
  [`${messages('2026-03-10')}/${CHAT_2}.md`]: `---
from: Jane Doe
to: ${OWNER}
when: 2026-03-10 16:16
medium: Signal
summary: Can the launch move to Thursday?
previous: 09/actions/messages/${CHAT_1}
chat: "!sample-chat-1:local-signal.example"
attachments:
  - file: ${VOICE_NOTE}
  - file: ${SIGNAL_IMG}
---

## 2026-03-10 16:16 - **Jane Doe**

Can the launch move to Thursday?

## 2026-03-10 16:32 - **${OWNER}**

Thursday is fine with me.

📎 ${SIGNAL_IMG}

## 2026-03-10 16:42 - **Jane Doe** (voice note, 1:10)

🎤 Thank you. One more thing while I have you.
`,
  [`${messages('2026-03-12')}/${CHAT_3}.md`]: `---
from: Jane Doe
to: ${OWNER}
when: 2026-03-12 08:05
medium: Signal
summary: We are live.
previous: 10/actions/messages/${CHAT_2}
chat: "!sample-chat-1:local-signal.example"
---

## 2026-03-12 08:05 - **Jane Doe**

We are live.
`,
}

test(
  {
    name: 'message page — a thread filed over two days is one page, a messenger chat is one day, the explorer keeps the file',
    timeout: 90000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: '# Notes\n',
        tempPrefix: 'sky-message-page-',
        files: FILES,
        store: true,
        people: true,
        day: true,
        // The owner is who the notebook's about page says: their messages are told from everyone else's.
        chat: (base) => ({
          createSession: () => Promise.reject(new Error('a test never opens a chat')),
          timeDir: path.join(base, 'time'),
          aboutMePath: path.join(base, 'me', 'about.md'),
        }),
      },
      async ({ page, origin, errors, file }) => {
        // The voice note and image attachments, kept where each message's document names them.
        const notebook = path.resolve(path.dirname(file), '..')
        await mkdir(path.join(notebook, messages('2026-03-09'), 'launch-checklist-review'), { recursive: true })
        await mkdir(path.join(notebook, messages('2026-03-10'), 'rollback-test-passed'), { recursive: true })
        await writeFile(
          path.join(notebook, messages('2026-03-09'), SLACK_IMG_1),
          await sampleDiagramPng(1200, 800, '#eef4fb', '#355c8a', 'Atlas Architecture'),
        )
        await writeFile(path.join(notebook, messages('2026-03-09'), SLACK_PDF), 'Synthetic PDF bytes')
        await writeFile(
          path.join(notebook, messages('2026-03-10'), SLACK_IMG_2),
          await sampleDiagramPng(900, 900, '#eef7f2', '#266d52', 'Rollback Status'),
        )
        await writeFile(path.join(notebook, messages('2026-03-10'), VOICE_NOTE), silentWav())
        await writeFile(
          path.join(notebook, messages('2026-03-10'), SIGNAL_IMG),
          await sampleDiagramPng(800, 600, '#f7f3eb', '#7a5926', 'Whiteboard Notes'),
        )
        // The temporary notebook has no calendar; the day's schedule is scripted.
        await page.route('**/day/*/schedule', (route) =>
          route.fulfill({ json: { read: true, errors: [], meetings: [] } }),
        )
        const shots = env.get('SKY_MESSAGE_SCREENSHOTS')
        if (shots) await mkdir(shots, { recursive: true })
        const capture = async (name: string) => {
          if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) })
        }
        const conv = page.locator('.sky-conv')
        const scrollTop = () => page.locator('.sky-scroll').evaluate((el) => Math.round(el.scrollTop))

        // --- from the day page, onto the second day of the thread
        await page.setViewportSize({ width: 1440, height: 700 })
        await page.goto(`${origin}/2026-03-10`)
        const row = page.locator('.sky-message-title', { hasText: 'Rollback test passed' })
        await row.waitFor()
        const href = await row.getAttribute('href')
        await row.click()
        await conv.locator('.sky-conv-day').nth(1).waitFor()
        await page.locator('.sky-conv-days a[data-current="true"]').waitFor()
        assert({
          given: "the day page's row for a thread's second day",
          should: 'open the conversation page at that day in place, with both days on it',
          actual: {
            href,
            path: new URL(page.url()).pathname,
            title: await page.title(),
            heading: await conv.locator('h1').innerText(),
            line: await conv.locator('.sky-conv-header p').innerText(),
            days: await conv.locator('.sky-conv-day h2').allInnerTexts(),
            summaries: await conv.locator('.sky-conv-day-head p').allInnerTexts(),
            inView: await page.locator('.sky-conv-days a[data-current="true"]').innerText(),
            startsBelowTheFirstDay: (await scrollTop()) > 0,
            // The last day is short, yet its heading reaches the top of the column.
            openedDayAtTheTop: await conv
              .locator('.sky-conv-day')
              .nth(1)
              .evaluate((section) => {
                const scroller = section.closest('.sky-scroll')!
                return Math.abs(section.getBoundingClientRect().top - scroller.getBoundingClientRect().top) <= 2
              }),
          },
          expected: {
            href: `/2026-03-10/messages/${SECOND}`,
            path: `/2026-03-10/messages/${SECOND}`,
            title: 'sky · Launch checklist review',
            heading: 'Launch checklist review',
            line: 'Sam Rivera and Priya Shah in #atlas-launch on Slack, Monday Mar 9 to Tuesday Mar 10',
            days: ['Monday, March 9', 'Tuesday, March 10'],
            summaries: ['Rollback test passed'],
            inView: 'Rollback test passed',
            startsBelowTheFirstDay: true,
            openedDayAtTheTop: true,
          },
        })
        assert({
          given: "messages from two other people and the owner's own",
          should: "name the others at each turn and set the owner's apart without a name",
          actual: {
            names: await conv.locator('.sky-conv-who').allInnerTexts(),
            mine: await conv.locator('.sky-conv-turn[data-side="mine"] .sky-conv-bubble').allInnerTexts(),
            times: await conv.locator('.sky-conv-msg > time').allInnerTexts(),
            slack: await page.getByRole('link', { name: 'Open in Slack', exact: true }).getAttribute('href'),
          },
          expected: {
            names: ['Sam Rivera', 'Priya Shah', 'Sam Rivera'],
            mine: [
              'I will read the customer note in the morning.',
              'Customer note looks good. Two small edits, then send it.',
            ],
            times: ['14:19', '14:31', '14:40', '07:33', '08:08'],
            slack: 'https://example.slack.com/archives/C0SAMPLE/p1700000000000100',
          },
        })
        await capture('thread-second-day')

        // --- another day of the same thread, from Details
        await page.locator('.sky-conv-days a', { hasText: 'Launch checklist review' }).click()
        await page.waitForURL(`${origin}/2026-03-09/messages/${THREAD}`)
        await page.locator('.sky-conv-days a[data-current="true"]', { hasText: 'Launch checklist review' }).waitFor()
        assert({
          given: 'the first day chosen in Details',
          should: 'turn to that day’s address and start at the top, with the same two days on the page',
          actual: [await scrollTop(), await conv.locator('.sky-conv-day').count(), await page.title()],
          expected: [0, 2, 'sky · Launch checklist review'],
        })
        await capture('thread-first-day')

        // --- image thumbnails in messages: compact in the thread, larger in the lightbox on click
        const firstThumb = conv.locator('.sky-conv-thumb').first()
        await firstThumb.locator('img').waitFor()
        await page.waitForFunction(() => {
          const imgs = [...document.querySelectorAll<HTMLImageElement>('.sky-conv-thumb img')]
          return imgs.length === 2 && imgs.every((img) => img.complete && img.naturalWidth > 0)
        })
        const thumbBox = await firstThumb.locator('img').boundingBox()
        const buttonBox = await firstThumb.boundingBox()
        assert({
          given: 'a Slack thread with two image attachments and a PDF attachment',
          should: 'render the images as compact decoded thumbnails and keep the PDF as a link',
          actual: {
            thumbs: await conv.locator('.sky-conv-thumb img').count(),
            naturalWidths: await conv
              .locator('.sky-conv-thumb img')
              .evaluateAll((imgs) => imgs.map((img) => (img as HTMLImageElement).naturalWidth)),
            thumbFitsBounds: Boolean(
              thumbBox && thumbBox.width > 80 && thumbBox.width <= 285 && thumbBox.height <= 225,
            ),
            buttonWrapsImageTightly: Boolean(thumbBox && buttonBox && Math.abs(buttonBox.width - thumbBox.width) <= 4),
            pdfLinkCount: await conv.locator('.sky-conv-words a', { hasText: 'rollback-plan.pdf' }).count(),
            imageLinkInProseCount: await conv
              .locator('.sky-conv-words a', { hasText: 'architecture_diagram.png' })
              .count(),
          },
          expected: {
            thumbs: 2,
            naturalWidths: [1200, 900],
            thumbFitsBounds: true,
            buttonWrapsImageTightly: true,
            pdfLinkCount: 1,
            imageLinkInProseCount: 0,
          },
        })

        // Clicking a thumbnail opens a larger view in the lightbox, with arrow navigation across images.
        await firstThumb.click()
        const lightbox = page.locator('.sky-conv-lightbox-modal')
        await lightbox.locator('.sky-conv-lightbox-stage img').waitFor()
        await page.waitForFunction(() => {
          const content = document.querySelector<HTMLElement>('.sky-conv-lightbox-modal .sky-dialog-content')
          const img = document.querySelector<HTMLImageElement>('.sky-conv-lightbox-stage img')
          return Boolean(
            content && Number(getComputedStyle(content).opacity) > 0.99 && img && img.complete && img.naturalWidth > 0,
          )
        })
        const bigBox = await lightbox.locator('.sky-conv-lightbox-stage img').boundingBox()
        const actionsBox = await lightbox.locator('.sky-conv-lightbox-actions').boundingBox()
        const modalBox = await lightbox.locator('.sky-dialog-content').boundingBox()
        const originalHref = await lightbox
          .getByRole('link', { name: 'Open original', exact: true })
          .getAttribute('href')
        assert({
          given: 'a thumbnail clicked in the conversation',
          should:
            'open the lightbox with a bigger decoded image, visible actions, the filename title, and an Open original link',
          actual: {
            title: await lightbox.locator('.sky-dialog-title').innerText(),
            count: await lightbox.locator('.sky-conv-lightbox-count').innerText(),
            biggerThanThumb: Boolean(bigBox && thumbBox && bigBox.width > thumbBox.width * 1.5),
            actionsUnclipped: Boolean(
              actionsBox && modalBox && actionsBox.y + actionsBox.height <= modalBox.y + modalBox.height,
            ),
            originalEndsWithPng: Boolean(originalHref && originalHref.includes('architecture_diagram.png')),
            pageTitle: await page.title(),
          },
          expected: {
            title: 'architecture_diagram.png',
            count: '1 of 2',
            biggerThanThumb: true,
            actionsUnclipped: true,
            originalEndsWithPng: true,
            pageTitle: 'sky · Launch checklist review',
          },
        })
        await capture('thread-lightbox')
        await page.keyboard.press('ArrowRight')
        await lightbox.locator('.sky-dialog-title', { hasText: 'status_chart.png' }).waitFor()
        assert({
          given: 'ArrowRight pressed in the multi-image lightbox',
          should: 'advance to the second image in the conversation',
          actual: [
            await lightbox.locator('.sky-dialog-title').innerText(),
            await lightbox.locator('.sky-conv-lightbox-count').innerText(),
          ],
          expected: ['status_chart.png', '2 of 2'],
        })
        await page.keyboard.press('Escape')
        await lightbox.locator('.sky-conv-lightbox-stage').waitFor({ state: 'detached' })

        // Text selection inside a message survives a background refresh (RenderedHtml keeps DOM nodes intact).
        const selectedBefore = await page.evaluate(() => {
          const p = document.querySelector('.sky-conv-words p')!
          const range = document.createRange()
          range.selectNodeContents(p)
          const sel = window.getSelection()!
          sel.removeAllRanges()
          sel.addRange(range)
          return sel.toString()
        })
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await page.waitForTimeout(200)
        const selectedAfter = await page.evaluate(() => window.getSelection()?.toString() ?? '')
        assert({
          given: 'selected message text across a focus-triggered conversation refresh',
          should: 'preserve the reader’s selection intact',
          actual: selectedAfter,
          expected: selectedBefore,
        })

        // --- the file itself, as written
        await page.locator('.sky-conv-day-file').first().click()
        await page.waitForURL(`${origin}${explorer(THREAD_DAY_1)}`)
        await page.locator('.sky-doc-body h3').first().waitFor()
        assert({
          given: 'the day’s notebook file opened from its section',
          should: 'show the markdown as written in the explorer, headings and all',
          actual: await page.locator('.sky-doc-body h3').allInnerTexts(),
          expected: [
            '2026-03-09 14:19 - Sam Rivera',
            '2026-03-09 14:31 - Priya Shah',
            `2026-03-09 14:40 - ${OWNER}`,
            'architecture_diagram.png',
            'rollback-plan.pdf',
          ],
        })

        // --- a messenger chat: one day a page
        await page.goto(`${origin}/2026-03-10/messages/${CHAT_2}`)
        await conv.locator('.sky-conv-day').waitFor()
        const rail = page.locator('.sky-conv-rail')
        assert({
          given: 'the middle day of a Signal chat filed on three days',
          should: 'show that day alone, named for the other person once, with the days around it as links',
          actual: {
            title: await page.title(),
            line: await conv.locator('.sky-conv-header p').innerText(),
            days: await conv.locator('.sky-conv-day h2').allInnerTexts(),
            summaries: await conv.locator('.sky-conv-day-head p').count(),
            names: await conv.locator('.sky-conv-who').allInnerTexts(),
            voice: await conv.locator('.sky-voice').innerText(),
            words: await conv.locator('.sky-conv-said').last().innerText(),
            earlier: await rail.locator('section', { hasText: 'Earlier' }).locator('a').allInnerTexts(),
            later: await rail.locator('section', { hasText: 'Later' }).locator('a').allInnerTexts(),
            who: await rail.locator('.sky-meeting-person a').getAttribute('href'),
          },
          expected: {
            title: 'sky · Jane Doe',
            line: 'On Signal, Tuesday Mar 10',
            days: ['Tuesday, March 10'],
            summaries: 0,
            names: ['Jane Doe'],
            voice: 'Voice note, 1:10',
            words: 'Voice note, 1:10\n\nThank you. One more thing while I have you.',
            earlier: ['Are you two still free for dinner on Friday?'],
            later: ['We are live.'],
            who: '/people/jane-doe',
          },
        })
        await capture('chat-day')

        // --- the owner's Signal photo renders as a clickable thumbnail inside their bubble
        const signalThumb = conv.locator('.sky-conv-bubble .sky-conv-thumb img')
        await signalThumb.waitFor()
        await page.waitForFunction(() => {
          const img = document.querySelector<HTMLImageElement>('.sky-conv-bubble .sky-conv-thumb img')
          return Boolean(img && img.complete && img.naturalWidth === 800)
        })
        assert({
          given: 'a Signal message carrying a kept photo',
          should: 'show a decoded thumbnail inside the bubble instead of a raw attachment filename line',
          actual: [
            await conv.locator('.sky-conv-bubble').innerText(),
            await conv.locator('.sky-conv-bubble .sky-conv-thumb').count(),
          ],
          expected: ['Thursday is fine with me.', 1],
        })
        await conv.locator('.sky-conv-bubble .sky-conv-thumb').click()
        const signalLightbox = page.locator('.sky-conv-lightbox-modal')
        await signalLightbox.locator('.sky-conv-lightbox-stage img').waitFor()
        assert({
          given: 'the Signal thumbnail clicked in a single-image conversation',
          should: 'open the lightbox without multi-image navigation buttons',
          actual: [
            await signalLightbox.locator('.sky-dialog-title').innerText(),
            await signalLightbox.locator('.sky-conv-lightbox-nav').count(),
          ],
          expected: [SIGNAL_IMG, 0],
        })
        await signalLightbox.getByRole('button', { name: 'Close', exact: true }).click()
        await signalLightbox.locator('.sky-conv-lightbox-stage').waitFor({ state: 'detached' })

        // --- the voice note plays, through the app's one player
        await conv.getByRole('button', { name: 'Play voice note', exact: true }).click()
        const player = page.locator('.sky-player')
        await player.waitFor()
        await page.locator('.sky-player-sound').evaluate(
          (audio) =>
            new Promise<void>((resolve) => {
              const sound = audio as HTMLAudioElement
              if (sound.ended || sound.currentTime > 0) resolve()
              else sound.addEventListener('timeupdate', () => resolve(), { once: true })
            }),
        )
        assert({
          given: 'Play pressed on a voice note',
          should: 'load its recording into the docked player, named for who sent it and when, and play it',
          actual: {
            title: await player.locator('.sky-player-title').innerText(),
            when: await player.locator('.sky-player-part').innerText(),
            where: await player.locator('.sky-player-text').getAttribute('href'),
            sound: await page
              .locator('.sky-player-sound')
              .evaluate((audio) => new URL((audio as HTMLAudioElement).src).searchParams.get('file')),
            played: await page
              .locator('.sky-player-sound')
              .evaluate((audio) => (audio as HTMLAudioElement).error === null),
          },
          expected: {
            title: 'Voice note from Jane Doe',
            when: 'Tuesday, March 10 at 16:42',
            where: `/2026-03-10/messages/${CHAT_2}`,
            sound: VOICE_NOTE,
            played: true,
          },
        })
        await capture('voice-note-playing')
        await player.getByRole('button', { name: 'Close the player', exact: true }).click()
        await rail.locator('section', { hasText: 'Later' }).locator('a').click()
        await page.waitForURL(`${origin}/2026-03-12/messages/${CHAT_3}`)
        await conv.locator('.sky-conv-said', { hasText: 'We are live.' }).waitFor()

        // --- a phone
        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto(`${origin}/2026-03-10/messages/${SECOND}`)
        await conv.locator('.sky-conv-day').nth(1).waitFor()
        assert({
          given: 'the thread on a phone',
          should: 'fit the width, with Details folded away until asked for',
          actual: [
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
            await page.locator('.sky-conv-rail').count(),
            await page.getByRole('button', { name: 'Show details', exact: true }).count(),
          ],
          expected: [true, 0, 1],
        })
        await capture('thread-phone')
        // Opening a thumbnail on a phone keeps the lightbox inside the viewport too.
        await conv.locator('.sky-conv-thumb').last().click()
        const phoneLightbox = page.locator('.sky-conv-lightbox-modal')
        await phoneLightbox.locator('.sky-conv-lightbox-stage img').waitFor()
        await page.waitForFunction(() => {
          const content = document.querySelector<HTMLElement>('.sky-conv-lightbox-modal .sky-dialog-content')
          return Boolean(content && Number(getComputedStyle(content).opacity) > 0.99)
        })
        assert({
          given: 'a thumbnail opened in the lightbox on a phone',
          should: 'fit inside the phone viewport without horizontal overflow',
          actual: await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          expected: true,
        })
        await capture('thread-phone-lightbox')
        await page.keyboard.press('Escape')
        await phoneLightbox.locator('.sky-conv-lightbox-stage').waitFor({ state: 'detached' })

        // --- a message that is not there
        await page.goto(`${origin}/2026-03-10/messages/nothing-here`)
        await page.locator('.sky-blank').waitFor()
        assert({
          given: 'an address that names no message',
          should: 'say which one is missing and keep a title for the tab',
          actual: [await page.locator('.sky-blank').innerText(), await page.title()],
          expected: ['There is no message called nothing-here on Mar 10.', 'sky · Message · 2026-03-10'],
        })
        assert({ given: 'the whole visit', should: 'log no page errors', actual: errors, expected: [] })
      },
    )
  },
)

test(
  { name: 'e2e message & document pages - Slack emoji shortcodes and custom workspace emojis render inline' },
  async (t) => {
    if (!env.get('SKY_BROWSER_TESTS')) return t.skip('set SKY_BROWSER_TESTS=1 to run headless browser tests')

    const emojiSlug = '10-15_slack_Sam-Rivera-to-atlas-launch_Emoji-launch-note'
    const emojiMessage = `${messages('2026-03-11')}/${emojiSlug}.md`
    const emojiDoc = 'projects/Atlas/Launch-notes.md'
    const parrotUrl = 'https://emoji.slack-edge.com/T0SAMPLE01/parrot-wave/55aa1122.png'
    const parrotPng = await sampleDiagramPng(64, 64, '#eef8f1', '#1b8a5a', 'W')

    await runWysiwygE2e(
      t,
      {
        tempPrefix: 'sky-message-emoji-e2e-',
        file: emojiMessage,
        initialMarkdown: `---
from: Sam Rivera
to: "#atlas-launch"
when: 2026-03-11 10:15
medium: Slack
summary: Emoji launch note
---

# Emoji launch note

## Conversation

### 2026-03-11 10:15 - **Sam Rivera**

Hi team, :parrot-wave:

Ready to ship :thumbsup::skin-tone-3: :ship-it: and keep \`:parrot-wave:\` literal.
`,
        files: {
          'me/about.md': `---\nname: ${OWNER}\n---\n`,
          [emojiDoc]: `# Launch notes\n\nAll green :parrot-wave: :tada: and \`:wave:\` in code.\n`,
        },
        store: true,
        slackEmoji: (userDataDir) =>
          createSlackEmojiStore({
            stateDir: path.join(userDataDir, 'state', 'slack'),
            initialCatalog: {
              'parrot-wave': parrotUrl,
              'ship-it': 'alias:rocket',
            },
            fetchImage: async () =>
              new Response(new Uint8Array(parrotPng), { status: 200, headers: { 'content-type': 'image/png' } }),
          }),
      },
      async ({ origin, page, errors }) => {
        await page.setViewportSize({ width: 1280, height: 860 })
        await page.goto(`${origin}/2026-03-11/messages/${emojiSlug}`)
        const msgEmoji = page.locator('.sky-conv-words img.sky-emoji').first()
        await msgEmoji.waitFor()
        await page.waitForFunction(() => {
          const img = document.querySelector<HTMLImageElement>('.sky-conv-words img.sky-emoji')
          return Boolean(img && img.complete && img.naturalWidth > 0)
        })

        // Clicking an inline custom emoji must never open the attachment lightbox.
        await msgEmoji.click()
        const msgMetrics = await page.evaluate(() => {
          const words = document.querySelector('.sky-conv-words')!
          const img = words.querySelector<HTMLImageElement>('img.sky-emoji')!
          const style = getComputedStyle(img)
          const rect = img.getBoundingClientRect()
          return {
            text: words.textContent ?? '',
            alt: img.alt,
            loaded: img.complete && img.naturalWidth > 0,
            display: style.display,
            inlineSized: rect.width > 12 && rect.width < 48 && rect.height > 12 && rect.height < 48,
            borderWidth: style.borderTopWidth,
            thumbCount: document.querySelectorAll('.sky-conv-thumb').length,
            lightboxOpen: document.querySelectorAll('.sky-conv-lightbox-stage').length,
          }
        })

        // Browser text selection in a message with inline emojis must survive background refreshes.
        const selectedBefore = await page.evaluate(() => {
          const paragraphs = document.querySelectorAll('.sky-conv-words p')
          const first = paragraphs[0]?.firstChild
          const second = paragraphs[1]?.firstChild
          if (!first || !second) return ''
          const range = document.createRange()
          range.setStart(first, 0)
          range.setEnd(second, 13)
          const selection = window.getSelection()!
          selection.removeAllRanges()
          selection.addRange(range)
          return selection.toString()
        })
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await page.waitForTimeout(200)
        const selectedAfter = await page.evaluate(() => window.getSelection()?.toString() ?? '')

        assert({
          given: 'a Slack message page with custom and standard Slack emojis',
          should:
            'load custom emoji inline without attachment styling or lightbox, expand standard emojis, and keep text selection across refreshes',
          actual: {
            hasThumbTone: msgMetrics.text.includes('👍🏼'),
            hasAliasRocket: msgMetrics.text.includes('🚀'),
            keepsCodeLiteral: msgMetrics.text.includes(':parrot-wave:'),
            alt: msgMetrics.alt,
            loaded: msgMetrics.loaded,
            display: msgMetrics.display,
            inlineSized: msgMetrics.inlineSized,
            borderWidth: msgMetrics.borderWidth,
            thumbCount: msgMetrics.thumbCount,
            lightboxOpen: msgMetrics.lightboxOpen,
            selectionKept: selectedBefore.length > 0 && selectedBefore === selectedAfter,
          },
          expected: {
            hasThumbTone: true,
            hasAliasRocket: true,
            keepsCodeLiteral: true,
            alt: ':parrot-wave:',
            loaded: true,
            display: 'inline-block',
            inlineSized: true,
            borderWidth: '0px',
            thumbCount: 0,
            lightboxOpen: 0,
            selectionKept: true,
          },
        })

        // Markdown documents in Explorer use the same Slack emoji rendering and inline sizing.
        await page.goto(`${origin}${explorer(emojiDoc)}`)
        const docEmoji = page.locator('.sky-doc-body img.sky-emoji').first()
        await docEmoji.waitFor()
        await page.waitForFunction(() => {
          const img = document.querySelector<HTMLImageElement>('.sky-doc-body img.sky-emoji')
          return Boolean(img && img.complete && img.naturalWidth > 0)
        })
        const docMetrics = await page.evaluate(() => {
          const body = document.querySelector('.sky-doc-body')!
          const img = body.querySelector<HTMLImageElement>('img.sky-emoji')!
          const rect = img.getBoundingClientRect()
          return {
            text: body.textContent ?? '',
            loaded: img.complete && img.naturalWidth > 0,
            display: getComputedStyle(img).display,
            inlineSized: rect.width > 12 && rect.width < 48 && rect.height > 12 && rect.height < 48,
          }
        })

        assert({
          given: 'a markdown document opened in Explorer with custom and standard Slack emojis',
          should: 'load the custom emoji inline, expand standard shortcodes, and keep inline code literal',
          actual: {
            hasTada: docMetrics.text.includes('🎉'),
            keepsCodeLiteral: docMetrics.text.includes(':wave:'),
            loaded: docMetrics.loaded,
            display: docMetrics.display,
            inlineSized: docMetrics.inlineSized,
            errors,
          },
          expected: {
            hasTada: true,
            keepsCodeLiteral: true,
            loaded: true,
            display: 'inline-block',
            inlineSized: true,
            errors: [],
          },
        })
      },
    )
  },
)
