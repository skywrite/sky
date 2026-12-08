import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import {
  createCardStaging,
  isHeicBytes,
  normalizeCardSite,
  rasterImageInfo,
  sanitizeBusinessCardDraft,
} from './businessCard.ts'

// 1×1 transparent PNG
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
)

test('Business card helpers validate raster images, normalize sites, and sanitize extracted drafts', () => {
  assert({
    given: 'PNG, SVG, and HEIC headers',
    should: 'allow inert raster formats, reject SVG, and detect HEIC containers',
    actual: [
      rasterImageInfo(TINY_PNG)?.mediaType,
      rasterImageInfo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
      isHeicBytes(Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63])),
    ],
    expected: ['image/png', null, true],
  })

  assert({
    given: 'printed website values from a business card',
    should: 'normalize valid domains and reject non-URLs or emails',
    actual: [
      normalizeCardSite('harbor.example'),
      normalizeCardSite('https://www.linkedin.com/in/marcus-vance/'),
      normalizeCardSite('marcus@harbor.example'),
      normalizeCardSite('javascript:alert(1)'),
    ],
    expected: ['https://harbor.example/', 'https://www.linkedin.com/in/marcus-vance/', null, null],
  })

  const clean = sanitizeBusinessCardDraft({
    name: '  Marcus Vance \n',
    aliases: ['Marc', 'marc'],
    title: 'Managing Director',
    organizations: ['Harbor Advisory Group'],
    emailBusiness: ['MARCUS@harbor.example', 'not-an-email'],
    emailPersonal: [],
    phoneBusiness: ['+1 (555) 234-5678', '123'],
    phonePersonal: [],
    sites: ['harbor.example', 'https://harbor.example'],
    location: 'Boston, MA, USA',
    notes: '240 Beacon Way, Suite 1400',
  })

  assert({
    given: 'raw extracted business card fields',
    should: 'dedupe, drop invalid emails or short phone numbers, and normalize URLs',
    actual: clean,
    expected: {
      name: 'Marcus Vance',
      aliases: ['Marc'],
      title: 'Managing Director',
      organizations: ['Harbor Advisory Group'],
      emailBusiness: ['marcus@harbor.example'],
      emailPersonal: [],
      phoneBusiness: ['+1 (555) 234-5678'],
      phonePersonal: [],
      sites: ['https://harbor.example/'],
      location: 'Boston, MA, USA',
      notes: '240 Beacon Way, Suite 1400',
    },
  })
})

test('Card staging stores normalized images, rejects path traversal, and cleans up on discard', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-card-staging-test-'))
  try {
    const staging = createCardStaging(dir)
    const staged = await staging.stage('front', TINY_PNG, 'card.png')
    const found = await staging.read(staged.id)
    const bytes = found ? await readFile(found.filePath) : null
    const badId = await staging.read('../secret')
    await staging.discard(staged.id)
    const afterDiscard = await staging.read(staged.id)

    let rejectedSvg = false
    try {
      await staging.stage('front', Buffer.from('<svg></svg>'), 'card.svg')
    } catch {
      rejectedSvg = true
    }

    assert({
      given: 'a staged PNG business card photo',
      should: 'persist readable bytes, reject non-UUID reads and SVGs, and remove files on discard',
      actual: [found?.mediaType, bytes?.equals(TINY_PNG), badId, afterDiscard, rejectedSvg],
      expected: ['image/png', true, null, null, true],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
