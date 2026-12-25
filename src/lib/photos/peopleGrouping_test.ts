import { assert, test } from '#test'
import { combineGroupSegmentWithScene, type PhotoGroupInfo, resolvePeopleFilenameGrouping } from './peopleGrouping.ts'

test('resolvePeopleFilenameGrouping keeps individual names for 1-3 people and disambiguates shared first names', () => {
  assert({
    given: '1, 2, 3 distinct people, plus 2 people sharing a first name',
    should: 'produce individual first-name segments and add surname initials when first names collide',
    actual: {
      one: resolvePeopleFilenameGrouping(['Jane Doe']),
      two: resolvePeopleFilenameGrouping(['Jane Doe', 'Maya Lin']),
      three: resolvePeopleFilenameGrouping(['Jane Doe', 'Maya Lin', 'Alex Rivera']),
      dupFirst: resolvePeopleFilenameGrouping(['Alex Rivera', 'Alex Doe']),
      ignoresNonPeople: resolvePeopleFilenameGrouping(['projects/Atlas', 'Jane Doe']),
      hierarchicalPeople: resolvePeopleFilenameGrouping(['people/2024/ja/Jane-Doe.md', 'people/2025/ma/Maya-Lin']),
    },
    expected: {
      one: { kind: 'individuals', names: ['Jane'], segment: 'Jane', count: 1 },
      two: { kind: 'individuals', names: ['Jane', 'Maya'], segment: 'Jane-and-Maya', count: 2 },
      three: { kind: 'individuals', names: ['Jane', 'Maya', 'Alex'], segment: 'Jane-Maya-Alex', count: 3 },
      dupFirst: { kind: 'individuals', names: ['Alex-R', 'Alex-D'], segment: 'Alex-R-and-Alex-D', count: 2 },
      ignoresNonPeople: { kind: 'individuals', names: ['Jane'], segment: 'Jane', count: 1 },
      hierarchicalPeople: { kind: 'individuals', names: ['Jane', 'Maya'], segment: 'Jane-and-Maya', count: 2 },
    },
  })
})

test('resolvePeopleFilenameGrouping collapses 4+ people via Sky Groups, shared surnames, or Group fallback', () => {
  const groups: PhotoGroupInfo[] = [
    {
      name: 'Atlas Team',
      memberKeys: new Set(['jane doe', 'maya lin', 'alex rivera', 'sam park', 'chris chen']),
      memberCount: 5,
    },
    {
      name: 'Company All Hands',
      memberKeys: new Set(['jane doe', 'maya lin', 'alex rivera', 'sam park', 'chris chen', 'pat morgan']),
      memberCount: 40,
    },
    {
      name: 'Rivera Family',
      memberKeys: new Set(['pat rivera', 'sam rivera', 'alex rivera']),
      memberCount: 3,
    },
    {
      name: 'Doe Family',
      memberKeys: new Set(['jane doe', 'ben doe', 'alex doe', 'maya doe', 'liam doe']),
      memberCount: 5,
    },
  ]

  assert({
    given:
      '4+ tagged people matching a specific Sky Group, two family groups, two shared surnames, one surname, or a mixed crowd',
    should: 'choose the most specific group or family collapse and stay stable as additional family members are added',
    actual: {
      skyGroupSpecific: resolvePeopleFilenameGrouping(['Jane Doe', 'Maya Lin', 'Alex Rivera', 'Sam Park'], { groups }),
      twoSkyFamilyGroups: resolvePeopleFilenameGrouping(
        ['Pat Rivera', 'Alex Rivera', 'Sam Rivera', 'Jane Doe', 'Ben Doe', 'Alex Doe', 'Maya Doe', 'Liam Doe'],
        { groups },
      ),
      twoSurnamesNoGroups5: resolvePeopleFilenameGrouping([
        'Pat Rivera',
        'Alex Rivera',
        'Sam Rivera',
        'Jane Doe',
        'Ben Doe',
      ]),
      twoSurnamesNoGroups8: resolvePeopleFilenameGrouping([
        'Pat Rivera',
        'Alex Rivera',
        'Sam Rivera',
        'Jane Doe',
        'Ben Doe',
        'Alex Doe',
        'Maya Doe',
        'Liam Doe',
      ]),
      singleSurnameFamily: resolvePeopleFilenameGrouping(['Jane Doe', 'Ben Doe', 'Maya Doe', 'Liam Doe']),
      mixedCrowd: resolvePeopleFilenameGrouping(['Jane Doe', 'Maya Lin', 'Alex Rivera', 'Sam Park']),
    },
    expected: {
      skyGroupSpecific: { kind: 'group', label: 'Atlas Team', segment: 'Atlas-Team', count: 4 },
      twoSkyFamilyGroups: {
        kind: 'group',
        label: 'Rivera and Doe families',
        segment: 'Rivera-and-Doe-families',
        count: 8,
      },
      twoSurnamesNoGroups5: {
        kind: 'group',
        label: 'Rivera and Doe families',
        segment: 'Rivera-and-Doe-families',
        count: 5,
      },
      twoSurnamesNoGroups8: {
        kind: 'group',
        label: 'Rivera and Doe families',
        segment: 'Rivera-and-Doe-families',
        count: 8,
      },
      singleSurnameFamily: { kind: 'group', label: 'Doe family', segment: 'Doe-family', count: 4 },
      mixedCrowd: { kind: 'group', label: 'Group', segment: 'Group', count: 4 },
    },
  })
})

test('combineGroupSegmentWithScene strips redundant crowd nouns and joins naturally', () => {
  assert({
    given: 'a family or group segment combined with model scene slugs',
    should:
      'strip generic leading group words and join prepositions/participles with hyphens and nouns with underscores',
    actual: [
      combineGroupSegmentWithScene('Rivera-and-Doe-families', 'Group-of-friends-at-sunny-park'),
      combineGroupSegmentWithScene('Atlas-Team', 'Team-smiling-around-dinner-table'),
      combineGroupSegmentWithScene('Doe-family', 'Red-kite-sunset'),
      combineGroupSegmentWithScene('Group', 'Group-at-the-park'),
      combineGroupSegmentWithScene('Group', 'Hiking-at-the-ridge'),
      combineGroupSegmentWithScene('Group', 'Mountain-trail-overlook'),
    ],
    expected: [
      'Rivera-and-Doe-families-at-sunny-park',
      'Atlas-Team-smiling-around-dinner-table',
      'Doe-family_Red-kite-sunset',
      'Group-at-the-park',
      'Group-hiking-at-the-ridge',
      'Group_Mountain-trail-overlook',
    ],
  })
})
