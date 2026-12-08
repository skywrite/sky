// Run with `bun test service/handler/http-message-page-e2e_test.ts` (a real browser).
import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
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
---

# Launch checklist review

## Conversation

### 2026-03-09 14:19 - **Sam Rivera**

Checklist status for Thursday:

- Rollback test: one run left
- Customer note: drafted, needs a read

### 2026-03-09 14:31 - **Priya Shah**

Onboarding copy is on track.

### 2026-03-09 14:40 - **${OWNER}**

I will read the customer note in the morning.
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
---

# Rollback test passed

## Conversation

### 2026-03-10 07:33 - **Sam Rivera**

Rollback test passed on the second run.

### 2026-03-10 08:08 - **${OWNER}**

Customer note looks good. Two small edits, then send it.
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
---

## 2026-03-10 16:16 - **Jane Doe**

Can the launch move to Thursday?

## 2026-03-10 16:32 - **${OWNER}**

Thursday is fine with me.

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
        // The voice note's recording, kept where the message's document names it.
        const notebook = path.resolve(path.dirname(file), '..')
        await writeFile(path.join(notebook, messages('2026-03-10'), VOICE_NOTE), silentWav())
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

        // --- the file itself, as written
        await page.locator('.sky-conv-day-file').first().click()
        await page.waitForURL(`${origin}${explorer(THREAD_DAY_1)}`)
        await page.locator('.sky-doc-body h3').first().waitFor()
        assert({
          given: 'the day’s notebook file opened from its section',
          should: 'show the markdown as written in the explorer, headings and all',
          actual: await page.locator('.sky-doc-body h3').allInnerTexts(),
          expected: ['2026-03-09 14:19 - Sam Rivera', '2026-03-09 14:31 - Priya Shah', `2026-03-09 14:40 - ${OWNER}`],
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
