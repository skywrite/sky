import { readFile } from 'node:fs/promises'
import type { Locator, Page } from 'playwright'
import type { MIDraftInput } from '#lib/mostImportant/types.ts'
import { dayFile } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { maybeScreenshot, runWysiwygE2e } from './httpWysiwygE2eTestHelpers.ts'

const DAY = new PlainDate('2026-01-27')
const EMPTY = '---\nstarted: 08:00\ntz: UTC\n---\n\n# 2026-01-27\n'

interface AudioFixture {
  tracks: MediaStreamTrack[]
  channel?: { readyState: RTCDataChannelState; send(text: string): void; close(): void }
  peer?: RTCPeerConnection
  commits: number
  deny: boolean
  defer: boolean
  grant?: () => void
  twoWayOffer?: boolean
  volume?: (value: number) => void
}
type DictationWindow = Window & { entryAudio: AudioFixture }

/**
 * Appends loopback (`127.0.0.1` / `::1`) twins for UDP host candidates while keeping the originals.
 * Because `connectPeers` stubs `getUserMedia` without browser microphone permission, Chromium disables
 * adapter enumeration, binds an any-address UDP socket, and advertises only the default-route host
 * candidate (masked behind mDNS). On hosts whose default route is a VPN tunnel, self-addressed STUN
 * packets to that interface are dropped; adding loopback candidates lets the two same-page peers
 * connect directly over the any-address socket while preserving compatibility when adapters are enumerated.
 */
function withLoopbackCandidates(sdp: string): string {
  return sdp
    .split('\r\n')
    .flatMap((line) => {
      const match = line.match(/^(a=candidate:)(\S+)( \d+ udp \d+ )(\S+)( \d+ typ host(?:\s.*)?)$/i)
      if (!match) return [line]
      const [, prefix, foundation, middle, address, suffix] = match
      const base = foundation!.slice(0, 29)
      const extra: string[] = []
      if (address !== '127.0.0.1' && !address!.includes(':'))
        extra.push(`${prefix}${base}lo4${middle}127.0.0.1${suffix}`)
      if (address !== '::1' && (address!.includes(':') || address!.endsWith('.local')))
        extra.push(`${prefix}${base}lo6${middle}::1${suffix}`)
      return [line, ...extra]
    })
    .join('\r\n')
}

async function mockMicrophone(page: Page) {
  await page.addInitScript(() => {
    const fixture: AudioFixture = { tracks: [], commits: 0, deny: false, defer: false }
    Object.defineProperty(window, 'entryAudio', { value: fixture })
    const context = new AudioContext()
    const tone = context.createOscillator()
    const gain = context.createGain()
    gain.gain.value = 0
    tone.connect(gain)
    tone.start()
    fixture.volume = (value) => {
      gain.gain.value = value
    }
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        if (fixture.deny) throw new DOMException('Denied', 'NotAllowedError')
        if (fixture.defer)
          await new Promise<void>((resolve) => {
            fixture.grant = resolve
          })
        await context.resume()
        const destination = context.createMediaStreamDestination()
        gain.connect(destination)
        const stream = destination.stream
        fixture.tracks.push(...stream.getTracks())
        return stream
      },
    })
  })
}

/** The second peer plays OpenAI locally. The app still negotiates SDP, sends its track and commits over SCTP. */
async function connectPeers(page: Page) {
  await mockMicrophone(page)
  await page.route('**/item/dictation', (route) => route.fulfill({ json: { value: 'synthetic-token' } }))
  await page.route('https://api.openai.com/v1/realtime/calls', async (route) => {
    const answer = await page.evaluate(async (sdp) => {
      const fixture = (window as unknown as DictationWindow).entryAudio
      const audio = sdp.split('\r\nm=').find((section) => section.startsWith('audio '))
      fixture.twoWayOffer = audio?.includes('\r\na=sendrecv\r\n')
      fixture.peer?.close()
      const peer = new RTCPeerConnection()
      fixture.peer = peer
      peer.ondatachannel = ({ channel }) => {
        fixture.channel = channel
        channel.onmessage = (message) => {
          if (JSON.parse(message.data).type === 'input_audio_buffer.commit') fixture.commits++
        }
      }
      await peer.setRemoteDescription({ type: 'offer', sdp })
      await peer.setLocalDescription(await peer.createAnswer())
      if (peer.iceGatheringState !== 'complete')
        await new Promise<void>((resolve) => {
          peer.onicegatheringstatechange = () => {
            if (peer.iceGatheringState === 'complete') resolve()
          }
        })
      return peer.localDescription!.sdp
    }, withLoopbackCandidates(route.request().postData()!))
    await route.fulfill({ status: 201, contentType: 'application/sdp', body: withLoopbackCandidates(answer) })
  })
}

// The canvas tests exercise streaming edits. MessageChannel preserves asynchronous delivery
// without waiting for ICE on every recording. The day and agent tests still use real WebRTC.
async function connectGroupVoice(page: Page) {
  await mockMicrophone(page)
  await page.route('**/group/dictation', (r) => r.fulfill({ json: { value: 'synthetic-token' } }))
  await page.route('https://api.openai.com/v1/realtime/calls', (r) =>
    r.fulfill({ status: 201, contentType: 'application/sdp', body: 'canvas-answer' }),
  )
  await page.addInitScript(() => {
    class CanvasPeer {
      readonly fixture = (window as unknown as DictationWindow).entryAudio
      iceGatheringState = 'complete'
      localDescription?: { sdp: string }
      track?: MediaStreamTrack
      readonly ports = new MessageChannel()
      readonly channel = Object.assign(this.ports.port1, {
        onopen: undefined as (() => void) | undefined,
        send: (text: string) => this.ports.port1.postMessage(text),
      })
      readonly remote = {
        readyState: 'open' as const,
        send: (text: string) => this.ports.port2.postMessage(text),
        close: () => this.ports.port2.close(),
      }
      addTrack(track: MediaStreamTrack) {
        this.track = track
      }
      getTransceivers() {
        return [{ sender: { track: this.track }, currentDirection: 'sendrecv' }]
      }
      createDataChannel() {
        return this.channel
      }
      createOffer() {
        return { type: 'offer', sdp: 'canvas-offer' }
      }
      setLocalDescription(offer: { sdp: string }) {
        this.localDescription = offer
      }
      setRemoteDescription() {
        this.ports.port2.onmessage = (message) => {
          if (JSON.parse(message.data).type === 'input_audio_buffer.commit') this.fixture.commits++
        }
        this.fixture.channel = this.remote
        this.channel.onopen?.()
      }
      close() {
        if (this.fixture.channel === this.remote) this.fixture.channel = undefined
        this.channel.close()
        this.remote.close()
      }
    }
    Object.defineProperty(window, 'RTCPeerConnection', { value: CanvasPeer })
  })
}

/** Reads the wave's five bars' unscaled rest peak and active animation state without sleeping. */
function inspectWave(wave: Locator) {
  return wave.evaluate((element) => {
    const bars = Array.from(element.children)
    return {
      bars: bars.length,
      peak: Math.max(...bars.map((bar) => Number.parseFloat(getComputedStyle(bar).height))),
      barAnimations: bars.map((bar) => getComputedStyle(bar).animationName),
      barRunning: bars.every((bar) => bar.getAnimations().some((animation) => animation.playState === 'running')),
      waveAnimation: getComputedStyle(element).animationName,
      waveRunning: element.getAnimations().some((animation) => animation.playState === 'running'),
    }
  })
}

async function sendEvent(page: Page, event: object) {
  await page.waitForFunction(() => (window as unknown as DictationWindow).entryAudio.channel?.readyState === 'open')
  return page.evaluate((data) => {
    const { channel } = (window as unknown as DictationWindow).entryAudio
    channel!.send(JSON.stringify(data))
  }, event)
}

