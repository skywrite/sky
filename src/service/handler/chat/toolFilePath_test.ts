import { homedir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { toolFilePath } from './toolFilePath.ts'

test('captured file reads show the source day and only advertise a resolved location', () => {
  const source = 'time/2025/W11/03-15/actions/messages/Atlas.md'
  const input = { document: source, path: 'Atlas/Terms.pdf' }
  const file = '/mock/media/attachments/2025/03/15/Atlas/Terms.pdf'
  const output = { success: true, path: file, sourceDocument: source }
  assert({
    given: 'a resolved filename, a pending source reference, a missing attachment and several versions',
    should: 'label the resolved original and avoid inventing a home-directory path for the others',
    actual: [
      toolFilePath('read_file', { path: 'Terms.pdf' }, output, '/mock/notebook'),
      toolFilePath('read_file', input, undefined, '/mock/notebook'),
      toolFilePath('read_file', input, { success: false, checkedPaths: [file] }, '/mock/notebook'),
      toolFilePath('read_file', { path: 'Terms.pdf' }, { success: false, matches: [] }, '/mock/notebook'),
    ],
    expected: [{ absolute: file, label: 'Terms.pdf', date: '2025-03-15' }, undefined, undefined, undefined],
  })
})

test('file tool labels use the owning notebook day, including for directory listings and older layouts', () => {
  const root = '/mock/Atlas'
  const cases = [
    ['read_file', 'time/2025/W11/03-15/notes/Draft.md', 'Draft.md', '2025-03-15'],
    ['list_directory', 'time/2025/03-W11/03-15/notes', 'notes', '2025-03-15'],
    ['list_directory', 'time/2025/W11/03-15', '03-15', '2025-03-15'],
    ['read_file', 'time/2024/12/30-05/x02/notes/Draft.md', 'Draft.md', '2025-01-02'],
  ] as const
  for (const [tool, relative, label, date] of cases) {
    const absolute = path.join(root, relative)
    assert({
      given: `${tool} on ${relative}`,
      should: 'retain the full path and display the final name beside its calendar day',
      actual: toolFilePath(tool, { path: absolute }, undefined, root),
      expected: { absolute, label, date },
    })
  }
})

test('media folder listings keep the full tooltip and show the day that actually contains the attachment', () => {
  const media = '/mock/media'
  const attachmentsRoot = path.join(media, 'attachments')
  const cases = [
    ['attachments', 'attachments', undefined],
    ['attachments/2025/03', 'attachments/2025/03', undefined],
    ['attachments/2025/03/15', 'attachments', '2025-03-15'],
    ['attachments/2025/03/15/2025-03-10_Atlas', '2025-03-10_Atlas', '2025-03-15'],
    ['files/projects/Atlas', 'files/projects/Atlas', undefined],
    ['attachments-old/2025/03/15', '/mock/media/attachments-old/2025/03/15', undefined],
  ] as const
  for (const [relative, label, date] of cases) {
    const absolute = path.join(media, relative)
    assert({
      given: `an explicit listing of ${relative}`,
      should: 'show its location within the configured media folders',
      actual: toolFilePath('list_directory', { path: absolute }, undefined, '/mock/notebook', attachmentsRoot),
      expected: { absolute, label, ...(date ? { date } : {}) },
    })
  }
})

test('other paths retain the context needed to locate them', () => {
  const root = path.join(homedir(), 'Atlas')
  const cases = [
    ['Atlas/projects/Roadmap.md', path.join(root, 'projects/Roadmap.md'), 'projects/Roadmap.md'],
    ['~/Atlas/time/2025/W11', path.join(root, 'time/2025/W11'), 'time/2025/W11'],
    [root, root, '.'],
    [
      '/mock/external/time/2025/W11/03-15/file.md',
      '/mock/external/time/2025/W11/03-15/file.md',
      '/mock/external/time/2025/W11/03-15/file.md',
    ],
    [`${root}-archive`, `${root}-archive`, `${root}-archive`],
  ] as const
  for (const [given, absolute, label] of cases) {
    assert({
      given: `a file tool path with display label ${label}`,
      should: 'shorten only paths inside the configured notebook and use the web chat working directory',
      actual: toolFilePath('list_directory', { path: given }, undefined, root),
      expected: { absolute, label },
    })
  }
  const absolute = path.join(root, 'projects/Atlas.pdf')
  assert({
    given: 'a read resolved to another source and a different tool with a path argument',
    should: 'use the actual source for the file read and leave the unrelated tool alone',
    actual: ['read_file', 'write_file'].map((tool) =>
      toolFilePath(tool, { path: 'Atlas.pdf' }, { path: absolute }, root),
    ),
    expected: [{ absolute, label: 'projects/Atlas.pdf' }, undefined],
  })
})
