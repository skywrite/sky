import { mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { installWaitingAutomation, readWaitingAutomation, WAITING_RULES } from './automation.ts'

async function notebook(run: (config: Parameters<typeof readWaitingAutomation>[0], dir: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-waiting-automation-'))
  const dir = path.join(root, 'automations')
  try {
    await run({ DIR_AUTOMATIONS: dir, DIR_STATE: path.join(root, 'state'), DIR_BASE: root }, dir)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('installWaitingAutomation() adds it once', () =>
  notebook(async (config, dir) => {
    await installWaitingAutomation(config)
    assert({
      given: 'a first visit',
      should: 'put the automation in the notebook, with the rules it starts with',
      actual: [await readdir(dir), await readWaitingAutomation(config)],
      expected: [['waiting-on.md'], { name: 'waiting-on', rules: WAITING_RULES.trim(), active: true }],
    })
    await unlink(path.join(dir, 'waiting-on.md'))
    await installWaitingAutomation(config)
    assert({
      given: 'one the owner deleted',
      should: 'stay deleted',
      actual: [await readdir(dir), await readWaitingAutomation(config)],
      expected: [[], null],
    })
  }))

test('installWaitingAutomation() leaves the owner’s files alone', () =>
  notebook(async (config, dir) => {
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, 'waiting-on.md')
    await writeFile(file, 'My own notes on waiting.\n')
    await installWaitingAutomation(config)
    assert({
      given: 'a file of the owner’s with that name',
      should: 'not be touched',
      actual: [await readdir(dir), await readFile(file, 'utf8')],
      expected: [['waiting-on.md'], 'My own notes on waiting.\n'],
    })
  }))

test('readWaitingAutomation() follows what the owner changed', () =>
  notebook(async (config, dir) => {
    await installWaitingAutomation(config)
    const text = await readFile(path.join(dir, 'waiting-on.md'), 'utf8')
    await unlink(path.join(dir, 'waiting-on.md'))
    await writeFile(
      path.join(dir, 'chase-people.md'),
      text.replace('status: active', 'status: paused').replace(WAITING_RULES, 'Only what my lawyer owes me.\n'),
    )
    assert({
      given: 'another name, other rules, and paused',
      should: 'use all three',
      actual: await readWaitingAutomation(config),
      expected: { name: 'chase-people', rules: 'Only what my lawyer owes me.', active: false },
    })
  }))