async function finishSpeech(page: Page, form: Locator, transcript: string) {
  const stop = form.getByRole('button', { name: 'Stop dictation', exact: true })
  await stop.waitFor()
  const partial = transcript.split(/\s+/).slice(0, 2).join(' ')
  await sendEvent(page, { type: 'conversation.item.input_audio_transcription.delta', item_id: 'word', delta: partial })
  await form
    .getByRole('group', { name: /^Live / })
    .getByText(partial, { exact: true })
    .waitFor()
  const commits = await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.commits)
  await stop.click()
  await page.waitForFunction(
    (previous) => (window as unknown as DictationWindow).entryAudio.commits > previous,
    commits,
  )
  await sendEvent(page, { type: 'input_audio_buffer.committed', item_id: 'word' })
  await sendEvent(page, { type: 'conversation.item.input_audio_transcription.completed', item_id: 'word', transcript })
  await stop.waitFor({ state: 'detached' })
  await form.getByRole('button', { name: 'Finishing dictation' }).waitFor({ state: 'detached' })
  await form.getByRole('button', { name: 'Checking names' }).waitFor({ state: 'detached' })
  await form.getByRole('group', { name: /^Live / }).waitFor({ state: 'detached' })
}

test(
  {
    name: 'Done Today streams dictation, releases the microphone on Stop, and saves the edited final text',
    timeout: 45_000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      { initialMarkdown: EMPTY, tempPrefix: 'sky-entry-dictation-', file: 'time/' + dayFile(DAY), day: true },
      async ({ page, origin, file, errors }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        await connectPeers(page)
        await page.goto(`${origin}/${DAY.ymd}?view=record`)
        const block = page.locator('.sky-block').filter({ has: page.locator('.sky-bhead', { hasText: 'Done Today' }) })
        const mic = block.getByRole('button', { name: 'Dictate entry', exact: true })
        await mic.waitFor()
        const hit = await mic.boundingBox()
        const dayTitle = await page.title()
        await mic.click()
        const form = block.getByRole('form', { name: 'Add entry' })
        const stop = form.getByRole('button', { name: 'Stop dictation' })
        await stop.waitFor()
        const wave = form.locator('.sky-entry-wave')
        const middle = wave.locator('i').nth(2)
        const quiet = await inspectWave(wave)
        assert({
          given: 'a phone-sized screen with silent input and no transcript',
          should: 'animate all five listening bars',
          actual: [quiet.bars, quiet.barRunning, new Set(quiet.barAnimations).size === 1 && quiet.barAnimations[0]],
          expected: [5, true, 'sky-entry-ripple'],
        })
        await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.volume!(0.25))
        await form.locator('.sky-entry-wave[data-hearing="true"]').waitFor()
        await page.waitForFunction((quietPeak) => {
          const bar = document.querySelector('.sky-entry-wave i:nth-child(3)')
          return bar && bar.getBoundingClientRect().height > quietPeak * 2
        }, quiet.peak)
        await page.emulateMedia({ reducedMotion: 'reduce' })
        assert({
          given: 'a preference for reduced motion',
          should: 'keep the taller speaking bars stationary',
          actual: await middle.evaluate((bar) => getComputedStyle(bar).animationName),
          expected: 'none',
        })
        await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.volume!(0))
        await form.locator('.sky-entry-wave[data-hearing="false"]').waitFor()
        const reduced = await inspectWave(wave)
        assert({
          given: 'a pause in dictation with Reduce Motion enabled',
          should: 'gently fade the listening indicator while keeping the bars stationary',
          actual: [reduced.barAnimations.every((name) => name === 'none'), reduced.waveAnimation, reduced.waveRunning],
          expected: [true, 'sky-entry-listening-fade', true],
        })
        await page.emulateMedia({ reducedMotion: 'no-preference' })
        const send = (event: object) => sendEvent(page, event)
        await send({
          type: 'conversation.item.input_audio_transcription.delta',
          item_id: 'a',
          delta: ' Reviewed the draft',
        })
        await form.getByText('Reviewed the draft', { exact: true }).waitFor()
        const add = form.getByRole('button', { name: 'Add entry', exact: true })
        assert({
          given: 'a single tap on the quiet mic and an unfinished transcript',
          should: 'show speech live, keep the keyboard closed, and leave the notebook untouched',
          actual: [
            hit?.width,
            hit?.height,
            await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.twoWayOffer),
            await page.title(),
            await add.isDisabled(),
            await form.getByRole('textbox', { name: 'Item text' }).count(),
            await readFile(file, 'utf8'),
          ],
          expected: [44, 44, true, `sky · ${DAY.ymd} · Dictating entry`, true, 0, EMPTY],
        })
        await stop.click()
        await page.waitForFunction(() => (window as unknown as DictationWindow).entryAudio.commits === 1)
        assert({
          given: 'Stop before the provider has sent its correction',
          should: 'release the recording device immediately and wait to enable saving',
          actual: [
            await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.tracks[0]!.readyState),
            await add.isDisabled(),
          ],
          expected: ['ended', true],
        })
        await send({ type: 'input_audio_buffer.committed', item_id: 'a' })
        await send({
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'a',
          transcript: ' Reviewed the Atlas draft.',
        })
        const editor = form.getByRole('textbox', { name: 'Item text' })
        await editor.waitFor()
        assert({
          given: 'a final transcript that corrects the live text',
          should: 'replace the partial text once in an editable entry',
          actual: await editor.inputValue(),
          expected: 'Reviewed the Atlas draft.',
        })
        await editor.fill('Reviewed the updated draft. ')
        await form.getByRole('button', { name: 'Continue dictating' }).click()
        await stop.waitFor()
        await send({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'b', delta: ' Sent it.' })
        await form.getByText('Sent it.', { exact: true }).waitFor()
        await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.channel!.close())
        await editor.waitFor()
        await form.getByRole('alert').filter({ hasText: 'connection closed' }).waitFor()
        assert({
          given: 'a dropped connection after dictating more into a hand-edited draft',
          should: 'keep both the edit and the words already received',
          actual: await editor.inputValue(),
          expected: 'Reviewed the updated draft. Sent it.',
        })
        await form.getByRole('textbox', { name: 'Entry time' }).fill('14:20')
        await add.click()
        await block.locator('.sky-prow').filter({ hasText: 'Reviewed the updated draft. Sent it.' }).waitFor()
        assert({
          given: 'the explicit Add entry action',
          should: 'save the reviewed words through the existing day flow and restore the day title',
          actual: [
            (await readFile(file, 'utf8')).includes('14:20 > Reviewed the updated draft. Sent it.'),
            await page.title(),
            errors,
          ],
          expected: [true, dayTitle, []],
        })
        await page.evaluate(() => {
          ;(window as unknown as DictationWindow).entryAudio.deny = true
        })
        await mic.click()
        await form.getByRole('alert').filter({ hasText: 'Microphone access was refused' }).waitFor()
        await editor.fill('Typed entry')
        await form.getByRole('button', { name: 'Cancel', exact: true }).click()
        await mic.waitFor()
        assert({
          given: 'microphone permission denied and a canceled typed draft',
          should: 'leave the existing entry intact with no extra row',
          actual: await block.locator('.sky-prow').count(),
          expected: 1,
        })
        await page.evaluate(() => {
          const fixture = (window as unknown as DictationWindow).entryAudio
          fixture.deny = false
          fixture.defer = true
        })
        await mic.click()
        await form.getByRole('button', { name: 'Cancel dictation' }).waitFor()
        await form.getByRole('button', { name: 'Cancel', exact: true }).click()
        await block.getByRole('button', { name: 'Add entry', exact: true }).click()
        await editor.fill('A new draft')
        await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.grant!())
        await page.waitForFunction(() => {
          const tracks = (window as unknown as DictationWindow).entryAudio.tracks
          return tracks.length === 3 && tracks[2]!.readyState === 'ended'
        })
        assert({
          given: 'microphone permission is granted after the composer has been closed and reopened',
          should: 'release the late track and preserve the new draft',
          actual: [await editor.inputValue(), await page.title()],
          expected: ['A new draft', `sky · ${DAY.ymd} · Add entry`],
        })
        await page.goto(origin + '/2026-01-28?view=record')
        const nextDayTitle = () =>
          page.waitForFunction(() => document.title.includes('28') && document.title.endsWith('Day Record'))
        await nextDayTitle()
        await page.goBack()
        await page.waitForFunction((title) => document.title === title, dayTitle)
        await page.goForward()
        await nextDayTitle()
      },
    )
  },
)

