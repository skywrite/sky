import { assert, test } from '#test'
import {
  applyPhotoDatePrefix,
  buildPersonAwarePhotoFilename,
  buildPhotoFilename,
  firstNameOf,
  formatPeopleNameSegment,
  isDeviceDefaultFilename,
  isPhotoFile,
  isVideoFile,
  isVisualMediaFile,
  needsImageConversion,
  sanitizeAttachmentRename,
} from './mediaTypes.ts'

test('mediaTypes classifies photos, HEIC/TIFF conversions, videos, and non-visual files', () => {
  assert({
    given: 'a variety of attachment filenames',
    should: 'classify photos, conversion requirements, videos, and visual media accurately',
    actual: {
      jpg: [isPhotoFile('park.JPG'), needsImageConversion('park.JPG'), isVideoFile('park.JPG')],
      hashName: [isPhotoFile('Photo #1.jpg'), isVisualMediaFile('Photo #1.jpg'), isPhotoFile('report.jpg#notes.md')],
      heic: [isPhotoFile('IMG_4821.HEIC'), needsImageConversion('IMG_4821.HEIC'), isVisualMediaFile('IMG_4821.HEIC')],
      mov: [isPhotoFile('clip.mov'), isVideoFile('clip.mov'), isVisualMediaFile('clip.mov')],
      pdf: [isPhotoFile('notes.pdf'), isVideoFile('notes.pdf'), isVisualMediaFile('notes.pdf')],
    },
    expected: {
      jpg: [true, false, false],
      hashName: [true, true, false],
      heic: [true, true, true],
      mov: [false, true, true],
      pdf: [false, false, false],
    },
  })
})

test('isDeviceDefaultFilename conservatively detects camera defaults while preserving human names', () => {
  const defaults = [
    'IMG_4821.HEIC',
    'IMG_4821.MOV',
    '2026-06-14_IMG_4821.jpeg',
    '2026-06-14_14-35_IMG_4821.jpeg',
    '2026-06-14_IMG_4821.mov',
    'PXL_20260614_184210.jpg',
    'VID_20260614_184210.mp4',
    'DJI_0012.MP4',
    'GOPR0123.MP4',
    'MVI_1234.MOV',
    'DSC01234.JPG',
    'Screenshot 2026-06-14 at 10.12.33 AM.png',
    'Screenshot 2026-06-14 at 10.12.33\u202fAM.png',
    'Screen Recording 2026-06-14 at 10.12.33 AM.mov',
    'Screen Recording 2026-06-14 at 10.12.33\u202fPM.mov',
    'CleanShot 2026-06-14 at 14.05.12@2x.png',
    '20260614_184210.jpg',
    'photo.jpg',
    'video.mp4',
    'pasted-image-2.png',
    'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d.jpg',
  ]
  const custom = [
    'IMG_4821-kite-repair.jpg',
    'VID_0042-kite-launch.mp4',
    '2026-06-14_Red-Kite-Sunset.jpg',
    '2026-06-14_Kite-Launch.mov',
    'Whiteboard-Architecture.png',
    'clip.mov',
    'report.pdf',
  ]
  assert({
    given: 'camera/screenshot/recording defaults vs human-named files and non-visual files',
    should: 'match every default photo or video name and reject custom names or non-visual files',
    actual: [defaults.map(isDeviceDefaultFilename), custom.map(isDeviceDefaultFilename)],
    expected: [defaults.map(() => true), custom.map(() => false)],
  })
})

