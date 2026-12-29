import * as path from 'node:path'
import { DIR_BASE, DIR_USER_DATA, notebookRoots } from '#config'
import { attachmentCandidates } from '#lib/notebook/attachmentPaths.ts'
import dayDir from '#shared/nbfs/dayDir.ts'
import { assert, test } from '#test'
import { notebookPaths, ownerNotebookRoots, parseNotebookScope } from './notebookRoots.ts'

test('self respects configured roots, while the owner is under one guest mount', () => {
  const roots = ownerNotebookRoots('/guest')
  const self = notebookPaths('self', '/notes', '/portable')
  assert({
    given: 'separate configured and mounted notebooks',
    should: 'default to the configured notebook and give only the requested notebook paths',
    actual: [
      notebookRoots().DIR_BASE,
      notebookRoots('self').DIR_USER_DATA,
      self.FILE_ABOUT_ME,
      self.DIR_FILES_PEOPLE,
      roots.DIR_TIME,
      roots.FILE_ABOUT_ME,
      roots.DIR_DAY_ATTACHMENTS,
      roots.DIR_FILES,
      'DIR_STATE' in roots,
      'DIR_DATA' in roots,
      [undefined, 'self', 'owner', '', null, 'other'].map(parseNotebookScope),
    ],
    expected: [
      DIR_BASE,
      DIR_USER_DATA,
      '/notes/me/about.md',
      '/portable/files/people',
      '/guest/Sky-Owner/Sky/time',
      '/guest/Sky-Owner/Sky/me/about.md',
      '/guest/Sky-Owner/Sky-Data/attachments',
      '/guest/Sky-Owner/Sky-Data/files',
      false,
      false,
      ['self', 'self', 'owner', undefined, undefined, undefined],
    ],
  })
})

test('attachment candidates follow the selected notebook and reject escaping paths', () => {
  const owner = ownerNotebookRoots('/guest')
  const self = notebookPaths('self', '/notes', '/portable')
  const day = path.join('time', dayDir('2030-03-05'))
  const entity = 'people/Jane/photo.png'
  assert({
    given: 'a daily transcript and a profile image',
    should: 'restrict owner lookups to attachments and files, keeping legacy self lookups intact',
    actual: [
      attachmentCandidates(path.join(day, 'transcript.txt'), owner, path.join(day, 'day.md')),
      attachmentCandidates(entity, owner),
      attachmentCandidates(entity, self),
      ...['../outside', 'files/../../escape', '/outside', '..\\outside'].map((file) =>
        attachmentCandidates(file, owner),
      ),
    ],
    expected: [
      ['/guest/Sky-Owner/Sky-Data/attachments/2030/03/05/transcript.txt'],
      ['/guest/Sky-Owner/Sky-Data/files/people/Jane/photo.png'],
      ['/portable/files/people/Jane/photo.png', '/portable/people/Jane/photo.png'],
      [],
      [],
      [],
      [],
    ],
  })
})