test(
  { name: 'to-do and reminder dictation use their own editable drafts and save actions', timeout: 45_000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      { initialMarkdown: EMPTY, tempPrefix: 'sky-plan-dictation-', file: 'time/' + dayFile(DAY), day: true },
      async ({ page, origin, file, errors }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        await connectPeers(page)
        await page.goto(`${origin}/${DAY.ymd}?view=record`)
        for (const [name, words] of [
          ['to-do', 'Review the draft'],
          ['reminder', 'bring the notes'],
        ] as const) {
          const quick = page.getByRole('button', { name: 'Dictate ' + name, exact: true })
          await quick.waitFor()
          const form = page.getByRole('form', { name: 'Add a ' + name, exact: true })
          const editor = form.getByRole('textbox', { name: 'Item text' })
          const add = form.getByRole('button', { name: 'Add ' + name, exact: true })
          if (name === 'to-do') await quick.click()
          else {
            await page.getByRole('button', { name: 'Add a reminder', exact: true }).click()
            await editor.fill('Remember to')
            await form.getByRole('button', { name: 'Continue dictating reminder' }).click()
          }
          await form.getByRole('button', { name: 'Stop dictation' }).waitFor()
          assert({
            given: `a live ${name} draft`,
            should: 'identify the field and wait for explicit submission',
            actual: [await page.title(), await add.isDisabled(), (await readFile(file, 'utf8')).includes(words)],
            expected: [`sky · ${DAY.ymd} · Dictating ${name}`, true, false],
          })
          await finishSpeech(page, form, words)
          const reviewed = name === 'to-do' ? words : 'Remember to ' + words
          assert({
            given: 'stopping the ' + name,
            should: 'retain the full text for editing',
            actual: await editor.inputValue(),
            expected: reviewed,
          })
          await editor.fill(reviewed + ' tomorrow')
          if (name === 'to-do') {
            await form.getByRole('button', { name: 'Add a time' }).click()
            await form.getByRole('textbox', { name: 'To-do time' }).fill('09:45')
          }
          await add.click()
          await form.waitFor({ state: 'hidden' })
        }
        const saved = await readFile(file, 'utf8')
        assert({
          given: 'reviewed speech saved through each planning form',
          should: 'write the timed to-do and reminder in their usual lists',
          actual: [
            saved.includes('Professional Commitments'),
            saved.includes('09:45 > Review the draft tomorrow'),
            saved.includes('## Reminders'),
            saved.includes('- Remember to bring the notes tomorrow'),
            errors,
          ],
          expected: [true, true, true, true, []],
        })
        await page.getByRole('button', { name: 'Dictate reminder', exact: true }).click()
        const reminder = page.getByRole('form', { name: 'Add a reminder' })
        await reminder.getByRole('button', { name: 'Stop dictation' }).waitFor()
        const commits = await page.evaluate(() => {
          const fixture = (window as unknown as DictationWindow).entryAudio
          fixture.defer = true
          return fixture.commits
        })
        await page.getByRole('button', { name: 'Dictate most important task', exact: true }).click()
        const dialog = page.getByRole('dialog', { name: 'Most Important' })
        await dialog.getByRole('button', { name: 'Cancel dictation' }).waitFor()
        await page.waitForFunction(
          (previous) => (window as unknown as DictationWindow).entryAudio.commits > previous,
          commits,
        )
        const previousTrack = await page.evaluate(
          () => (window as unknown as DictationWindow).entryAudio.tracks.at(-1)!.readyState,
        )
        await sendEvent(page, { type: 'input_audio_buffer.committed', item_id: 'last' })
        await sendEvent(page, {
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'last',
          transcript: 'Check the notes.',
        })
        await dialog.getByRole('button', { name: 'Close', exact: true }).click()
        await dialog.waitFor({ state: 'hidden' })
        await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.grant!())
        const draft = reminder.getByRole('textbox', { name: 'Item text' })
        await draft.waitFor()
        assert({
          given: 'starting Most Important dictation while a reminder is listening',
          should: 'release the old mic and put its late final transcript in the original unsaved reminder',
          actual: [previousTrack, await draft.inputValue(), await readFile(file, 'utf8')],
          expected: ['ended', 'Check the notes.', saved],
        })
      },
    )
  },
)

test(
  { name: 'The agent interview uses the to-do microphone for descriptions and follow-up answers', timeout: 45_000 },
  async (t) => {
    const requests: unknown[] = []
    await runWysiwygE2e(
      t,
      { initialMarkdown: EMPTY, tempPrefix: 'sky-agent-speech-', file: 'time/' + dayFile(DAY), day: true },
      async ({ page, origin, errors }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        await connectPeers(page)
        await page.route('**/agents/_api', (route) =>
          route.fulfill({ json: { agents: [], available: true, timezone: 'UTC' } }),
        )
        await page.route('**/agents/_api/dictation', (route) => route.fulfill({ json: { value: 'synthetic-token' } }))
        await page.route('**/agents/_api/dictation/names', (route) =>
          route.fulfill({ json: route.request().postDataJSON() }),
        )
        const session = '2030-01-01_120000_Agent-Setup'
        await page.route('**/agents/_api/builder/sessions', (route) =>
          route.fulfill({ json: { id: session, revision: 1 } }),
        )
        await page.route('**/agents/_api/builder/sessions/' + session, (route) =>
          route.fulfill({ json: { id: session, revision: route.request().postDataJSON().revision + 1 } }),
        )
        await page.route('**/agents/_api/guidance', (route) => {
          const input = route.request().postDataJSON()
          requests.push(input)
          return route.fulfill({
            json: {
              destination: 'agent',
              reflection: 'You need help organizing a library.',
              question: input.finish ? '' : 'Which sources matter most?',
              choices: [],
              multiple: false,
              brief: {
                name: 'Robin',
                role: 'Librarian',
                outcome: 'Keep references up to date.',
                responsibilities: 'Review source material.',
                approach: 'Prefer primary sources.',
                success: 'Everything has a citation.',
                personality: 'Be precise.',
              },
            },
          })
        })
        await page.goto(origin + '/agents/new')
        const form = page.locator('.sky-builder')
        const button = (name: string) => form.getByRole('button', { name, exact: true })
        const next = button('Send')
        await button('Dictate description').click()
        await button('Stop dictation').waitFor()
        const blocked = await next.isDisabled()
        const description = 'Look after the Atlas research library.'
        await finishSpeech(page, form, description)
        const before = requests.length
        await next.click()
        await button('Dictate answer').click()
        const answer = 'Prioritize original interview transcripts.'
        await finishSpeech(page, form, answer)
        const editor = form.getByRole('textbox', { name: 'Your answer' })
        const transcript = await editor.inputValue()
        await editor.fill(transcript + ' Include citations.')
        await button('Review now').click()
        await form.getByRole('heading', { name: 'Meet Robin' }).waitFor()
        assert({
          given: 'dictation on both pages, followed by a typed correction',
          should: 'only send the final words when requested and release both tracks',
          actual: [
            blocked,
            before,
            transcript,
            requests,
            await page.evaluate(() =>
              (window as unknown as DictationWindow).entryAudio.tracks.map((track) => track.readyState),
            ),
            errors,
          ],
          expected: [
            true,
            0,
            answer,
            [
              { description, exchanges: [], finish: false },
              {
                description,
                exchanges: [{ question: 'Which sources matter most?', answer: answer + ' Include citations.' }],
                finish: true,
              },
            ],
            ['ended', 'ended'],
            [],
          ],
        })

        const agent = {
          name: 'Atlas',
          role: 'Librarian',
          responsibilities: 'Organize research.',
          success: 'References are current.',
          personality: 'Be concise.',
          message: 'Ready',
          registration: 'atlas',
          key: 'atlas',
          port: 19001,
          status: 'running',
          timezone: 'UTC',
        }
        await page.route('**/agents/_api', (route) =>
          route.fulfill({ json: { agents: [agent], available: true, timezone: 'UTC' } }),
        )
        let posted = 0
        await page.route('**/agents/_api/atlas/chat', (route) => {
          if (route.request().method() === 'POST') posted++
          return route.fulfill({ json: { agent: 'atlas', protocol: 1, items: [], turns: [], acceptsDocuments: true } })
        })
        page.setDefaultTimeout(7000)
        await page.goto(origin + '/agents/atlas')
        const chat = page.getByRole('region', { name: 'Chat with Atlas' })
        const input = chat.getByRole('textbox', { name: 'Message Atlas' })
        await input.click()
        await page.keyboard.type('Please help.')
        await chat.getByRole('button', { name: 'Continue dictating message' }).click()
        await finishSpeech(page, chat, 'Find more references.')
        await input
          .getByText(/Find more references/)
          .first()
          .waitFor()
        assert({
          given: 'a spoken addition to an agent chat on a phone',
          should: 'keep both parts editable, release the microphone and wait for Send',
          actual: [
            (await input.innerText()).includes('Please help.'),
            posted,
            await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.tracks[0].readyState),
            await chat.evaluate((el) => el.scrollWidth <= el.clientWidth),
          ],
          expected: [true, 0, 'ended', true],
        })
      },
    )
  },
)

