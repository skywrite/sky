import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import MarkdownStore from '#shared/models/Markdown/Store/mod.ts'
import { assert, test } from '#test'
import { linkedPhotosOf } from './photos.ts'

async function makeFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-people-photos-test-'))
  const dirs = ['people', 'orgs', 'time', 'places', 'library'].map((d) => path.join(root, d))
  await Promise.all(dirs.map((d) => mkdir(d, { recursive: true })))
  const store = await MarkdownStore.build({
    peopleDirs: [path.join(root, 'people')],
    orgDirs: [path.join(root, 'orgs')],
    timeDirs: [path.join(root, 'time')],
    placesDir: path.join(root, 'places'),
    libraryDir: path.join(root, 'library'),
  })
  const seed = async (rel: string, raw: string) => {
    const abs = path.join(root, rel)
    await mkdir(path.dirname(abs), { recursive: true })
    await writeFile(abs, raw)
    store.set(abs, raw)
  }
  return { root, store, seed, close: () => rm(root, { recursive: true, force: true }) }
}

test('linkedPhotosOf collects visual attachments by name or alias, extracts date/place, and excludes messages and profile cards', async () => {
  const f = await makeFixture()
  try {
    await f.seed(
      'people/Jane-Doe.md',
      [
        '---',
        'name: Jane Doe',
        'alt: Janie',
        'attachments:',
        '  - file: jane-card-front.jpg',
        '    rel: Jane Doe',
        '---',
        '',
        'About Jane.',
      ].join('\n'),
    )
    await f.seed('places/locations/US/VT.md', '---\nname: Vermont\nkind: region\n---\n')
    await f.seed(
      'places/locations/US/VT/Burlington.md',
      '---\nname: Burlington\nkind: city\nparent: places/US/VT\n---\n',
    )
    await f.seed('places/locations/FR/Paris.md', '---\nname: Paris\ncountry: France\n---\n')

    // Journal entry with two photos (one via alias, one video) + one PDF
    await f.seed(
      'time/2026/W42/10-18/journal/Lake-Weekend.md',
      [
        '---',
        'title: Lake Weekend',
        'attachments:',
        '  - file: 2026-10-18_16-42_Dock-Sunset.jpg',
        '    rel: [Jane Doe, places/US/VT/Burlington]',
        '    caption: Golden hour on the dock.',
        '  - file: 2026-10-18_17-05_Sailboat-Clip.mov',
        '    rel: Janie',
        '  - file: receipt.pdf',
        '    rel: Jane Doe',
        '---',
        '',
        'Weekend notes.',
      ].join('\n'),
    )

    // Older journal entry in Paris where photo filename carries EXIF date from a different day
    await f.seed(
      'time/2026/W24/06-15/journal/Paris-Trip.md',
      [
        '---',
        'title: Paris Trip',
        'where: places/FR/Paris',
        'attachments:',
        '  - file: 2026-06-14_18-05_Bookshop-Walk.jpg',
        '    rel: Jane Doe',
        '---',
        '',
        'Walked along the Left Bank.',
      ].join('\n'),
    )

    // Pulled-in message capture should be excluded
    await f.seed(
      'time/2026/W42/10-19/actions/messages/10-00_slack_Jane-Update.md',
      [
        '---',
        'summary: Slack update',
        'attachments:',
        '  - file: inline-screenshot.png',
        '    rel: Jane Doe',
        '---',
        '',
        'Screenshot from Slack.',
      ].join('\n'),
    )

    const photos = linkedPhotosOf(f.store, f.root, 'people/Jane-Doe.md', () => true)
    assert({
      given: 'documents with tagged photos, a video, a PDF, a business card, and a message capture',
      should: 'return only document photos/videos sorted newest first with capture date and place metadata',
      actual: photos.map((p) => ({
        file: p.file,
        kind: p.kind,
        date: p.date,
        docDate: p.docDate,
        docTitle: p.docTitle,
        placeRef: p.placeRef,
        placeLabel: p.placeLabel,
        caption: p.caption,
      })),
      expected: [
        {
          file: '2026-10-18_17-05_Sailboat-Clip.mov',
          kind: 'video',
          date: '2026-10-18',
          docDate: '2026-10-18',
          docTitle: 'Lake Weekend',
          placeRef: undefined,
          placeLabel: undefined,
          caption: '',
        },
        {
          file: '2026-10-18_16-42_Dock-Sunset.jpg',
          kind: 'photo',
          date: '2026-10-18',
          docDate: '2026-10-18',
          docTitle: 'Lake Weekend',
          placeRef: 'places/US/VT/Burlington',
          placeLabel: 'Burlington, VT, USA',
          caption: 'Golden hour on the dock.',
        },
        {
          file: '2026-06-14_18-05_Bookshop-Walk.jpg',
          kind: 'photo',
          date: '2026-06-14',
          docDate: '2026-06-15',
          docTitle: 'Paris Trip',
          placeRef: 'places/FR/Paris',
          placeLabel: 'Paris, France',
          caption: '',
        },
      ],
    })
  } finally {
    await f.close()
  }
})
