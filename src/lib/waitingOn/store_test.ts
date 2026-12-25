import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { createWaitingStore } from './store.ts'
import { owed } from './testHelpers.ts'

async function folder(run: (file: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-waiting-store-'))
  try {
    await run(path.join(root, 'waiting-on', 'list.json'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('createWaitingStore() keeps the list', () =>
  folder(async (file) => {
    const store = createWaitingStore(file)
    assert({
      given: 'no file yet',
      should: 'be an empty list that was never checked',
      actual: [(await store.read()).items, (await store.read()).checked],
      expected: [[], null],
    })
    await Promise.all(
      ['a', 'b', 'c'].map((id) => store.change((list) => ({ ...list, items: [...list.items, owed({ id })] }))),
    )
    assert({
      given: 'three changes at the same time',
      should: 'keep all of them',
      actual: (await createWaitingStore(file).read()).items.map(({ id }) => id).sort(),
      expected: ['a', 'b', 'c'],
    })
  }))

test('createWaitingStore() lets one check run at a time', () =>
  folder(async (file) => {
    const store = createWaitingStore(file)
    const token = await store.start('2026-01-07T09:00:00Z', '2025-12-24')
    assert({
      given: 'a check under way',
      should: 'turn a second one away',
      actual: [typeof token, await store.start('2026-01-07T09:00:01Z', '2025-12-24')],
      expected: ['string', null],
    })
    const saved = JSON.parse(await readFile(file, 'utf8'))
    // No process has this number.
    await writeFile(file, JSON.stringify({ ...saved, running: { ...saved.running, token: '99999999:gone' } }))
    assert({
      given: 'a check whose process is gone',
      should: 'not wait for it',
      actual: [(await store.read()).running, typeof (await store.start('2026-01-07T09:05:00Z', '2025-12-24'))],
      expected: [null, 'string'],
    })
  }))

test('createWaitingStore() never writes over a list it cannot read', () =>
  folder(async (file) => {
    const store = createWaitingStore(file)
    await store.change((list) => ({ ...list, items: [owed()] }))
    await writeFile(file, '{"items": "broken"}')
    const problem = await store.change((list) => ({ ...list, items: [] })).catch((error: Error) => error.message)
    assert({
      given: 'a file in another shape',
      should: 'say so and leave it alone',
      actual: [problem, await readFile(file, 'utf8')],
      expected: ['Sky couldn’t read the Waiting On list it saved.', '{"items": "broken"}'],
    })
  }))