test(
  { name: 'Most Important dictation follows the writing, interview and review workflow on a phone', timeout: 60_000 },
  async (t) => {
    const drafts: MIDraftInput[] = []
    const directions: string[] = []
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: EMPTY,
        tempPrefix: 'sky-mi-dictation-',
        file: 'time/' + dayFile(DAY),
        day: true,
        mostImportant: {
          suggest: async (_day, options) => {
            directions.push(options?.feedback ?? '')
            return {
              contextSummary: '',
              suggestions: [{ summary: 'Plan the Atlas review', reason: 'Prepare the next draft.' }],
            }
          },
          question: async (_day, input) => (input.answers.length ? null : 'Who will review the draft?'),
          draft: async (_day, input) => {
            drafts.push(input)
            return {
              summary: input.previous?.summary ?? input.statement,
              dueBy: '',
              body: input.previous?.body ?? 'Prepare the draft for review.',
            }
          },
        },
      },
      async ({ page, origin, file, errors }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        await connectPeers(page)
        await page.goto(`${origin}/${DAY.ymd}?view=record`)
        const launch = page.getByRole('button', { name: 'Dictate most important task', exact: true })
        await launch.waitFor()
        const originalTitle = await page.title()
        await launch.click()
        const dialog = page.getByRole('dialog', { name: 'Most Important' })
        const next = dialog.getByRole('button', { name: 'Continue', exact: true })
        await dialog.getByRole('button', { name: 'Stop dictation' }).waitFor()
        await page.emulateMedia({ reducedMotion: 'reduce' })
        assert({
          given: 'the mic on the Most Important card',
          should: 'open the writing field directly with the same listening cue and hold Continue',
          actual: [
            directions.length,
            await next.isDisabled(),
            await dialog.locator('.sky-entry-wave').evaluate((w) => getComputedStyle(w).animationName),
            await page.title(),
          ],
          expected: [
            0,
            true,
            'sky-entry-listening-fade',
            `sky · ${DAY.ymd} · Most Important · Dictating most important task`,
          ],
        })
        await finishSpeech(page, dialog, 'Review the Atlas draft')
        const task = dialog.getByRole('textbox', { name: 'Your most important task' })
        await task.waitFor()
        await task.fill('Review the Atlas proposal')
        await next.click()
        const answer = dialog.getByRole('textbox', { name: 'Answer Sky' })
        await answer.waitFor()
        await dialog.getByRole('button', { name: 'Dictate answer', exact: true }).click()
        await dialog.getByRole('button', { name: 'Stop dictation' }).waitFor()
        await sendEvent(page, {
          type: 'conversation.item.input_audio_transcription.delta',
          item_id: 'pause',
          delta: 'Jane',
        })
        await dialog.getByRole('group', { name: 'Live answer text' }).getByText('Jane').waitFor()
        await dialog.getByRole('button', { name: 'Close', exact: true }).click()
        await dialog.waitFor({ state: 'hidden' })
        await page.getByRole('button', { name: 'Continue draft', exact: true }).click()
        assert({
          given: 'closing the interview mid-dictation',
          should: 'keep the received words and release the microphone',
          actual: [
            await answer.inputValue(),
            await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.tracks.at(-1)!.readyState),
          ],
          expected: ['Jane', 'ended'],
        })
        await dialog.getByRole('button', { name: 'Continue dictating answer', exact: true }).click()
        await finishSpeech(page, dialog, 'will review it.')
        await next.click()
        const title = dialog.getByRole('textbox', { name: 'Most important', exact: true })
        await title.waitFor()
        await dialog.getByRole('button', { name: 'Continue dictating task title' }).click()
        await finishSpeech(page, dialog, 'with Jane')
        await dialog.getByRole('button', { name: 'Refine with Sky', exact: true }).click()
        await dialog.getByRole('button', { name: 'Dictate refinement' }).click()
        await finishSpeech(page, dialog, 'Keep the scope narrow.')
        await dialog.getByRole('button', { name: 'Refine draft', exact: true }).click()
        await dialog.getByRole('textbox', { name: 'Refine with Sky' }).waitFor({ state: 'hidden' })
        assert({
          given: 'dictated and edited task, answer, title and refinement',
          should: 'pass the reviewed words to the correct workflow steps before any notebook save',
          actual: [
            drafts[0]?.statement,
            drafts[0]?.answers[0]?.answer,
            drafts[1]?.feedback,
            await title.inputValue(),
            await readFile(file, 'utf8'),
          ],
          expected: [
            'Review the Atlas proposal',
            'Jane will review it.',
            'Keep the scope narrow.',
            'Review the Atlas proposal with Jane',
            EMPTY,
          ],
        })
        await dialog.getByRole('button', { name: 'Add to day', exact: true }).click()
        await dialog.waitFor({ state: 'hidden' })
        assert({
          given: 'accepting the Most Important draft',
          should: 'write the task and restore the day title',
          actual: [(await readFile(file, 'utf8')).includes('Review the Atlas proposal with Jane'), await page.title()],
          expected: [true, originalTitle],
        })
        await page.getByRole('button', { name: 'Add another', exact: true }).click()
        await dialog.getByText('Give Sky some direction', { exact: true }).click()
        const directionMic = dialog.getByRole('button', { name: 'Dictate suggestion direction' })
        await directionMic.click()
        await finishSpeech(page, dialog, 'Focus on Atlas.')
        await Promise.all([
          page.waitForResponse((r) => r.url().endsWith('/mi/suggest')),
          dialog.getByRole('button', { name: 'Rethink suggestions' }).click(),
        ])
        assert({
          given: 'dictation in the suggestion prompt',
          should: 'send its text when Rethink is chosen',
          actual: [directions.at(-1), errors],
          expected: ['Focus on Atlas.', []],
        })
        await dialog.getByRole('button', { name: 'Close', exact: true }).click()
        await dialog.waitFor({ state: 'hidden' })
      },
    )
  },
)

