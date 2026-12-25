import { assert, test } from '#test'
import type { ProfilePhoto } from '../../../service/handler/people/types.ts'
import { formatPhotoMonth, formatPhotoShortDate, groupProfilePhotos, shortPlaceLabel } from './photoGroups.ts'

const photo = (overrides: Partial<ProfilePhoto>): ProfilePhoto => ({
  id: `${overrides.docPath ?? 'time/2026/W42/10-18/journal/Test.md'}::${overrides.file ?? 'a.jpg'}`,
  file: 'a.jpg',
  docPath: 'time/2026/W42/10-18/journal/Test.md',
  docTitle: 'Test Entry',
  kind: 'photo',
  caption: '',
  rel: ['Jane Doe'],
  ...overrides,
})

test('formatPhotoMonth, formatPhotoShortDate, and shortPlaceLabel format dates and cities cleanly', () => {
  assert({
    given: 'ISO dates and place labels',
    should: 'format months and short dates via nbdt and trim redundant USA suffix only',
    actual: {
      month: formatPhotoMonth('2026-10-18'),
      shortDate: formatPhotoShortDate('2026-06-04'),
      usPlace: shortPlaceLabel('Burlington, VT, USA'),
      intlPlace: shortPlaceLabel('Paris, France'),
    },
    expected: {
      month: 'Oct 2026',
      shortDate: 'Jun 4',
      usPlace: 'Burlington, VT',
      intlPlace: 'Paris, France',
    },
  })
})

test('groupProfilePhotos splits contiguous sections by month and city', () => {
  const photos: ProfilePhoto[] = [
    photo({
      file: '1.jpg',
      date: '2026-10-18',
      placeRef: 'places/US/VT/Burlington',
      placeLabel: 'Burlington, VT, USA',
    }),
    photo({
      file: '2.jpg',
      date: '2026-10-04',
      placeRef: 'places/US/VT/Burlington',
      placeLabel: 'Burlington, VT, USA',
    }),
    photo({ file: '3.jpg', date: '2026-10-02', placeRef: 'places/FR/Paris', placeLabel: 'Paris, France' }),
    photo({ file: '4.jpg', date: '2026-09-22' }),
    photo({ file: '5.jpg' }),
  ]

  const groups = groupProfilePhotos(photos)
  assert({
    given: 'chronologically ordered photos spanning months, cities, and undated entries',
    should: 'merge contiguous same-month same-city items and break cleanly on city or month changes',
    actual: groups.map((g) => ({
      monthLabel: g.monthLabel,
      placeLabel: g.placeLabel,
      placeRef: g.placeRef,
      files: g.items.map((item) => item.file),
    })),
    expected: [
      {
        monthLabel: 'Oct 2026',
        placeLabel: 'Burlington, VT',
        placeRef: 'places/US/VT/Burlington',
        files: ['1.jpg', '2.jpg'],
      },
      {
        monthLabel: 'Oct 2026',
        placeLabel: 'Paris, France',
        placeRef: 'places/FR/Paris',
        files: ['3.jpg'],
      },
      {
        monthLabel: 'Sep 2026',
        placeLabel: '',
        placeRef: undefined,
        files: ['4.jpg'],
      },
      {
        monthLabel: 'Undated',
        placeLabel: '',
        placeRef: undefined,
        files: ['5.jpg'],
      },
    ],
  })
})
