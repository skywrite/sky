import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { problem } from '#lib/upgrade/fixtures.ts'
import { assert, test } from '#test'
import { reviewSelection } from './desktop.ts'
import { delegation, reviewCommand } from './harness.ts'
import { herdrDesktop } from './herdr.ts'

test('Review defaults can be saved without Herdr and survive a missing harness', async () => {
  const local = await mkdtemp(join(tmpdir(), 'review-settings-'))
  try {
    let installed = 'claude'
    const desktop = () =>
      herdrDesktop(local, '/sample', {
        installed: async (name) => (name === installed ? name : undefined),
        run: async () => {
          throw new Error('No desktop commands expected')
        },
      })
    const selection = { harness: 'claude', space: null, background: true } as const
    const saved = await desktop().saveDefaults(selection)
    installed = 'codex'
    const missing = await problem(desktop().saveDefaults(selection))
    const stale = await desktop().options()
    const reset = await desktop().saveDefaults(null)
    assert({
      given: 'an explicit harness with no default Space, then a different installation',
      should: 'explain how to set up Herdr and never silently change harnesses before a reset',
      actual: [
        saved.spaceProblem?.includes('herdr-app'),
        reviewSelection(saved),
        missing.includes('unavailable'),
        reviewSelection(stale),
        reviewSelection(reset),
        (await desktop().options()).defaults,
      ],
      expected: [true, selection, true, selection, { harness: 'codex', space: null, background: false }, undefined],
    })
  } finally {
    await rm(local, { recursive: true, force: true })
  }
})

test('Reviewing code and delegating to the VM are independent harness capabilities', async () => {
  const installed = async (name: string) => (name === 'pi' ? undefined : name)
  assert({
    given: 'a bundled Pi and two desktop coding harnesses',
    should: 'offer interactive review with each and support Pi and Codex for guest work',
    actual: [
      (await reviewCommand('pi', '/sample', installed))?.[0],
      await reviewCommand('codex', '/sample', installed),
      await reviewCommand('claude', '/sample', installed),
      !!delegation('pi'),
      !!delegation('codex'),
      !!delegation('claude'),
    ],
    expected: [
      '/sample/src/node_modules/.bin/pi',
      ['codex', '--sandbox', 'read-only'],
      ['claude', '--permission-mode', 'plan'],
      true,
      true,
      false,
    ],
  })
})

test('Herdr rechecks a Space, confirms new tabs and never redirects a stale selection', async () => {
  const local = await mkdtemp(join(tmpdir(), 'review-desktop-'))
  try {
    const where = { terminal: 'herdr', space: 'chosen', harness: 'claude' } as const
    const job = { folder: '/sample', name: 'Review "sample"', task: 'Read the review.' }
    let machine: string | null = 'elsewhere'
    const commands: string[][] = []
    const tabs: { name: string; terminals: [] }[] = []
    const desktop = herdrDesktop(local, job.folder, {
      installed: async (name) => name,
      run: async (program, args = []) => {
        if (program !== 'herdr-app') throw new Error('No other applications should open')
        const ok = (value: unknown) => ({ code: 0, success: true, stdout: JSON.stringify(value), stderr: '' })
        if (args[0] === 'ls') return ok({ spaces: [{ id: 'chosen', name: 'Project', machine, tabs }] })
        commands.push(args)
        tabs.push({ name: job.name, terminals: [] })
        return ok({ error: 'connection lost' })
      },
    })
    const remote = await problem(desktop.open(where, job, true))
    machine = null
    const unknown = await problem(desktop.open(where, job, true))
    const again = await problem(desktop.open(where, job, true))
    assert({
      given: 'a remote Space, then a launch with no terminal receipt and a retry',
      should: 'refuse the remote and avoid duplicating work, without typing into an existing terminal',
      actual: [
        remote.includes('local Space'),
        unknown.includes('terminal ID'),
        again.includes('already exists'),
        commands.length,
        JSON.parse(commands[0][2]).name,
      ],
      expected: [true, true, true, 1, job.name],
    })
  } finally {
    await rm(local, { recursive: true, force: true })
  }
})