test(
  { name: 'a dictated draft has its names checked before it can be edited or saved', timeout: 45_000 },
  async (t) => {
    const checked: string[] = []
    let release: () => void = () => {}
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: EMPTY,
        tempPrefix: 'sky-dictation-names-',
        file: 'time/' + dayFile(DAY),
        day: true,
        dictation: {
          keywords: async () => [],
          correct: async (text) => {
            checked.push(text)
            await new Promise<void>((resolve) => {
              release = resolve
            })
            if (text.includes('Atlus')) throw new Error('synthetic model outage')
            return text.replace('Jane Doh', 'Jane Doe')
          },
        },
      },
      async ({ page, origin, file, errors }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        await connectPeers(page)
        await page.goto(`${origin}/${DAY.ymd}?view=record`)
        await page.getByRole('button', { name: 'Dictate to-do', exact: true }).click()
        const form = page.getByRole('form', { name: 'Add a to-do', exact: true })
        const add = form.getByRole('button', { name: 'Add to-do', exact: true })
        const editor = form.getByRole('textbox', { name: 'Item text' })
        const speak = async (transcript: string, item: string) => {
          const stop = form.getByRole('button', { name: 'Stop dictation', exact: true })
          await stop.waitFor()
          const commits = await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.commits)
          await stop.click()
          await page.waitForFunction(
            (previous) => (window as unknown as DictationWindow).entryAudio.commits > previous,
            commits,
          )
          await sendEvent(page, { type: 'input_audio_buffer.committed', item_id: item })
          await sendEvent(page, {
            type: 'conversation.item.input_audio_transcription.completed',
            item_id: item,
            transcript,
          })
          await form.getByRole('button', { name: 'Checking names' }).waitFor()
        }
        await speak("Review Jane Doh's plan", 'first')
        assert({
          given: 'a final transcript whose names are still being checked',
          should: 'show the words read-only, say what Sky is doing, and hold saving',
          actual: [
            await form.getByRole('status').innerText(),
            await form.getByRole('group', { name: 'Live to-do text' }).innerText(),
            await editor.count(),
            await add.isDisabled(),
            await form.getByRole('button', { name: 'Checking names' }).isDisabled(),
            await page.title(),
            checked,
          ],
          expected: [
            'Checking names…',
            "Review Jane Doh's plan",
            0,
            true,
            true,
            `sky · ${DAY.ymd} · Dictating to-do`,
            ["Review Jane Doh's plan"],
          ],
        })
        release()
        await editor.waitFor()
        assert({
          given: 'the check answering with the name the notebook lists',
          should: 'put the corrected text in the editable draft with no warning',
          actual: [await editor.inputValue(), await form.getByRole('alert').count(), await add.isDisabled()],
          expected: ["Review Jane Doe's plan", 0, false],
        })
        await form.getByRole('button', { name: 'Continue dictating to-do' }).click()
        await speak('with the Atlus team', 'second')
        release()
        await form.getByRole('alert').filter({ hasText: 'could not check the names' }).waitFor()
        assert({
          given: 'a names check that fails',
          should: 'keep every word, say the names went unchecked, and leave the draft editable',
          actual: [
            await editor.inputValue(),
            await form.getByRole('alert').innerText(),
            await add.isDisabled(),
            await readFile(file, 'utf8'),
          ],
          expected: [
            "Review Jane Doe's plan with the Atlus team",
            'Sky could not check the names in this text. Review them before saving.',
            false,
            EMPTY,
          ],
        })
        await add.click()
        await form.waitFor({ state: 'hidden' })
        assert({
          given: 'the explicit Add to-do action after the check',
          should: 'save the reviewed text; the refused check is the only browser error',
          actual: [
            (await readFile(file, 'utf8')).includes("Review Jane Doe's plan with the Atlus team"),
            errors.map((line) => line.includes('502')),
          ],
          expected: [true, [true]],
        })
      },
    )
  },
)

test(
  { name: 'Group canvas follows interim voice words and replaces them with the checked transcript', timeout: 60000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: EMPTY,
        tempPrefix: 'sky-canvas-speech-',
        file: 'time/' + dayFile(DAY),
        store: true,
        people: true,
        files: { 'people/Jane.md': '---\nname: Jane Doe\n---\n', 'people/Robin.md': '---\nname: Robin Example\n---\n' },
      },
      async ({ page, origin, errors }) => {
        await connectGroupVoice(page)
        await page.route('**/group/dictation/names', (r) =>
          r.fulfill({ json: { text: r.request().postDataJSON().text.replaceAll('Robyn', 'Robin') } }),
        )
        await page.route('**/group/interpret', (r) => {
          const { text, pass } = r.request().postDataJSON()
          if (text.includes('supervise'))
            return r.fulfill({
              json: {
                changes: [
                  { action: 'add', names: ['Jane', 'Robin'] },
                  { action: 'hierarchy', names: ['Robin'], target: 'Jane', label: 'Supervises' },
                ],
              },
            })
          // Reproduce an incomplete model reply during the next sentence.
          const changes = pass === 'preview' && text.endsWith('Jane leads') ? [{ action: 'add', names: ['Jane'] }] : []
          return r.fulfill({ json: { changes } })
        })
        await page.goto(origin + '/groups/~new')
        const start = page.getByRole('button', { name: 'Start voice mode' })
        await start.click()
        const delta = (s: string) =>
          sendEvent(page, { type: 'conversation.item.input_audio_transcription.delta', item_id: 'word', delta: s })
        await page.getByText('Listening', { exact: true }).waitFor()
        await delta('Create the Atlas Team So we will have Ja')
        const card = await page.getByRole('button', { name: 'View Ja', exact: true }).elementHandle()
        await delta('ne')
        await page.getByRole('button', { name: 'View Jane Doe' }).waitFor()
        assert({
          given: 'a partial name followed by its remaining letters',
          should: 'update the same visible card with the resolved profile',
          actual: await card?.evaluate((el) => el.isConnected && el.getAttribute('aria-label')),
          expected: 'View Jane Doe',
        })
        await delta(', we will have Robin, we’ll have Jules, we will have')
        await page.getByRole('button', { name: 'View Jules' }).waitFor()
        await page.getByRole('button', { name: 'View Robin Example' }).waitFor()
        const preview = (end: string) =>
          page.waitForResponse((r) => {
            if (!r.url().endsWith('/group/interpret')) return false
            const { pass, text } = r.request().postDataJSON()
            return pass === 'preview' && text.endsWith(end)
          })
        await Promise.all([preview('Jane leads'), delta('. Put Robin under Jane. Jane leads')])
        // The next preview cannot start until the first reply has been handled.
        await Promise.all([preview('Jane leads the'), delta(' the')])
        assert({
          given: 'an incomplete proposal for the trailing phrase',
          should: 'keep the previous roster and relationship visible',
          actual: [await page.locator('[data-person]').count(), await page.locator('.wire.hierarchy').count()],
          expected: [3, 1],
        })
        await page.getByRole('button', { name: 'Cancel voice' }).click()
        await page.getByRole('heading', { name: 'New group' }).waitFor()
        await start.click()
        await page.getByText('Listening', { exact: true }).waitFor()
        await delta('I would like Jane to supervise Robin.')
        await page.getByRole('button', { name: 'View Robin Example' }).waitFor()
        await page.locator('.wire-label').getByText('Supervises', { exact: true }).waitFor({ state: 'attached' })
        await page.getByText('Listening', { exact: true }).waitFor()
        await page.getByRole('button', { name: 'Done', exact: true }).click()
        await page.waitForFunction(() => (window as unknown as DictationWindow).entryAudio.commits === 1)
        await sendEvent(page, { type: 'input_audio_buffer.committed', item_id: 'word' })
        await sendEvent(page, {
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'word',
          transcript: 'Create the Atlas Team. Add Jane and Robyn. Robyn reports to Jane.',
        })
        await page
          .locator('.wire.hierarchy .wire-label')
          .getByText('Manages', { exact: true })
          .waitFor({ state: 'attached' })
        assert({
          given: 'corrected speech after a cancelled recording',
          should: 'use the checked names once and stop the microphone',
          actual: [
            await page.locator('[data-person]').count(),
            await page.evaluate(() =>
              (window as unknown as DictationWindow).entryAudio.tracks.every((track) => track.readyState === 'ended'),
            ),
            errors,
          ],
          expected: [2, true, []],
        })
      },
    )
  },
)

