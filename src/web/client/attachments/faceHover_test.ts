import { assert, test } from '#test'
import { findNearestFaceRegion, regionMatchesPerson } from './faceHover.ts'

test('findNearestFaceRegion reveals faces when mousing near them and picks the closest face in group shots', () => {
  const imageRect = { left: 100, top: 50, width: 800, height: 600 }
  const regions = [
    // Left person: viewport box [260..340, 170..260] (80x90px, threshold = 76.5px)
    { regionId: 'face-left', box: { x: 0.2, y: 0.2, w: 0.1, h: 0.15 } },
    // Right person: viewport box [420..500, 170..260] (80x90px, threshold = 76.5px)
    { regionId: 'face-right', box: { x: 0.4, y: 0.2, w: 0.1, h: 0.15 } },
  ]

  assert({
    given: 'a two-person photo with cursor near left face, between faces, far away, and inside right face',
    should: 'reveal the nearest face within the proximity halo and return null far from any face',
    actual: {
      nearLeftOutsideBox: findNearestFaceRegion({ x: 230, y: 200 }, imageRect, regions),
      slightlyCloserToLeft: findNearestFaceRegion({ x: 365, y: 215 }, imageRect, regions),
      slightlyCloserToRight: findNearestFaceRegion({ x: 395, y: 215 }, imageRect, regions),
      insideRightBox: findNearestFaceRegion({ x: 460, y: 210 }, imageRect, regions),
      farInBackground: findNearestFaceRegion({ x: 820, y: 580 }, imageRect, regions),
    },
    expected: {
      nearLeftOutsideBox: 'face-left',
      slightlyCloserToLeft: 'face-left',
      slightlyCloserToRight: 'face-right',
      insideRightBox: 'face-right',
      farInBackground: null,
    },
  })
})

test('regionMatchesPerson matches across plain names, hyphenated slugs, resolved labels, and person paths', () => {
  const confirmed = { kind: 'auto' as const, personName: 'Jane Doe', personPath: 'people/Jane-Doe.md' }
  const unnamed = { kind: 'unnamed' as const }

  assert({
    given: 'a confirmed face region and various People & Links chip representations',
    should: 'match exact names, slugs, aliases via resolved label/path, and ignore places or unnamed faces',
    actual: {
      exactName: regionMatchesPerson(confirmed, { raw: 'Jane Doe' }),
      hyphenatedSlug: regionMatchesPerson(confirmed, { raw: 'Jane-Doe' }),
      aliasWithResolvedLabel: regionMatchesPerson(confirmed, { raw: 'Janie', label: 'Jane Doe' }),
      aliasWithResolvedPath: regionMatchesPerson(confirmed, { raw: 'Janie', path: 'people/Jane-Doe.md' }),
      placeChip: regionMatchesPerson(confirmed, { raw: 'places/FR/Paris', label: 'Paris, France' }),
      differentPerson: regionMatchesPerson(confirmed, { raw: 'Sam Park', path: 'people/Sam-Park.md' }),
      unnamedFace: regionMatchesPerson(unnamed, { raw: 'Jane Doe' }),
    },
    expected: {
      exactName: true,
      hyphenatedSlug: true,
      aliasWithResolvedLabel: true,
      aliasWithResolvedPath: true,
      placeChip: false,
      differentPerson: false,
      unnamedFace: false,
    },
  })
})
