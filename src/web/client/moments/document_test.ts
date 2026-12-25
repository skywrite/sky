import { assert, test } from '#test'
import { readFrontmatter, writeValue } from '../frontmatter/model.ts'
import {
  appendWho,
  applyMomentAttachmentPatch,
  BLANK_MOMENT,
  composeMomentDocument,
  exifTimeFromFilename,
  fillWhereIfBlank,
  headingTitleOf,
  mergeMomentTags,
  momentTimeOf,
  momentWhenFromTimes,
  splitMomentDocument,
  syncMomentSummary,
  tagListOf,
  titleFromMediaFiles,
  untaggedPhotoPeople,
  whoListOf,
} from './document.ts'

test('untaggedPhotoPeople finds photo-tagged people not yet in document who: and ignores places', () => {
  const suggestions = untaggedPhotoPeople(
    [
      { file: 'a.jpg', rel: ['Jane Doe', 'places/FR/Paris', 'Sam Park'], caption: '' },
      { file: 'b.jpg', rel: ['Sam Park', 'Maya Lin'], caption: '' },
    ],
    ['Jane Doe'],
  )
  assert({
    given: 'photos tagged with Jane Doe, Sam Park, Maya Lin, and Paris while Jane Doe is already in who:',
    should: 'suggest only Sam Park and Maya Lin once each',
    actual: suggestions,
    expected: ['Sam Park', 'Maya Lin'],
  })
})

test('appendWho and fillWhereIfBlank update frontmatter without overwriting existing place', () => {
  const initial = 'summary: Park Walk\nwhen: 15:00\ntype: Moment\n'
  const withWho = appendWho(appendWho(initial, 'Jane Doe'), 'Sam Park')
  const withPlace = fillWhereIfBlank(withWho, 'places/FR/Paris')
  const preservedPlace = fillWhereIfBlank(withPlace, 'places/US/NY/New-York')

  assert({
    given: 'a moment updated with who: and GPS place ref',
    should: 'append people cleanly and preserve an already-set where:',
    actual: {
      who: whoListOf(withPlace),
      hasParis: withPlace.includes('places/FR/Paris'),
      preserved: preservedPlace === withPlace,
      exifTime: exifTimeFromFilename('moments/Park-Walk/2026-06-14_15-42_Kite-Sunset.jpg'),
      title: [titleFromMediaFiles([{ name: 'IMG_4821.jpg' }]), titleFromMediaFiles([{ name: 'Kite-Sunset.jpg' }])],
    },
    expected: {
      who: ['Jane Doe', 'Sam Park'],
      hasParis: true,
      preserved: true,
      exifTime: '15:42',
      title: ['Moment', 'Kite Sunset'],
    },
  })
})

test('momentTimeOf and momentWhenFromTimes format canonical dates, ranges, and legacy bare times', () => {
  assert({
    given: 'canonical single, canonical range, and legacy bare when: values plus EXIF capture times',
    should: 'display clean times/ranges and build canonical When strings',
    actual: {
      canonicalRange: momentTimeOf('when: 2026-06-14 14:20 - 16:05\ntype: Moment\n'),
      canonicalSingle: momentTimeOf('when: 2026-06-14 14:20\ntype: Moment\n'),
      legacyBare: momentTimeOf('when: 14:20\ntype: Moment\n'),
      rangeBuilt: momentWhenFromTimes('2026-06-14', ['16:05', '14:20', '15:10']),
      singleBuilt: momentWhenFromTimes('2026-06-14', ['14:20', '14:20']),
    },
    expected: {
      canonicalRange: '14:20 – 16:05',
      canonicalSingle: '14:20',
      legacyBare: '14:20',
      rangeBuilt: '2026-06-14 14:20 - 16:05',
      singleBuilt: '2026-06-14 14:20',
    },
  })
})