test(
  {
    name: 'Group canvas renders during uninterrupted speech and keeps reviewed edits when a late preview arrives',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: EMPTY,
        tempPrefix: 'sky-voice-canvas-stream-',
        file: 'time/' + dayFile(DAY),
        store: true,
        people: true,
        files: {
          'people/Jane.md': '---\nname: Jane Doe\ntitle: Designer\n---\n',
          'people/Robin.md': '---\nname: Robin Example\ntitle: Director\n---\n',
        },
      },
      async ({ page, origin, errors }) => {
        await connectGroupVoice(page)
        page.setDefaultTimeout(6500)
        const first = Promise.withResolvers<void>()
        const late = Promise.withResolvers<void>()
        const releaseReview = Promise.withResolvers<void>()
        const seen: string[] = []
        await page.route('**/group/dictation/names', (r) => r.fulfill({ json: { error: 'Name check unavailable' } }))
        await page.route('**/group/interpret', async (r) => {
          const { pass } = r.request().postDataJSON()
          if (pass === 'preview' && seen.filter((p) => p === 'preview').length >= 2)
            return r.fulfill({ json: { changes: [] } })
          const pending = pass === 'review' ? releaseReview : seen.includes('preview') ? late : first
          seen.push(pass)
          await pending.promise
          await r.fulfill({
            json: {
              changes: [
                { action: 'add', names: ['Jane', 'Robin'] },
                {
                  action: 'hierarchy',
                  names: ['Jane'],
                  target: 'Robin',
                  label: pass === 'review' ? 'Leads' : 'Guides',
                },
              ],
            },
          })
        })
        await page.goto(origin + '/groups/~new')
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        await button('Start voice mode').click()
        await page.getByText('Listening', { exact: true }).waitFor()
        const speech = 'For the next round I was thinking Jane and Robin could share the work'
        const delta = (value: string) =>
          sendEvent(page, { type: 'conversation.item.input_audio_transcription.delta', item_id: 'word', delta: value })
        await delta(speech)
        const stream = await page.evaluate(() => {
          const audio = (window as unknown as DictationWindow).entryAudio
          return window.setInterval(() => {
            audio.channel!.send(
              JSON.stringify({
                type: 'conversation.item.input_audio_transcription.delta',
                item_id: 'word',
                delta: ' um',
              }),
            )
          }, 80)
        })
        try {
          await button('View Jane Doe').waitFor()
          await button('View Robin Example').waitFor()
          assert({
            given: 'a continuous stream and two blocked model responses',
            should: 'already draw both people and keep the transcript and send control off the canvas',
            actual: [
              await page.locator('.listening .caption, .composer').count(),
              await page.getByText(/For the next round/).count(),
              await page.locator('[data-person]').count(),
            ],
            expected: [0, 0, 2],
          })
          first.resolve()
          await page.locator('.wire-label text').filter({ hasText: 'Guides' }).waitFor({ state: 'attached' })
          releaseReview.resolve()
          await page.locator('.wire-label text').filter({ hasText: 'Leads' }).waitFor({ state: 'attached' })
        } finally {
          await page.evaluate((id) => window.clearInterval(id), stream)
          first.resolve()
          releaseReview.resolve()
          late.resolve()
        }
        await page.getByText('Listening', { exact: true }).waitFor()
        await maybeScreenshot(page, 'canvas-live.png', { envVar: 'SKY_PEOPLE_SCREENSHOTS' })
        assert({
          given: 'a preview and a review during continuous speech',
          should: 'start both requests and correct the line without committing audio',
          actual: [
            seen.includes('preview'),
            seen.includes('review'),
            await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.commits),
            await page.locator('.wire-label text').allTextContents(),
          ],
          expected: [true, true, 0, ['Leads']],
        })
        await button('Done').click()
        await page.waitForFunction(() => (window as unknown as DictationWindow).entryAudio.commits === 1)
        await sendEvent(page, { type: 'input_audio_buffer.committed', item_id: 'word' })
        await sendEvent(page, {
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'word',
          transcript: 'Add Jane and Robin. Jane reports to Robin.',
        })
        await button('Start voice mode').waitFor()
        assert({
          given: 'a name check that could not return text',
          should: 'leave the draft ready for review without requiring Send or repopulating the typing field',
          actual: [
            await page.locator('[data-person]').count(),
            await page.locator('.wire-label text').allTextContents(),
            await page.getByLabel('Ask Sky', { exact: true }).inputValue(),
            await button('Apply request').count(),
            errors,
          ],
          expected: [2, ['Manages'], '', 0, []],
        })
      },
    )
  },
)

