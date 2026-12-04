import { assert, test } from '#test'
import { PlainDateTime } from '#universal/dates/nbdt/mod.ts'
import { filedPaths } from './createImportHost.ts'

test('the import host returns every recorded journal, including absolute paths on a different filing day', () => {
  const config = { DIR_BASE: '/tmp/mock-notebook', DIR_TIME: '/tmp/mock-notebook/time' }
  const paths = [
    '/tmp/mock-notebook/time/2031/W11/03-16/journal/Rest.md',
    '/tmp/mock-notebook/time/2031/W11/03-16/journal/Atlas.md',
  ]
  assert({
    given: 'multiple files returned by a journal command',
    should: 'preserve the complete ordered result with notebook-relative paths',
    actual: filedPaths({ files: paths }, new PlainDateTime('2031-03-17 08:00'), config),
    expected: paths.map((file) => file.replace('/tmp/mock-notebook/', '')),
  })
})

test('filedPaths preserves an absolute path on a different filing day for meetings, notes, and events', () => {
  const config = { DIR_BASE: '/tmp/mock-notebook', DIR_TIME: '/tmp/mock-notebook/time' }
  const meeting = '/tmp/mock-notebook/time/2031/W11/03-16/actions/meetings/12-00_Zoom_Jane-Doe_Atlas.md'
  const note = '/tmp/mock-notebook/time/2031/W11/03-16/actions/notes/Atlas-Notes.md'
  assert({
    given: 'a meeting or note filed under a different day than fields.when',
    should: 'resolve the actual filing day instead of falling back to fields.when',
    actual: {
      meeting: filedPaths({ file: meeting }, new PlainDateTime('2031-03-17 08:00'), config),
      note: filedPaths({ filePath: note }, new PlainDateTime('2031-03-17 08:00'), config),
    },
    expected: {
      meeting: ['time/2031/W11/03-16/actions/meetings/12-00_Zoom_Jane-Doe_Atlas.md'],
      note: ['time/2031/W11/03-16/actions/notes/Atlas-Notes.md'],
    },
  })
})