test('applyMomentAttachmentPatch automatically promotes newly tagged photo people into Moment who:', () => {
  const initial = [
    'summary: Kite Afternoon',
    'when: 2026-06-14 15:30',
    'type: Moment',
    'attachments:',
    '  - file: moments/Kite-Afternoon/2026-06-14_15-30_Kite.jpg',
    '',
  ].join('\n')

  const afterJaneAndParis = applyMomentAttachmentPatch(initial, 'moments/Kite-Afternoon/2026-06-14_15-30_Kite.jpg', {
    rel: ['places/FR/Paris', 'Jane Doe'],
  })
  const afterSam = applyMomentAttachmentPatch(afterJaneAndParis, 'moments/Kite-Afternoon/2026-06-14_15-30_Kite.jpg', {
    rel: ['places/FR/Paris', 'Jane Doe', 'Sam Park'],
  })
  // If someone manually removes Jane Doe from who: later, editing a caption must not re-add her.
  const withoutJane = writeValue(afterSam, 'who', 'people', ['Sam Park'])
  const afterCaptionEdit = applyMomentAttachmentPatch(withoutJane, 'moments/Kite-Afternoon/2026-06-14_15-30_Kite.jpg', {
    caption: 'Flying a red kite.',
  })
  const whereRow = readFrontmatter(afterJaneAndParis).rows.find((row) => row.key === 'where')

  assert({
    given: 'a Moment photo tagged with a place and two people, followed by a manual who: removal and caption edit',
    should:
      'auto-add newly tagged people to who:, fill blank where:, and never re-add removed people on unrelated edits',
    actual: {
      whoAfterFirst: whoListOf(afterJaneAndParis),
      whereAfterFirst: whereRow?.value,
      whoAfterSecond: whoListOf(afterSam),
      whoAfterCaptionEdit: whoListOf(afterCaptionEdit),
    },
    expected: {
      whoAfterFirst: ['Jane Doe'],
      whereAfterFirst: ['places/FR/Paris'],
      whoAfterSecond: ['Jane Doe', 'Sam Park'],
      whoAfterCaptionEdit: ['Sam Park'],
    },
  })
})

test('mergeMomentTags adds new tags additively while respecting duplicates and suppressed removals', () => {
  const initial = 'summary: Kite Afternoon\ntags: Family/Outdoors\ntype: Moment\n'
  const suppressed = new Set(['personal/skip'])
  const merged = mergeMomentTags(initial, ['family/outdoors', 'Personal/Skip', 'Personal/Park'], suppressed)

  assert({
    given: 'existing tags, an incoming duplicate, a suppressed user-removed tag, and a new tag',
    should: 'keep existing tags, add only the new tag, and skip duplicates and suppressed tags',
    actual: tagListOf(merged),
    expected: ['Family/Outdoors', 'Personal/Park'],
  })
})

test('splitMomentDocument, composeMomentDocument, and syncMomentSummary round-trip cleanly', () => {
  const full = [
    '---',
    'summary: Kite Afternoon',
    'when: 2026-06-14 15:42',
    'type: Moment',
    'who: Jane Doe',
    '---',
    '',
    '# Kite Afternoon',
    '',
    'Wind picked up on the ridge.',
    '',
    '## Highlights',
    '',
    '- Kept the kite up for twenty minutes',
    '',
  ].join('\n')

  const blankParts = splitMomentDocument(BLANK_MOMENT)
  const fullParts = splitMomentDocument(full)
  const noHeading = '---\nsummary: Park Walk\ntype: Moment\n---\n\nSunny afternoon.\n'
  const noHeadingParts = splitMomentDocument(noHeading)
  const syncedExisting = syncMomentSummary(fullParts.frontmatter, 'Windy Kite Afternoon')
  const syncedBlank = syncMomentSummary(blankParts.frontmatter, 'New Title')

  assert({
    given: 'blank, full, and heading-less Moment markdown documents',
    should: 'split frontmatter/title/body cleanly, round-trip canonically, and sync existing summary: keys only',
    actual: {
      blankRoundTrip: composeMomentDocument(blankParts),
      fullParts,
      fullRoundTrip: composeMomentDocument(fullParts),
      noHeadingParts,
      headingInBlank: headingTitleOf(BLANK_MOMENT),
      headingInFull: headingTitleOf(full),
      syncedHasNewSummary: syncedExisting?.includes('summary: Windy Kite Afternoon') ?? false,
      syncedBlankUntouched: syncedBlank === blankParts.frontmatter,
    },
    expected: {
      blankRoundTrip: BLANK_MOMENT,
      fullParts: {
        frontmatter: 'summary: Kite Afternoon\nwhen: 2026-06-14 15:42\ntype: Moment\nwho: Jane Doe',
        title: 'Kite Afternoon',
        body: 'Wind picked up on the ridge.\n\n## Highlights\n\n- Kept the kite up for twenty minutes',
      },
      fullRoundTrip: full,
      noHeadingParts: {
        frontmatter: 'summary: Park Walk\ntype: Moment',
        title: 'Park Walk',
        body: 'Sunny afternoon.',
      },
      headingInBlank: '',
      headingInFull: 'Kite Afternoon',
      syncedHasNewSummary: true,
      syncedBlankUntouched: true,
    },
  })
})