test(
  {
    name: 'Group canvas resolves names during speech and keeps the chosen profile across spelling changes',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: EMPTY,
        tempPrefix: 'sky-canvas-name-choice-',
        file: 'time/' + dayFile(DAY),
        store: true,
        people: true,
        files: {
          'people/Morgan.md': '---\nname: Morgan Sample\n---\n',
          'people/Cara.md': '---\nname: Cara Example\ntags: family\n---\n',
          'people/Kara.md': '---\nname: Kara Sample\norg: Atlas Studio\n---\n',
          'people/Jane.md': '---\nname: Jane Doe\n---\n',
        },
      },
      async ({ page, origin, errors }) => {
        await connectGroupVoice(page)
        page.setDefaultTimeout(7000)
        const spoken = 'The name of this group is My Household. Add Jane and Cara again. Cara reports to Jane.'
        const checked = 'Add Jane and Kara again, Kara reports to Jane.'
        await page.route('**/group/dictation/names', (r) => r.fulfill({ json: { text: checked } }))
        await page.route('**/group/interpret', (r) => r.fulfill({ json: { changes: [] } }))
        const questions: unknown[] = []
        await page.route('**/group/resolve', (r) => {
          const { group, members, mentions } = r.request().postDataJSON()
          questions.push([group, members, mentions[0].name, mentions[0].ids.length])
          return r.fulfill({ json: [{ key: 'cara', id: 'people/Cara.md' }] })
        })
        await page.goto(origin + '/groups/~new')
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        await button('Start voice mode').click()
        await page.getByText('Listening', { exact: true }).waitFor()
        await sendEvent(page, {
          type: 'conversation.item.input_audio_transcription.delta',
          item_id: 'word',
          delta: spoken,
        })
        await button('View Cara Example').waitFor()
        await button('Done').click()
        await page.waitForFunction(() => (window as unknown as DictationWindow).entryAudio.commits === 1)
        await sendEvent(page, { type: 'input_audio_buffer.committed', item_id: 'word' })
        await sendEvent(page, {
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'word',
          transcript: checked,
        })
        await button('Start voice mode').waitFor()
        assert({
          given: 'a draft named in the same utterance and a homophone in the final transcript',
          should: 'ask once with the other members, keep the contextual choice and skip the chooser',
          actual: [
            questions,
            await button('View Cara Example').count(),
            await button('View Kara Sample').count(),
            await page.getByRole('dialog').count(),
            errors,
          ],
          expected: [[['My Household', ['Jane Doe'], 'cara', 2]], 1, 0, 0, []],
        })
        await page.waitForFunction(() => document.title === 'sky · My Household · Canvas')
        await button('View Cara Example').click()
        await page.locator('.person-inspector').waitFor()
        await button('View Jane Doe').click()
        await page.waitForFunction(() => document.title === 'sky · Jane Doe · My Household')
        await button('View Cara Example').click()
        await button('Change match').click()
        await page.getByRole('dialog').getByText('Kara Sample', { exact: true }).click()
        await button('View Kara Sample').waitFor()
        assert({
          given: 'the owner corrects an automatic choice on its card',
          should: 'replace the person in place and keep the line',
          actual: [await button('View Cara Example').count(), await page.locator('.wire.hierarchy').count(), errors],
          expected: [0, 1, []],
        })
        await button('Undo (⌘ Z)').click()
        await button('View Cara Example').waitFor()
        const input = page.getByLabel('Ask Sky', { exact: true })
        await input.fill('Add Morgan Example. Morgan Example reports to Jane.')
        await input.press('Enter')
        await button('View Morgan Example').click()
        await page.getByLabel('Use an existing profile').waitFor()
        await page.getByRole('dialog').getByText('Morgan Sample', { exact: true }).click()
        await button('View Morgan Sample').waitFor()
        assert({
          given: 'a draft card with a misheard surname and a connection',
          should: 'offer the existing first-name match and keep the connection after correction',
          actual: [await button('View Morgan Example').count(), await page.locator('.wire.hierarchy').count(), errors],
          expected: [0, 2, []],
        })
      },
    )
  },
)

test(
  {
    name: 'Group canvas checks even a familiar first name while listening and reuses the result on Done',
    timeout: 60000,
  },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: EMPTY,
        tempPrefix: 'sky-voice-spelling-',
        file: 'time/' + dayFile(DAY),
        store: true,
        people: true,
        files: {
          'people/Jane.md': '---\nname: Jane Doe\n---\n',
          'people/Mara.md': '---\nname: Mara Example\n---\n',
          'people/Mira.md': '---\nname: Mira Doe\n---\n',
          'people/Sam.md': '---\nname: Sam Doe\n---\n',
        },
      },
      async ({ page, origin, errors }) => {
        await connectGroupVoice(page)
        page.setDefaultTimeout(7000)
        const phrase = 'My Household. Add Jane and Mara'
        const more = ' and Sam'
        const checked: string[] = []
        const release = Promise.withResolvers<void>()
        await page.route('**/group/interpret', (r) => r.fulfill({ json: { changes: [] } }))
        await page.route('**/group/dictation/names', async (r) => {
          const { text } = r.request().postDataJSON()
          checked.push(text)
          if (checked.length === 1) await release.promise
          return r.fulfill({ json: { text: text.replace('Jane and Mara', 'Mira') } })
        })
        await page.goto(origin + '/groups/~new')
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        const delta = (value: string) =>
          sendEvent(page, { type: 'conversation.item.input_audio_transcription.delta', item_id: 'word', delta: value })
        await button('Start voice mode').click()
        await page.getByText('Listening', { exact: true }).waitFor()
        const secondReply = page.waitForResponse(
          (r) => r.url().endsWith('/group/dictation/names') && r.request().postDataJSON().text === phrase + more,
        )
        try {
          await Promise.all([page.waitForRequest('**/group/dictation/names'), delta(phrase)])
          await button('View Mara Example').waitFor()
          await delta(more)
          await button('View Sam Doe').waitFor()
        } finally {
          release.resolve()
        }
        await button('View Mira Doe').waitFor()
        await page.getByText('Listening', { exact: true }).waitFor()
        await secondReply
        assert({
          given: 'one spelling correction, an omitted adjacent name and another person added during the check',
          should: 'correct only the intended card and retain the other two without committing audio',
          actual: [
            await button('View Mara Example').count(),
            await button('View Jane Doe').count(),
            await button('View Sam Doe').count(),
            await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.commits),
          ],
          expected: [0, 1, 1, 0],
        })
        await button('Done').click()
        await page.waitForFunction(() => (window as unknown as DictationWindow).entryAudio.commits === 1)
        await sendEvent(page, { type: 'input_audio_buffer.committed', item_id: 'word' })
        await sendEvent(page, {
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'word',
          transcript: phrase + more + '.',
        })
        await button('Start voice mode').waitFor()
        assert({
          given: 'the same transcript finalized with a period',
          should: 'retain the corrected card and avoid paying for a duplicate spelling check',
          actual: [checked, await button('View Mira Doe').count(), await page.locator('[data-person]').count(), errors],
          expected: [[phrase, phrase + more], 1, 3, []],
        })
      },
    )
  },
)

test(
  { name: 'Group canvas keeps the spoken roster and suggests a name while listening', timeout: 60000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: EMPTY,
        tempPrefix: 'sky-voice-roster-',
        file: 'time/' + dayFile(DAY),
        store: true,
        people: true,
        files: {
          'me/about.md': '# About Me - Jane Doe\n',
          'people/Jane.md': '---\nname: Jane Doe\n---\n',
          'people/Robin.md': '---\nname: Robin Doe\ntags: family\n---\n',
          'people/Sam.md': '---\nname: Sam Doe\ntags: family\n---\n',
          'people/Alex.md': '---\nname: Alex Doe\n---\n',
        },
      },
      async ({ page, origin, errors }) => {
        await connectGroupVoice(page)
        page.setDefaultTimeout(7000)
        const shortened = 'Add Sam and myself.'
        const titles: string[][] = []
        await page.route('**/group/interpret', (r) => r.fulfill({ json: { changes: [] } }))
        await page.route('**/group/dictation/names', (r) => r.fulfill({ json: { text: shortened } }))
        await page.route('**/group/title', (r) => {
          titles.push(
            r
              .request()
              .postDataJSON()
              .members.map((m: { id: string }) => m.id),
          )
          return r.fulfill({ json: { name: 'Doe Household' } })
        })
        await page.goto(origin + '/groups/~new')
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        await button('Start voice mode').click()
        await page.getByText('Listening', { exact: true }).waitFor()
        const correction = page.waitForResponse('**/group/dictation/names')
        for (const delta of ['My bro', 'ther', ' Robin, Sam and myself.'])
          await sendEvent(page, { type: 'conversation.item.input_audio_transcription.delta', item_id: 'word', delta })
        await correction
        await page.waitForFunction(() => document.title === 'sky · Doe Household · Canvas')
        await page.getByText('Listening', { exact: true }).waitFor()
        assert({
          given: 'a spelling check drops a name and the speaker has an existing profile',
          should: 'show the complete roster and suggested title before the speaker clicks Done',
          actual: [
            await button('View Robin Doe').count(),
            await button('View Jane Doe').count(),
            await page.locator('[data-person]').count(),
            await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.commits),
          ],
          expected: [1, 1, 3, 0],
        })
        await button('Done').click()
        await page.waitForFunction(() => (window as unknown as DictationWindow).entryAudio.commits === 1)
        await sendEvent(page, { type: 'input_audio_buffer.committed', item_id: 'word' })
        await sendEvent(page, {
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'word',
          transcript: shortened,
        })
        await button('Start voice mode').waitFor()
        await button('Save group').click()
        const dialog = page.getByRole('dialog')
        assert({
          given: 'the same omission in the final transcript',
          should: 'prefill the editable title once and leave every actual person in the draft',
          actual: [
            await dialog.getByLabel('Group name').inputValue(),
            await dialog.getByText('Add Robin Doe', { exact: true }).count(),
            titles,
          ],
          expected: ['Doe Household', 1, [['people/Robin.md', 'people/Sam.md', 'people/Jane.md']]],
        })
        await button('Cancel').click()
        await button('Doe Household').click()
        await dialog.getByLabel('Group name').fill('Atlas Club')
        await button('Apply').click()
        const input = page.getByLabel('Ask Sky', { exact: true })
        await input.fill('Add Alex and me')
        await input.press('Enter')
        await button('View Alex Doe').waitFor()
        await page.waitForFunction(() => document.title === 'sky · Atlas Club · Canvas')
        assert({
          given: 'an explicit title and the owner mentioned a second time',
          should: 'keep that title and reuse the same card',
          actual: [await page.locator('[data-person]').count(), errors],
          expected: [4, []],
        })
      },
    )
  },
)