test('buildPhotoFilename and applyPhotoDatePrefix support definitive YYYY-MM-DD_HH-MM EXIF prefixes', () => {
  assert({
    given: 'EXIF YYYY-MM-DD_HH-MM prefixes, date-only prefixes, single-word, and unsafe scene summaries',
    should: 'build clean prefixed filenames, override stale date prefixes with EXIF, and reject unsafe outputs',
    actual: [
      buildPhotoFilename('2026-06-14_14-35', 'Red kite flying over park hill', 'IMG_4821.HEIC'),
      buildPhotoFilename('2026-06-14_14-35', 'Red kite launch on hill', 'IMG_4821.MOV'),
      buildPhotoFilename('2026-06-14', 'Red kite flying over park hill', 'IMG_4821.HEIC'),
      buildPhotoFilename(undefined, 'Repairing kite frame on grass', 'photo.jpg'),
      buildPhotoFilename('2026-06-14', 'Kite', 'IMG_4821.jpg'),
      buildPhotoFilename('2026-06-14', '../escape/path', 'IMG_4821.jpg'),
      buildPhotoFilename('2026-06-14', 'Line one\nLine two', 'IMG_4821.jpg'),
      applyPhotoDatePrefix('IMG_4821.jpeg', '2026-06-14_14-35'),
      applyPhotoDatePrefix('IMG_4821.MOV', '2026-06-14_14-35'),
      applyPhotoDatePrefix('2026-06-16_IMG_4821.jpeg', '2026-06-14_14-35'),
      applyPhotoDatePrefix('2026-06-16_Park-Walk.jpg', '2026-06-14_14-35'),
      applyPhotoDatePrefix('2026-06-14_14-35_Park-Walk.jpg', '2026-06-14_14-35'),
    ],
    expected: [
      '2026-06-14_14-35_Red-kite-flying-over-park-hill.HEIC',
      '2026-06-14_14-35_Red-kite-launch-on-hill.MOV',
      '2026-06-14_Red-kite-flying-over-park-hill.HEIC',
      'Repairing-kite-frame-on-grass.jpg',
      null,
      null,
      null,
      '2026-06-14_14-35_IMG_4821.jpeg',
      '2026-06-14_14-35_IMG_4821.MOV',
      '2026-06-14_14-35_IMG_4821.jpeg',
      '2026-06-14_14-35_Park-Walk.jpg',
      '2026-06-14_14-35_Park-Walk.jpg',
    ],
  })
})

