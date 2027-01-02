import { spyOn } from 'bun:test'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as config from '#shared/config/loader.ts'
import { assert, test } from '#test'
import * as broker from './broker/client.ts'
import { projectNotebook } from './broker/notebook.ts'
import * as guest from './managedGuest.ts'
import { soulForTurn } from './soul.ts'

test('Sky and its agents read distinct principles through the current owner grant', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sky-principles-'))
  const owner = join(home, 'owner')
  const self = join(home, 'agent')
  const settings = spyOn(config, 'readSkyConfigFile').mockReturnValue(null)
  const installed = spyOn(guest, 'managedGuestInstallation').mockReturnValue(true)
  const managed = spyOn(guest, 'managedGuest').mockReturnValue(true)
  let shared = true
  const request = spyOn(broker, 'requestBroker').mockImplementation(async () => ({
    ok: true,
    message: '',
    notebook: await projectNotebook(owner, { about: true, soul: shared, version: 1 }),
  }))
  try {
    for (const dir of [owner, self]) await mkdir(join(dir, 'me'), { recursive: true })
    const source = join(owner, 'me/soul.md')
    const local = join(self, 'me/soul.md')
    await writeFile(join(owner, 'me/about.md'), 'Private profile')
    await writeFile(source, '---\nlabel: Private metadata\n---\nCheck the facts.')
    await writeFile(local, 'Compare {{drafts}}.')
    const universal = await soulForTurn({ scope: 'universal' })
    const parent = await soulForTurn({ baseDir: owner })
    assert({
      given: 'a personal Sky with its own preferences',
      should: 'load the shipped principles and owner Markdown without guest access or frontmatter',
      actual: [
        universal.startsWith("# Sky's principles"),
        universal.includes('Keep your word.'),
        parent.startsWith(universal),
        parent.includes('"owner":"Check the facts."'),
        /Private|drafts|created:/.test(parent),
        request.mock.calls.length,
      ],
      expected: [true, true, true, true, false, 0],
    })

    settings.mockReturnValue({ text: '{}', parsed: { agent: { name: 'Atlas', role: 'Editor' } } })
    const turn = () => soulForTurn({ baseDir: self })
    const first = await turn()
    await writeFile(source, 'Check the sources.')
    await writeFile(local, 'Read the proofs.')
    const edited = await turn()
    shared = false
    const revoked = await turn()
    request.mockRejectedValueOnce(new Error('Private connection failure'))
    const offline = await turn()
    shared = true
    const restored = await turn()
    assert({
      given: 'owner and local edits, revocation, a broken connection and reconnection in one agent',
      should: 'use one fresh snapshot per turn, preserve literal local text and never replay a previous grant',
      actual: [
        first.startsWith(universal),
        first.includes('{"owner":"Check the facts.","agent":"Compare {{drafts}}."}'),
        first.includes('Private'),
        edited.includes('{"owner":"Check the sources.","agent":"Read the proofs."}'),
        revoked.includes('Check the sources.'),
        revoked.includes('{"agent":"Read the proofs."}'),
        offline === revoked,
        restored === edited,
        (await soulForTurn({ baseDir: self, scope: 'universal' })) === universal,
        request.mock.calls.map(([input]) => input),
      ],
      expected: [true, true, false, true, false, true, true, true, true, Array(5).fill({ op: 'notebook.snapshot' })],
    })
  } finally {
    request.mockRestore()
    managed.mockRestore()
    installed.mockRestore()
    settings.mockRestore()
    await rm(home, { recursive: true, force: true })
  }
})

test('An optional soul cannot follow links or turn an incomplete preference into standing guidance', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sky-soul-'))
  const settings = spyOn(config, 'readSkyConfigFile').mockReturnValue(null)
  try {
    const read = () => soulForTurn({ baseDir: home })
    const base = await soulForTurn({ scope: 'universal' })
    const missing = await read()
    await mkdir(join(home, 'me'))
    const file = join(home, 'me/soul.md')
    await writeFile(file, '---\nlabel: metadata only\n---\n')
    const empty = await read()
    await writeFile(file, 'A'.repeat(16_001))
    const oversized = await read()
    await rm(file)
    await writeFile(join(home, 'private.md'), 'Private')
    await symlink('../private.md', file)
    assert({
      given: 'an older notebook, empty Markdown, an oversized file or a symbolic link',
      should: 'keep the universal guidance intact in each case',
      actual: [missing, empty, oversized, await read()].every((text) => text === base),
      expected: true,
    })
  } finally {
    settings.mockRestore()
    await rm(home, { recursive: true, force: true })
  }
})
