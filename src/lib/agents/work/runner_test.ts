import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'
import { assert, test } from '#test'
import { runAssignment } from '#test/legacyWork/runner.ts'
import { AssignmentSettings } from './schema.ts'
import { AssignmentStore } from './store.ts'

const NOW = '2025-03-15 09:00'
async function fixture(
  run: (store: AssignmentStore, work: WorkstreamRecord, root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-workstreams-run-'))
  const content = path.join(root, 'state', 'content')
  const store = new AssignmentStore(
    path.join(content, 'workstreams'),
    path.join(root, 'state'),
    root,
    undefined,
    content,
  )
  try {
    const work = await store.create({ title: 'Atlas pilot', outcome: 'Complete a useful pilot.' }, NOW)
    await run(store, work, root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('an old project with a saved grant cannot be run by any assignment entry point', () =>
  fixture(async (store, work) => {
    const settings = AssignmentSettings.parse({ mode: 'drive' })
    const grantDir = path.join(store.stateDir, 'permissions')
    await mkdir(grantDir, { recursive: true })
    await writeFile(path.join(grantDir, work.id + '.json'), JSON.stringify(settings))
    const file = path.join(store.contentRoot, work.path)
    const original = await readFile(file, 'utf8')
    const legacy = original.replace('---', '---\nsky:\n  mode: drive')
    await writeFile(file, legacy)
    const current = (await store.get(work.id))!
    let calls = 0
    const attempts: string[] = []
    for (const trigger of ['manual', 'scheduled', 'context'] as const) {
      try {
        await runAssignment({
          store,
          id: work.id,
          now: NOW,
          trigger,
          draft: async () => {
            calls++
            throw new Error('Unexpected draft')
          },
        })
        attempts.push('started')
      } catch (error) {
        attempts.push((error as Error).message)
      }
    }
    assert({
      given: 'a saved project, including its pre-upgrade execution settings',
      should: 'ignore old authority and leave the source, history and decisions alone',
      actual: [
        current.sky,
        attempts,
        calls,
        (await store.runs(work.id)).length,
        (await readFile(file, 'utf8')) === legacy,
        await store.configureSky(work.id, settings, current.revision).then(
          () => true,
          () => false,
        ),
      ],
      expected: [undefined, Array(3).fill('Agent assignment not found.'), 0, 0, true, false],
    })
  }))
