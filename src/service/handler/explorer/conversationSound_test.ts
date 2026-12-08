import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { makeTempDir } from '#shared/fs/mod.ts'
import dayDir from '#shared/nbfs/dayDir.ts'
import { assert, test } from '#test'
import { attachmentCandidates } from '../attachments/mod.ts'
import { isRecording, soundHref } from './conversationSound.ts'
import { createExplorerRoutes } from './mod.ts'

const MESSAGE = `time/${dayDir('2026-03-10')}/actions/messages/16-16_signal_Jane_Can-the-launch-move.md`
const OTHER = `time/${dayDir('2026-03-10')}/actions/messages/09-00_signal_Sam_Hello.md`

/** A notebook whose one voice-note day keeps two recordings with the day's attachments and one beside the document. */
async function notebook() {
  const base = await makeTempDir({ prefix: 'sky-conversation-sound-' })
  const userDataDir = path.join(base, 'user-data')
  const write = async (file: string, content: string) => {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, content)
  }
  await write(
    path.join(base, MESSAGE),
    '---\nfrom: Jane Doe\nmedium: Signal\nattachments:\n  - file: note.wav\n  - file: note.caf\n  - file: beside.m4a\n  - file: gone.m4a\n---\n\n## 2026-03-10 16:16 - **Jane Doe** (voice note, 0:02)\n\n🎤 Hello.\n',
  )
  await write(path.join(base, OTHER), '---\nfrom: Sam Rivera\nmedium: Signal\n---\n\nHello.\n')
  await write(path.join(base, 'people', 'Jane-Doe.md'), '---\nname: Jane Doe\n---\n')
  // The day's attachments, where a capture keeps what a message carried.
  const kept = (name: string) =>
    attachmentCandidates(path.posix.join(path.posix.dirname(MESSAGE), name), userDataDir, MESSAGE).at(-1)!
  await write(kept('note.wav'), '0123456789')
  await write(kept('note.caf'), 'a recording only Safari plays')
  await write(path.join(base, path.dirname(MESSAGE), 'beside.m4a'), 'kept beside the document')
  const conversions: string[] = []
  const app = createExplorerRoutes({
    markdownBaseDir: base,
    markdownDirs: ['time', 'people'].map((name) => path.join(base, name)),
    conversation: {
      timeDir: path.join(base, 'time'),
      store: () => null,
      profiles: () => null,
      sound: {
        userDataDir,
        cacheDir: path.join(base, 'cache'),
        convert: async (input, output) => {
          conversions.push(path.basename(input))
          await writeFile(output, 'converted')
        },
      },
    },
  })
  return { app, conversions }
}

test(
  { name: 'conversation sound - a recording a browser plays is sent as it is, in the ranges asked for' },
  async () => {
    const { app, conversions } = await notebook()
    const whole = await app.request(soundHref(MESSAGE, 'note.wav').replace('/explorer/_api', ''))
    const middle = await app.request(soundHref(MESSAGE, 'note.wav').replace('/explorer/_api', ''), {
      headers: { range: 'bytes=2-5' },
    })
    const beside = await app.request(soundHref(MESSAGE, 'beside.m4a').replace('/explorer/_api', ''))

    assert({
      given: 'a voice note kept with the day’s attachments, asked for whole and from its middle',
      should: 'send it as sound, say ranges are welcome, and convert nothing',
      actual: [
        [whole.status, whole.headers.get('content-type'), whole.headers.get('accept-ranges'), await whole.text()],
        [middle.status, middle.headers.get('content-range'), await middle.text()],
        conversions,
      ],
      expected: [[200, 'audio/wav', 'bytes', '0123456789'], [206, 'bytes 2-5/10', '2345'], []],
    })
    assert({
      given: 'a recording kept beside the document itself',
      should: 'find it there',
      actual: [beside.status, beside.headers.get('content-type'), await beside.text()],
      expected: [200, 'audio/mp4', 'kept beside the document'],
    })
  },
)

test({ name: 'conversation sound - a recording a browser will not play is converted once' }, async () => {
  const { app, conversions } = await notebook()
  const url = soundHref(MESSAGE, 'note.caf').replace('/explorer/_api', '')
  const [first, second] = await Promise.all([app.request(url), app.request(url)])
  const third = await app.request(url)

  assert({
    given: 'an iMessage voice note asked for twice at once, then again',
    should: 'convert it one time and send the converted sound each time',
    actual: [
      [first.status, first.headers.get('content-type'), await first.text()],
      [second.status, await second.text()],
      [third.status, await third.text()],
      conversions,
    ],
    expected: [[200, 'audio/mp4', 'converted'], [200, 'converted'], [200, 'converted'], ['note.caf']],
  })
})

test({ name: 'conversation sound - only a file the message names is ever sent' }, async () => {
  const { app } = await notebook()
  const ask = async (relativePath: string, file: string) =>
    (await app.request(soundHref(relativePath, file).replace('/explorer/_api', ''))).status

  assert({
    given:
      'a file the message does not name, a path that climbs out, a named file that is gone, a profile, a message with no files',
    should: 'refuse each',
    actual: [
      await ask(MESSAGE, 'other.wav'),
      await ask(MESSAGE, '../../../../../people/Jane-Doe.md'),
      await ask(MESSAGE, 'gone.m4a'),
      await ask('people/Jane-Doe.md', 'note.wav'),
      await ask(OTHER, 'note.wav'),
    ],
    expected: [404, 404, 404, 404, 404],
  })
})

test({ name: 'conversation sound - a recording is sound alone' }, () => {
  assert({
    given: 'what a phone records, what a browser plays, a video, a picture',
    should: 'count the first two as recordings',
    actual: ['a.caf', 'a.m4a', 'a.OGG', 'a.wav', 'a.mp4', 'a.webm', 'a.jpg', 'a'].map(isRecording),
    expected: [true, true, true, true, false, false, false, false],
  })
})