test('buildPersonAwarePhotoFilename and sanitizeAttachmentRename build safe names with first names', () => {
  assert({
    given: 'people names, non-person paths, device defaults, existing named photos, and manual rename inputs',
    should: 'extract first names, replace previous person prefixes cleanly, and validate manual renames safely',
    actual: {
      firstNames: [
        firstNameOf('Jane Doe'),
        firstNameOf('people/Maya-Lin.md'),
        firstNameOf('people/2024/al/Alex-Rivera.md'),
        firstNameOf('projects/Atlas'),
      ],
      segments: [
        formatPeopleNameSegment(['Jane Doe']),
        formatPeopleNameSegment(['Jane Doe', 'Maya Lin']),
        formatPeopleNameSegment(['Jane Doe', 'Maya Lin', 'Alex Rivera', 'Sam Park']),
      ],
      naturalSceneWithPerson: buildPersonAwarePhotoFilename({
        datePrefix: '2026-06-14',
        people: ['Jane Doe'],
        sceneSummary: 'Jane at the park',
        currentFilename: '2026-06-14_IMG_4821.jpeg',
      }),
      exifOverridesStaleDate: buildPersonAwarePhotoFilename({
        datePrefix: '2026-06-16',
        definitiveDatePrefix: '2026-06-14_14-35',
        people: ['Jane Doe'],
        sceneSummary: 'Jane at the park',
        currentFilename: '2026-06-16_IMG_4821.jpeg',
      }),
      preservesExifTimeOnSecondPerson: buildPersonAwarePhotoFilename({
        datePrefix: '2026-06-14',
        people: ['Jane Doe', 'Maya Lin'],
        previousPeople: ['Jane Doe'],
        currentFilename: '2026-06-14_14-35_Jane_Red-kite-over-park-hill.HEIC',
      }),
      fromDefaultWithScene: buildPersonAwarePhotoFilename({
        datePrefix: '2026-06-14',
        people: ['Jane Doe'],
        sceneSummary: 'Red kite over park hill',
        currentFilename: 'IMG_4821.HEIC',
      }),
      fromDatedDefaultNoScene: buildPersonAwarePhotoFilename({
        datePrefix: '2026-06-14',
        people: ['Jane Doe'],
        currentFilename: '2026-06-14_IMG_4821.jpeg',
      }),
      fromDefaultNoScene: buildPersonAwarePhotoFilename({
        datePrefix: '2026-06-14',
        people: ['Jane Doe'],
        currentFilename: 'IMG_4821.HEIC',
      }),
      fromDefaultVideoNoScene: buildPersonAwarePhotoFilename({
        datePrefix: '2026-06-14',
        people: ['Jane Doe'],
        currentFilename: 'IMG_4821.MOV',
      }),
      fromCustomVideoNoScene: buildPersonAwarePhotoFilename({
        datePrefix: '2026-06-14',
        people: ['Jane Doe'],
        currentFilename: 'Kite-Launch.mov',
      }),
      addingSecondPerson: buildPersonAwarePhotoFilename({
        datePrefix: '2026-06-14',
        people: ['Jane Doe', 'Maya Lin'],
        previousPeople: ['Jane Doe'],
        currentFilename: '2026-06-14_Jane_Red-kite-over-park-hill.HEIC',
      }),
      alreadyContainsPerson: buildPersonAwarePhotoFilename({
        datePrefix: '2026-06-14',
        people: ['Jane Doe'],
        currentFilename: '2026-06-14_Jane_Red-kite-over-park-hill.HEIC',
      }),
      allowUnchangedReturnsSame: buildPersonAwarePhotoFilename({
        datePrefix: '2026-06-14',
        people: ['Jane Doe'],
        sceneSummary: 'Jane at the park',
        currentFilename: '2026-06-14_Jane-at-the-park.jpeg',
        allowUnchanged: true,
      }),
      groupTwoFamiliesWithScene: buildPersonAwarePhotoFilename({
        datePrefix: '2026-06-14_11-20',
        definitiveDatePrefix: '2026-06-14_11-20',
        people: ['Pat Rivera', 'Alex Rivera', 'Sam Rivera', 'Jane Doe', 'Ben Doe', 'Alex Doe', 'Maya Doe', 'Liam Doe'],
        sceneSummary: 'Group smiling at sunny park',
        currentFilename: '2026-06-14_11-20_Pat-Alex-and-Sam-at-sunny-park.jpeg',
      }),
      groupMixedFallback: buildPersonAwarePhotoFilename({
        datePrefix: '2026-06-14_11-20',
        people: ['Jane Doe', 'Maya Lin', 'Alex Rivera', 'Sam Park'],
        sceneSummary: 'Friends gathered around campfire',
        currentFilename: 'IMG_4821.jpeg',
      }),
      manualValid: sanitizeAttachmentRename('2026-06-14_Park-Highlight', '2026-06-14_Kite.jpg'),
      manualSubdir: sanitizeAttachmentRename('Park-Highlight.jpg', 'photos/IMG_4821.jpg'),
      manualBadExt: sanitizeAttachmentRename('Park-Highlight.pdf', 'IMG_4821.jpg'),
      manualTraversal: sanitizeAttachmentRename('../escape.jpg', 'IMG_4821.jpg'),
    },
    expected: {
      firstNames: ['Jane', 'Maya', 'Alex', ''],
      segments: ['Jane', 'Jane-and-Maya', 'Jane-Maya-Alex'],
      naturalSceneWithPerson: '2026-06-14_Jane-at-the-park.jpeg',
      exifOverridesStaleDate: '2026-06-14_14-35_Jane-at-the-park.jpeg',
      preservesExifTimeOnSecondPerson: '2026-06-14_14-35_Jane-and-Maya_Red-kite-over-park-hill.HEIC',
      fromDefaultWithScene: '2026-06-14_Jane_Red-kite-over-park-hill.HEIC',
      fromDatedDefaultNoScene: '2026-06-14_Jane.jpeg',
      fromDefaultNoScene: '2026-06-14_Jane.HEIC',
      fromDefaultVideoNoScene: '2026-06-14_Jane.MOV',
      fromCustomVideoNoScene: '2026-06-14_Jane_Kite-Launch.mov',
      addingSecondPerson: '2026-06-14_Jane-and-Maya_Red-kite-over-park-hill.HEIC',
      alreadyContainsPerson: null,
      allowUnchangedReturnsSame: '2026-06-14_Jane-at-the-park.jpeg',
      groupTwoFamiliesWithScene: '2026-06-14_11-20_Rivera-and-Doe-families-smiling-at-sunny-park.jpeg',
      groupMixedFallback: '2026-06-14_11-20_Group-gathered-around-campfire.jpeg',
      manualValid: '2026-06-14_Park-Highlight.jpg',
      manualSubdir: 'photos/Park-Highlight.jpg',
      manualBadExt: null,
      manualTraversal: null,
    },
  })
})