test(
  { name: 'Group canvas draws a shared family branch before Done and respects manual changes', timeout: 60000 },
  async (t) => {
    await runWysiwygE2e(
      t,
      {
        initialMarkdown: EMPTY,
        tempPrefix: 'sky-voice-family-',
        file: 'time/' + dayFile(DAY),
        store: true,
        people: true,
        files: {
          'me/about.md': '# About Me - Jane Doe\n',
          'groups/Sample.md': '---\nname: Sample Household\n---\n',
          'people/Jane.md': '---\nname: Jane Doe\ngroups: [Sample Household]\n---\n',
          'people/Pat.md': '---\nname: Pat Sample\ngroups: [Sample Household]\n---\nMy spouse.\n',
          'people/Alex.md': '---\nname: Alex Doe\ngroups: [Sample Household]\ntags: social/family/son\n---\n',
          'people/Mira.md': '---\nname: Mira Doe\ntags: social/family/daughter\n---\n',
          'people/Sam.md': '---\nname: Sam Doe\ntags: social/family/son\n---\n',
          'people/Taylor.md': '---\nname: Taylor Doe\ntags: family/child\n---\n',
        },
      },
      async ({ page, origin, errors }) => {
        await connectGroupVoice(page)
        page.setDefaultTimeout(7500)
        await page.setViewportSize({ width: 1100, height: 770 })
        await page.route('**/group/interpret', (r) => r.fulfill({ json: { changes: [] } }))
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        const lines = page.locator('.wire.hierarchy')
        await page.goto(origin + '/groups/Sample%20Household')
        await button('Saved').waitFor()
        const before = await lines.count()
        await button('Auto-arrange').click()
        await lines.nth(1).waitFor({ state: 'attached' })
        await button('Save group').waitFor()
        assert({
          given: 'a saved group without a diagram',
          should: 'leave it unchanged on open and draft both parent links on Arrange',
          actual: [before, await lines.count()],
          expected: [0, 2],
        })
        await button('Undo (⌘ Z)').click()
        await button('Saved').waitFor()
        await page.goto(origin + '/groups/~new')
        const phrase = 'My Household. Add myself, Pat, Alex, Mira, Sam and Taylor.'
        await button('Start voice mode').click()
        await page.getByText('Listening', { exact: true }).waitFor()
        await sendEvent(page, {
          type: 'conversation.item.input_audio_transcription.delta',
          item_id: 'word',
          delta: phrase,
        })
        await lines.nth(7).waitFor({ state: 'attached' })
        const rows = () =>
          page
            .locator('.person-card')
            .evaluateAll((cards) =>
              [...new Set(cards.map((c) => (c as HTMLElement).style.top))].map(
                (y) => cards.filter((c) => (c as HTMLElement).style.top === y).length,
              ),
            )
        assert({
          given: 'an owner, a spouse and four children in an explicitly named roster',
          should: 'arrange both parents above all four children without adding cards or committing audio',
          actual: [
            await rows(),
            await lines.count(),
            await page.locator('.wire [marker-end]').count(),
            await page.evaluate(() => (window as unknown as DictationWindow).entryAudio.commits),
          ],
          expected: [[2, 4], 8, 0, 0],
        })
        await button('Done').click()
        await page.waitForFunction(() => (window as unknown as DictationWindow).entryAudio.commits === 1)
        await sendEvent(page, { type: 'input_audio_buffer.committed', item_id: 'word' })
        await sendEvent(page, {
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'word',
          transcript: phrase,
        })
        await button('Start voice mode').waitFor()
        await page.mouse.move(2, 2)
        const settled = async () =>
          page.locator('.sky-group-canvas').evaluate((el) =>
            Promise.all(
              el
                .getAnimations({ subtree: true })
                .filter((a) => a.effect?.getComputedTiming().iterations === 1)
                .map((a) => a.finished.catch(() => {})),
            ),
          )
        await settled()
        await maybeScreenshot(page, 'canvas-family.png', { envVar: 'SKY_PEOPLE_SCREENSHOTS' })
        const visibleHandles = () =>
          page
            .locator('.port')
            .evaluateAll((nodes) => nodes.filter((el) => getComputedStyle(el).pointerEvents !== 'none').length)
        const idle = await visibleHandles()
        await button('View Jane Doe').focus()
        const focused = await visibleHandles()
        await button('View Jane Doe').blur()
        await button('View Jane Doe').hover()
        const hovered = await visibleHandles()
        await button('Draw line').click()
        const drawing = await visibleHandles()
        await page.keyboard.press('Escape')
        assert({
          given: 'idle cards, keyboard focus, one hovered card and the drawing tool',
          should: 'show connection handles only where needed',
          actual: [idle, focused, hovered, drawing],
          expected: [0, 1, 1, 6],
        })
        await button('Undo (⌘ Z)').click()
        await lines.first().waitFor({ state: 'detached' })
        await button('Redo (⌘ Shift Z)').click()
        await lines.nth(7).waitFor({ state: 'attached' })
        await page.setViewportSize({ width: 390, height: 810 })
        await page.waitForFunction(
          () => new Set([...document.querySelectorAll<HTMLElement>('.person-card')].map((c) => c.style.top)).size === 3,
        )
        await settled()
        await maybeScreenshot(page, 'canvas-family-phone.png', { envVar: 'SKY_PEOPLE_SCREENSHOTS' })
        const mobileRows = await rows()
        await page.setViewportSize({ width: 1100, height: 770 })
        await button('View Alex Doe').click()
        const detail = page.getByRole('dialog')
        await detail.getByRole('button', { name: /Jane Doe.*Child of/ }).click()
        await detail.getByRole('button', { name: 'Remove connection' }).click()
        await lines.nth(7).waitFor({ state: 'detached' })
        await button('Save group').click()
        await detail.getByText('6 people · 7 connections').waitFor()
        await detail.getByRole('button', { name: 'Save group' }).click()
        await button('Saved').waitFor()
        await page.reload()
        await button('Saved').waitFor()
        await button('Auto-arrange').click()
        await lines.nth(6).waitFor({ state: 'attached' })
        await settled()
        await maybeScreenshot(page, 'canvas-family-edited.png', { envVar: 'SKY_PEOPLE_SCREENSHOTS' })
        assert({
          given: 'a phone view and removal of one suggested link',
          should: 'keep two columns and preserve the edit after saving, reloading and arranging',
          actual: [mobileRows, await lines.count(), await page.title(), errors],
          expected: [[2, 2, 2], 7, 'sky · My Household · Canvas', []],
        })
      },
    )
  },
)
