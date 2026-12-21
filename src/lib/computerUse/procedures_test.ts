import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { digest } from './files.ts'
import { Procedures } from './procedures.ts'
import type { ComputerRequest } from './request.ts'

test('reviewed procedure versions cannot carry approval or contain executable parameters', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-procedure-'))
  try {
    let now = 1
    const store = new Procedures(root, () => now)
    const input: ComputerRequest = {
      action: 'export',
      objective: 'Export report',
      documentId: 'Atlas',
      revision: '7',
      output: 'Atlas.pdf',
      procedure: 'Weekly',
      version: 1,
    }
    const selected = {
      app: 'TextEdit',
      window: 'Report',
      digest: digest('Atlas'),
      answer: 'Revision 7',
      heading: 'revision' as const,
    }
    const preview = () => store.resolve({ ...input, action: 'preview' }, selected, 'plan-A')
    await store
      .offer('Weekly', selected, false, async () => {
        throw new Error('declined')
      })
      .catch(() => {})
    const initial = await store.list()
    await store.offer('Weekly', selected, false, async () => {}, 15)
    await preview()
    const replay = (plan = 'plan-A') =>
      store.resolve(input, selected, plan).then(
        () => true,
        () => false,
      )
    const other = await replay('plan-B')
    now += 300001
    const expired = await replay()
    await preview()
    const ok = await replay()
    const reused = await replay()
    await preview()
    await store.disable('Weekly', 1)
    const disabled = await replay()
    await store.offer('Weekly', selected, false, async () => {})
    const file = path.join(root, 'procedures', 'Weekly', '2.json')
    await writeFile(file, JSON.stringify({ steps: ['run anything'] }))
    const tampered = await store.resolve({ ...input, version: 2 }, selected).then(
      () => true,
      () => false,
    )
    const versions = await store.list()
    assert({
      given: 'refusal, a different plan, preview expiry, reuse, rollback and a malformed repair',
      should: 'keep both versions and admit only the fresh one-shot preview before it is disabled',
      actual: [
        initial,
        other,
        expired,
        ok,
        reused,
        disabled,
        tampered,
        versions.map((v) => [v.version, v.ready, v.pauses]),
      ],
      expected: [
        [],
        false,
        false,
        true,
        false,
        false,
        false,
        [
          [2, false, 0],
          [1, false, 3],
        ],
      ],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
