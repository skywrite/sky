import { assert, test } from '#test'
import { folderCountLabel, folderMetaOf, formatCount, formatUpdated, pluralize, titleCaseSlug } from './folderMeta.ts'
import { chatAboutMessage } from './routes.ts'

test({ name: 'explorer - a chat about a file opens with its link and room for the question' }, () => {
  assert({
    given: 'a document with a title',
    should: 'link its page under the title, then leave an empty paragraph to type into',
    actual: chatAboutMessage('projects/open/Atlas/overview.md', 'Atlas: where it stands'),
    expected: 'About [Atlas: where it stands](/explorer/projects/open/Atlas/overview.md)\n\n',
  })
})

test({ name: 'explorer - a document without a title is named by its file' }, () => {
  assert({
    given: 'no title, or one that is only whitespace',
    should: 'use the file name without its extension',
    actual: [
      chatAboutMessage('projects/open/Atlas/overview.md'),
      chatAboutMessage('projects/open/Atlas/overview.md', ' '),
    ],
    expected: [
      'About [overview](/explorer/projects/open/Atlas/overview.md)\n\n',
      'About [overview](/explorer/projects/open/Atlas/overview.md)\n\n',
    ],
  })
})

test({ name: 'explorer - a name that looks like link syntax stays one working link' }, () => {
  assert({
    given: 'a file name with brackets, parentheses and a space',
    should: 'escape the brackets in the label and encode the parentheses and space in the address',
    actual: chatAboutMessage('library/Widget [v2] (draft).md'),
    expected: 'About [Widget \\[v2\\] (draft)](/explorer/library/Widget%20%5Bv2%5D%20%28draft%29.md)\n\n',
  })
})

test({ name: 'explorer - folderMeta maps known Sky folders and title-cases custom slugs' }, () => {
  assert({
    given: 'known Sky folders and a custom folder slug',
    should: 'return semantic labels, icons, tones, and a Title Case fallback for custom folders',
    actual: {
      orgs: { label: folderMetaOf('orgs').label, icon: folderMetaOf('orgs').icon },
      automations: { label: folderMetaOf('automations').label, tone: folderMetaOf('automations').tone },
      custom: { label: folderMetaOf('reading-and-notes').label, icon: folderMetaOf('reading-and-notes').icon },
      titleCase: titleCaseSlug('field_notes-of-atlas'),
      counts: [
        folderCountLabel('people', 1),
        folderCountLabel('people', 1240),
        folderCountLabel('projects', 2),
        pluralize(12345, 'note'),
        formatCount(100000),
      ],
    },
    expected: {
      orgs: { label: 'Organizations', icon: 'orgs' },
      automations: { label: 'Automations', tone: 'orange' },
      custom: { label: 'Reading and Notes', icon: 'folder' },
      titleCase: 'Field Notes of Atlas',
      counts: ['1 profile', '1,240 profiles', '2 notes', '12,345 notes', '100,000'],
    },
  })
})

test({ name: 'explorer - formatUpdated formats recent timestamps and calendar dates cleanly' }, () => {
  const nowMs = 1_785_930_000_000 // fixed epoch ms for deterministic test
  const today = '2026-08-05'
  assert({
    given: 'timestamps from seconds ago, minutes ago, hours ago, and calendar YYYY-MM-DD dates',
    should: 'format compact human-readable labels',
    actual: [
      formatUpdated(nowMs - 20_000, undefined, nowMs, today),
      formatUpdated(nowMs - 14 * 60_000, undefined, nowMs, today),
      formatUpdated(nowMs - 3 * 3_600_000, undefined, nowMs, today),
      formatUpdated(undefined, '2026-08-05', nowMs, today),
      formatUpdated(undefined, '2026-08-04', nowMs, today),
      formatUpdated(undefined, '2026-07-12', nowMs, today),
      formatUpdated(undefined, '2025-12-29', nowMs, today),
    ],
    expected: ['Just now', '14m ago', '3h ago', 'Today', 'Yesterday', 'Jul 12', 'Dec 29, 2025'],
  })
})
