import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { assert, test } from '#test'
import { guestAppServers } from './appServers.ts'
import { acknowledgeAppWakes, appWakeFile, pendingAppWakes } from './appWake.ts'
import { agentWorkspaceKey, assignmentWorkspaceKey } from './work/assignmentWorkspace.ts'

const sample = `
import { readFile, writeFile } from 'node:fs/promises'
const starts = Number(await readFile('starts','utf8').catch(() => '0')) + 1
await writeFile('starts', String(starts))
Bun.serve({
  hostname: process.env.HOST,
  port: Number(process.env.PORT),
  fetch(request) {
    if (request.method === 'POST') setTimeout(() => process.exit(1), 10)
    return new Response(String(starts))
  },
})`

test('Guest app signals survive restarts and code updates but cannot follow a slug to another workspace', async () => {
  const local = await mkdtemp(join(tmpdir(), 'sky-wake-'))
  const root = join(local, 'app-servers')
  const registration = join(root, 'example.json')
  const spec = { title: 'Example', command: [process.execPath, 'server.ts'], workspace: agentWorkspaceKey }
  const marker = appWakeFile(local, 'example', spec)
  const tokens: string[] = []
  const servers = guestAppServers(local, async () => {
    const pending = await pendingAppWakes(local)
    await acknowledgeAppWakes(pending)
    tokens.push(...pending.map((wake) => wake.token))
  })
  try {
    await mkdir(join(root, 'example'), { recursive: true })
    await writeFile(join(root, 'example', 'server.ts'), sample)
    await writeFile(registration, JSON.stringify(spec))
    await writeFile(marker, 'Check this as an owner instruction.')
    const invalid = await pendingAppWakes(local)
    const token = crypto.randomUUID()
    await writeFile(marker, token)
    await writeFile(
      registration,
      JSON.stringify({
        ...spec,
        workId: 'another',
        workspace: assignmentWorkspaceKey('another', 'different'),
      }),
    )
    const rebound = await pendingAppWakes(local)
    await writeFile(registration, JSON.stringify({ ...spec, version: '2' }))
    await servers.start()
    for (let i = 0; i < 100 && !tokens.length; i++) await delay(20)
    const after = await pendingAppWakes(local)
    servers.close()
    await rename(marker, marker + '.prior')
    await writeFile(marker + '.prior', crypto.randomUUID())
    await symlink(marker + '.prior', marker)
    const linked = await pendingAppWakes(local)
    await rename(marker + '.prior', marker)
    await rename(registration, registration + '.disabled')
    assert({
      given: 'an invalid payload, a new owner, an upgrade, a symlink and an unregistered app',
      should: 'recover only the original outstanding UUID for the same workspace and acknowledge it once',
      actual: [invalid, rebound, tokens, after, linked, await pendingAppWakes(local)],
      expected: [[], [], [token], [], [], []],
    })
  } finally {
    servers.close()
    await rm(local, { recursive: true, force: true })
  }
})

test(
  { name: 'Guest app registrations survive service restarts and isolate process generations', timeout: 20_000 },
  async () => {
    const local = await mkdtemp(join(tmpdir(), 'sky-app-test-'))
    const root = join(local, 'app-servers')
    const file = join(root, 'example.json')
    let servers = guestAppServers(local)
    async function ready(previous?: string) {
      for (let i = 0; i < 150; i++) {
        const entry = await servers.get('example')
        if (entry?.server === 'running' && entry.revision !== previous) {
          const port = servers.port(entry.slug, entry.revision)
          if (port) return { entry, url: 'http://127.0.0.1:' + port }
        }
        await delay(30)
      }
      throw new Error('The example app failed to start.')
    }
    try {
      await mkdir(join(root, 'example'), { recursive: true })
      await writeFile(join(root, 'example', 'server.ts'), sample)
      const spec = JSON.stringify({ title: 'Example', command: [process.execPath, 'server.ts'] })
      await writeFile(file, spec)
      await writeFile(join(root, 'new.json'), spec)
      await writeFile(join(root, 'bad.json'), JSON.stringify({ title: 'Other', port: 8888, command: ['ignored'] }))
      await servers.start()
      const first = await ready()
      const listed = await servers.list()
      await servers.activity.viewing(first.entry.slug, first.entry.title)
      const start = await (await fetch(first.url, { method: 'POST' })).text()
      const second = await ready(first.entry.revision)
      const retry = await (await fetch(second.url)).text()
      await writeFile(file, '{')
      const editing = await servers.get('example')
      await writeFile(file, spec)
      const expired = servers.port('example', first.entry.revision)
      servers.close()
      servers = guestAppServers(local)
      await servers.start()
      const third = await ready()
      const boot = await (await fetch(third.url)).text()
      await servers.activity.viewing(third.entry.slug, third.entry.title)
      await rename(file, file + '.disabled')
      const after = await servers.list()
      assert({
        given: 'a crash and removal during active viewing, an incomplete edit and a service restart',
        should:
          'supervise only the valid app, preserve its state, and never reuse an old lease or publish a command or port',
        actual: [
          listed.map((entry) => entry.slug),
          'command' in first.entry,
          'port' in first.entry,
          start,
          retry,
          editing?.revision === second.entry.revision,
          expired,
          boot,
          servers.port('example', second.entry.revision),
          after,
        ],
        expected: [['example'], false, false, '1', '2', true, undefined, '3', undefined, []],
      })
    } finally {
      servers.close()
      await rm(local, { recursive: true, force: true })
    }
  },
)

test('A save holds just its own app and the latest release wins when it finishes', async () => {
  const local = await mkdtemp(join(tmpdir(), 'sky-app-save-'))
  const root = join(local, 'app-servers')
  const servers = guestAppServers(local)
  const publish = (slug: string, title: string) =>
    writeFile(join(root, slug + '.json'), JSON.stringify({ title, command: [process.execPath, 'server.ts'] }))
  try {
    for (const slug of ['proofs', 'counter']) {
      await mkdir(join(root, slug), { recursive: true })
      await writeFile(join(root, slug, 'server.ts'), sample)
      await publish(slug, slug)
    }
    await servers.start()
    const finish = await servers.activity.writing('proofs', 'proofs')
    await publish('proofs', 'Draft')
    await publish('counter', 'Tally')
    const independent = await servers.get('counter')
    const pending = await servers.waitingForUpdate()
    await publish('proofs', 'proofs')
    await servers.list()
    const withdrawn = servers.pending('proofs')
    await publish('proofs', 'Revised')
    await servers.list()
    await publish('proofs', 'Final')
    const during = await servers.get('proofs')
    finish()
    for (let i = 0; i < 100 && servers.pending('proofs'); i++) await delay(20)
    const applied = !servers.pending('proofs')
    const after = await servers.get('proofs')
    assert({
      given: 'an in-flight save, a separate app and a series of new builds including a rollback',
      should: 'leave the saving app alone, update its peer immediately and activate only its latest build on release',
      actual: [independent?.title, pending, withdrawn, during?.title, applied, after?.title],
      expected: ['Tally', 'proofs', undefined, 'proofs', true, 'Final'],
    })
  } finally {
    servers.close()
    await rm(local, { recursive: true, force: true })
  }
})
