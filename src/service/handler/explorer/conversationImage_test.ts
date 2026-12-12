import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { makeTempDir } from '#shared/fs/mod.ts'
import dayDir from '#shared/nbfs/dayDir.ts'
import { assert, test } from '#test'
import { attachmentCandidates } from '../attachments/mod.ts'
import { imageHref, isImage, needsImageConversion } from './conversationImage.ts'
import { createExplorerRoutes } from './mod.ts'

const MESSAGE = `time/${dayDir('2026-03-10')}/actions/messages/16-16_signal_Jane_Photo-update.md`
const SLACK = `time/${dayDir('2026-03-10')}/actions/messages/09-00_slack_Sam_Design-review.md`
const OTHER = `time/${dayDir('2026-03-10')}/actions/messages/09-05_signal_Sam_Hello.md`

async function notebook() {
  const base = await makeTempDir({ prefix: 'sky-conversation-image-' })
  const userDataDir = path.join(base, 'user-data')
  const write = async (file: string, content: string) => {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, content)
  }
  await write(
    path.join(base, MESSAGE),
    '---\nfrom: Jane Doe\nmedium: Signal\nattachments:\n  - file: photo.png\n  - file: shot.heic\n  - file: beside.jpg\n  - file: gone.heic\n  - file: spec.pdf\n---\n\n## 2026-03-10 16:16 - **Jane Doe**\n\n📎 shot.heic\n',
  )
  await write(
    path.join(base, SLACK),
    '---\nfrom: Sam Rivera\nmedium: Slack\n---\n\n# Design review\n\n## Conversation\n\n### 2026-03-10 09:00 - **Sam Rivera**\n\n[board photo.heic](#attachment-slack-F01)\n\n## Attachments\n\n<a id="attachment-slack-F01"></a>\n\n### board photo.heic\n\n[Original file](<design-review/board%20photo.heic>)\n',
  )
  await write(path.join(base, OTHER), '---\nfrom: Sam Rivera\nmedium: Signal\n---\n\nHello.\n')
  await write(path.join(base, 'people', 'Jane-Doe.md'), '---\nname: Jane Doe\n---\n')

  const kept = (docPath: string, name: string) =>
    attachmentCandidates(path.posix.join(path.posix.dirname(docPath), name), userDataDir, docPath).at(-1)!
  await write(kept(MESSAGE, 'photo.png'), 'synthetic-png-bytes')
  await write(kept(MESSAGE, 'shot.heic'), 'synthetic-heic-bytes')
  await write(kept(MESSAGE, 'spec.pdf'), 'synthetic-pdf-bytes')
  await write(kept(SLACK, 'design-review/board photo.heic'), 'synthetic-slack-heic')
  await write(path.join(base, path.dirname(MESSAGE), 'beside.jpg'), 'kept beside the document')

  const conversions: string[] = []
  const app = createExplorerRoutes({
    markdownBaseDir: base,
    markdownDirs: ['time', 'people'].map((name) => path.join(base, name)),
    conversation: {
      timeDir: path.join(base, 'time'),
      store: () => null,
      profiles: () => null,
      image: {
        userDataDir,
        cacheDir: path.join(base, 'cache'),
        convert: async (input, output) => {
          conversions.push(path.basename(input))
          await writeFile(output, `jpeg:${path.basename(input)}`)
        },
      },
    },
  })
  return { app, conversions }
}

test({ name: 'conversation image - classifies browser-native and convertible image extensions' }, () => {
  assert({
    given: 'browser-native images, HEIC/TIFF photos, and non-image files',
    should: 'recognize all images and mark only HEIC/HEIF/TIFF for conversion',
    actual: {
      image: ['a.png', 'a.JPG', 'a.webp', 'a.gif', 'a.avif', 'a.svg', 'a.heic', 'a.TIFF', 'a.pdf', 'a.m4a', 'a'].map(
        isImage,
      ),
      convert: ['a.png', 'a.jpg', 'a.heic', 'a.HEIF', 'a.tif', 'a.TIFF', 'a.pdf'].map(needsImageConversion),
    },
    expected: {
      image: [true, true, true, true, true, true, true, true, false, false, false],
      convert: [false, false, true, true, true, true, false],
    },
  })
})

test({ name: 'conversation image - browser-native images go out directly without converting' }, async () => {
  const { app, conversions } = await notebook()
  const native = await app.request(imageHref(MESSAGE, 'photo.png').replace('/explorer/_api', ''))
  const beside = await app.request(imageHref(MESSAGE, 'beside.jpg').replace('/explorer/_api', ''))

  assert({
    given: 'a PNG in day attachments and a JPEG beside the document',
    should: 'serve each with its image content type and convert nothing',
    actual: [
      [native.status, native.headers.get('content-type'), await native.text()],
      [beside.status, beside.headers.get('content-type'), await beside.text()],
      conversions,
    ],
    expected: [[200, 'image/png', 'synthetic-png-bytes'], [200, 'image/jpeg', 'kept beside the document'], []],
  })
})

test({ name: 'conversation image - HEIC photos convert once and handle percent-encoded Slack paths' }, async () => {
  const { app, conversions } = await notebook()
  const url = imageHref(MESSAGE, 'shot.heic').replace('/explorer/_api', '')
  const [first, second] = await Promise.all([app.request(url), app.request(url)])
  const third = await app.request(url)
  const slack = await app.request(imageHref(SLACK, 'design-review/board photo.heic').replace('/explorer/_api', ''))

  assert({
    given: 'a HEIC photo requested twice concurrently then again, plus a Slack HEIC with spaces',
    should: 'convert each once and serve JPEG bytes',
    actual: [
      [first.status, first.headers.get('content-type'), await first.text()],
      [second.status, await second.text()],
      [third.status, await third.text()],
      [slack.status, slack.headers.get('content-type'), await slack.text()],
      conversions,
    ],
    expected: [
      [200, 'image/jpeg', 'jpeg:shot.heic'],
      [200, 'jpeg:shot.heic'],
      [200, 'jpeg:shot.heic'],
      [200, 'image/jpeg', 'jpeg:board photo.heic'],
      ['shot.heic', 'board photo.heic'],
    ],
  })
})

test({ name: 'conversation image - refuses files the message does not name or that are not images' }, async () => {
  const { app } = await notebook()
  const ask = async (relativePath: string, file: string) =>
    (await app.request(imageHref(relativePath, file).replace('/explorer/_api', ''))).status

  assert({
    given: 'an unnamed image, traversal, a named PDF, a missing file, a profile, and a message without files',
    should: 'refuse each with 404',
    actual: [
      await ask(MESSAGE, 'other.png'),
      await ask(MESSAGE, '../../../../../people/Jane-Doe.md'),
      await ask(MESSAGE, 'spec.pdf'),
      await ask(MESSAGE, 'gone.heic'),
      await ask('people/Jane-Doe.md', 'photo.png'),
      await ask(OTHER, 'photo.png'),
    ],
    expected: [404, 404, 404, 404, 404, 404],
  })
})
