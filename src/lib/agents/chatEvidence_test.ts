import { spyOn } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { assert, test } from '#test'
import * as broker from './broker/client.ts'
import { action } from './broker/protocol.ts'
import { folderInventory } from './chatEvidence.ts'
import { readOnly } from './folders/protocol.ts'
import * as terminal from './terminal/mod.ts'

test('Checking current file locations counts visible files across pages and preserves uncertainty', async () => {
  const managed = spyOn(terminal, 'terminalGuest').mockReturnValue(true)
  const entry = (path: string) => ({ kind: 'file' as const, path, bytes: 5, version: 'sample' })
  const folder = randomUUID()
  const folders = [
    { id: folder, name: 'Samples', access: { ...readOnly, subfolders: true } },
    { id: randomUUID(), name: 'Other', access: { ...readOnly, read: false } },
  ]
  const listed = { ok: true, message: '', folders }
  const request = spyOn(broker, 'requestBroker')
    .mockResolvedValueOnce(listed)
    .mockResolvedValueOnce({
      ok: true,
      message: '',
      entries: [entry('a.txt'), { ...entry('archive'), kind: 'folder' }],
      after: 'archive',
    })
    .mockResolvedValueOnce({ ok: true, message: '', entries: [entry('archive/b.txt'), entry('archive/nested/c.txt')] })
    .mockResolvedValueOnce(listed)
    .mockResolvedValue({ ok: false, message: 'Access was revoked.' })
  try {
    const result = await folderInventory(AbortSignal.timeout(5000))
    const failed = await folderInventory(AbortSignal.timeout(5000)).then(
      () => false,
      () => true,
    )
    assert({
      given: 'nested files, a restricted link and a failed refresh',
      should: 'use only authorized list operations, retain no filenames or IDs and never turn a failure into zero',
      actual: [result.folders, request.mock.calls.map(([q]) => action.parse(q).op), request.mock.calls[2][0], failed],
      expected: [
        [
          {
            name: 'Samples',
            includesSubfolders: true,
            includesNewFiles: false,
            total: 3,
            topLevel: 1,
            byDirectory: [['archive', 2]],
            omittedDirectories: 0,
          },
          { name: 'Other', readable: false },
        ],
        ['folders', 'folder.list', 'folder.list', 'folders', 'folder.list'],
        { op: 'folder.list', folder, after: 'archive' },
        true,
      ],
    })
  } finally {
    request.mockRestore()
    managed.mockRestore()
  }
})
