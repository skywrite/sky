import { link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import sharp from 'sharp'
import { trashAgent } from '#service/handler/agents/remove.ts'
import { agentRows } from '#service/handler/needsYou/agents.ts'
import { assert, test } from '#test'
import { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import { broker } from '../broker/dispatch.ts'
import { createBrokerManager } from '../broker/manager.ts'
import { brokerOutput } from '../broker/output.ts'
import type { Result } from '../broker/protocol.ts'
import { defaults, policy, recent } from '../broker/state.ts'
import { createAgentsHost } from '../host.ts'
import type { Operation } from '../runtime.ts'
import { pressRelations } from '../types.ts'
import { pickFolder } from './owner.ts'
import { readOnly } from './protocol.ts'

const ignore = process.platform !== 'darwin'
async function fixture() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'sky-folders-test-')))
  const owner = join(dir, 'runtime')
  const key = 'atlas'
  const roots = {
    DIR_SKY_LOCAL: join(owner, 'agents', key),
    DIR_BASE: join(dir, 'notes', 'agents', key),
    DIR_USER_DATA: join(dir, 'data', 'agents', key),
  }
  const config = { DIR_SKY_LOCAL: owner, TIMEZONE: 'UTC', agentRoots: () => roots }
  const runtime = {
    findSmolvm: async () => '/mock/smolvm',
    lifecycle: () => ({
      status: async () => null,
      start: async (input: Operation) => ({ status: 'running' as const, id: 'test', input, owner: 1 }),
      wait: async () => {},
    }),
    machine: () => ({ inspect: async () => undefined, command: async () => '', install: async () => {} }),
    health: async () => null,
  }
  const folder = join(dir, 'Samples')
  await mkdir(folder)
  const host = createAgentsHost(config, runtime)
  const pick = async () => (await pickFolder(owner, roots, async () => folder))!
  const brief = { ...pressRelations, name: 'Atlas' }
  async function connect() {
    const reopened = createAgentsHost(config, runtime)
    const registration = await reopened.withAgent(key, async (r) => r.registration)
    const binding = { owner, roots, key, registration, binary: '' }
    return {
      ...broker(reopened, binding, undefined, undefined, undefined, join(dir, 'Trash')),
      registration,
      manager: createBrokerManager(reopened, config, () => () => {}),
    }
  }
  return {
    dir,
    folder,
    roots,
    key,
    owner,
    pick,
    host,
    brief,
    connect,
    close: () => rm(dir, { recursive: true, force: true }),
  }
}

test(
  {
    name: 'Linked Folders processes 150 actual images across a host restart and agent removal',
    ignore,
    timeout: 60000,
  },
  async () => {
    const { folder, host, brief, pick, connect, key, dir, close } = await fixture()
    try {
      const sample = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#ed3820' } })
        .png()
        .toBuffer()
      for (let n = 0; n < 150; n++) await writeFile(join(folder, 'sample-' + n + '.png'), sample)
      const selection = await pick()
      const id = selection.id
      await host.create(brief, {
        folders: [
          { ...selection, name: 'Catalog', access: { ...readOnly, subfolders: true, mkdir: 'allow', move: 'allow' } },
        ],
      })
      const first = await connect()
      const registration = first.registration
      // 150 reads and 150 individual moves would otherwise span two hourly budgets.
      await first.manager.profile(key, {
        action: 'settings',
        registration,
        settings: { ...defaults, requestsPerHour: 500 },
        version: 0,
      })
      const list = { op: 'folder.list', folder: id }
      const page = await first.request(list)
      const rest = await first.request({ ...list, after: page.after })
      const records = [...(page.entries ?? []), ...(rest.entries ?? [])]
      const discovery = await first.request({ op: 'folders' })
      assert({
        given: 'a native selection shared at creation and an agent using pagination',
        should: 'preview and list all photos by relative name without revealing the host location',
        actual: [
          selection.preview.top.files,
          selection.preview.top.bytes,
          selection.preview.top.types,
          discovery.folders?.[0]?.name,
          JSON.stringify([discovery, page]).includes(dir),
          page.entries?.length,
          records.length,
          rest.after,
        ],
        expected: [150, 150 * sample.length, ['png'], 'Catalog', false, 100, 150, undefined],
      })
      const made = await first.request({ op: 'folder.mkdir', folder: id, path: 'processed' })
      if (!made.ok) throw new Error(made.message)
      let client = first
      let inspected = 0
      for (const row of records) {
        if (inspected === 75) {
          client = await connect()
          const resumed = await client.request({ ...list, query: 'processed/' })
          assert({
            given: 'a fresh host and broker halfway through',
            should: 'see the original files under their new names',
            actual: resumed.entries?.length,
            expected: 75,
          })
        }
        const input = { folder: id, path: row.path, version: row.version }
        const read = await client.request({ ...input, op: 'folder.read' })
        if (!read.image) throw new Error(read.message)
        if (inspected === 0) {
          const output = brokerOutput()
          const summary = output.remember('photo', read)
          const content = output.toModelOutput({ toolCallId: 'photo', input: { request: input }, output: summary })
          const pixels = await sharp(Buffer.from(read.image.data, 'base64')).raw().toBuffer()
          assert({
            given: 'the first PNG',
            should:
              'send actual photo pixels to the model with linked-folder sourcePath while keeping bytes out of tool history',
            actual: [
              pixels[0] > 220,
              pixels[2] < 50,
              content.type,
              content.type === 'content' && content.value[1]?.type,
              content.type === 'content' &&
                content.value[1]?.type === 'file' &&
                content.value[1].providerOptions?.sky?.sourcePath,
              'image' in summary,
            ],
            expected: [true, true, 'content', 'file', `linked-folder:${id}/${row.path}`, false],
          })
        }
        const moved = await client.request({ ...input, op: 'folder.move', destination: 'processed/' + row.path })
        if (!moved.ok) throw new Error(moved.message)
        inspected++
      }
      const paths = await readdir(join(folder, 'processed'))
      await host
        .remove(key, registration, async () => {
          throw new Error('Could not move to Trash')
        })
        .catch(() => {})
      const afterFailure = await first.request({ op: 'folders' })
      await host.remove(key, registration, (roots) => trashAgent(roots, join(dir, 'Trash')))
      const recovered = await policy(join(dir, 'Trash', 'Sky agent - atlas', 'Runtime', key), registration, true)
      assert({
        given: 'a failed removal followed by successful removal',
        should: 'preserve access on rollback and remove it from the recoverable registration',
        actual: [afterFailure.folders?.length, recovered.folders],
        expected: [1, []],
      })
      await host.create(brief)
      assert({
        given: 'a removed agent and a replacement with the same name',
        should: 'leave all originals intact, deny the old registration and give the replacement no links',
        actual: [
          inspected,
          paths.length,
          (await readFile(join(folder, 'processed', paths[0]))).equals(sample),
          (await first.request(list)).ok,
          (await (await connect()).request({ op: 'folders' })).folders,
        ],
        expected: [150, 150, true, false, []],
      })
    } finally {
      await close()
    }
  },
)

test(
  { name: 'Folder review, write, suspend, revoke and Trash are registration and version scoped', ignore },
  async () => {
    const { host, brief, key, pick, connect, folder, dir, roots, close } = await fixture()
    try {
      const file = join(folder, 'note.md')
      await writeFile(file, 'first')
      await host.create(brief)
      const { registration, request, review, manager } = await connect()
      const selection = await pick()
      const id = selection.id
      const ref = { folder: id, path: 'note.md' }
      const list = { op: 'folder.list', folder: id }
      const entry = async () => (await request(list)).entries!.find((row) => row.path === 'note.md')!
      const before = await request({ op: 'folders' })
      const [start] = await host.workspace.folders(key, { registration, action: 'link', selection })
      const original = await entry()
      const write = { op: 'folder.modify', ...ref, version: original.version, content: 'edited' }
      const denied = await request(write)
      const ask = await request({
        op: 'folder.request',
        folder: id,
        permission: 'modify',
        reason: 'Save the reviewed text.',
      })
      const approval = await review(ask.reference!, true)
      const proposal = await request(write)
      const repeated = await request(write)
      const { pending } = await manager.profile(key)
      const rows = agentRows(
        (await host.list()).agents[0],
        { assignments: null, pending },
        new ZonedDateTime('2026-01-13 09:41', 'UTC'),
      )
      assert({
        given: 'a read-only preview, a grant and an approved permission request',
        should: 'require separate one-time approval for the actual change in Needs You',
        actual: [
          before.folders,
          denied.ok,
          denied.reference,
          approval.ok,
          proposal.ok,
          !!proposal.reference,
          proposal.reference === repeated.reference,
          rows.some((r) => r.type === 'folder' && r.change.op === 'folder.modify' && r.change.content === 'edited'),
          await readFile(file, 'utf8'),
        ],
        expected: [[], false, undefined, true, false, true, true, true, 'first'],
      })
      await writeFile(file, 'updated while pending')
      const stale = await review(proposal.reference!, true)
      const fresh = await request({ ...write, version: (await entry()).version })
      const saved = await manager.profile(key, { action: 'review', registration, id: fresh.reference!, approve: true })
      const replay = await review(fresh.reference!, true)
      const [latest] = await host.workspace.folders(key)
      const [grant] = await host.workspace.folders(key, {
        action: 'edit',
        id,
        registration,
        version: latest.version,
        name: 'Samples',
        access: { ...readOnly, create: 'allow', trash: 'review' },
      })
      const created = await request({ op: 'folder.create', folder: id, path: 'new.md', content: 'new' })
      const duplicate = await request({ op: 'folder.create', folder: id, path: 'new.md', content: 'overwritten' })
      assert({
        given: 'a concurrent edit, renewed approval, replay and name collision',
        should: 'protect the current version and never overwrite on creation',
        actual: [
          stale.ok,
          saved.pending.length === 0,
          replay.ok,
          await readFile(file, 'utf8'),
          created.ok,
          duplicate.ok,
          await readFile(join(folder, 'new.md'), 'utf8'),
          start.version !== latest.version,
        ],
        expected: [false, true, false, 'edited', true, false, 'new', true],
      })
      const trash = { op: 'folder.trash' as const, ...ref, version: (await entry()).version }
      const pendingTrash = await request(trash)
      const [paused] = await host.workspace.folders(key, {
        action: 'suspend',
        registration,
        id,
        version: grant.version,
        suspended: true,
      })
      const suspended = await request(list)
      const [resumed] = await host.workspace.folders(key, {
        action: 'suspend',
        registration,
        id,
        version: paused.version,
        suspended: false,
      })
      const invalidated = await review(pendingTrash.reference!, true)
      const next = await request(trash)
      const local = roots.DIR_SKY_LOCAL
      const target = join(dir, 'Trash')
      await mkdir(target)
      await writeFile(join(target, 'note.md'), 'preserve')
      if (!next.reference) throw new Error(next.message)
      const trashed = await review(next.reference, true)
      if (!trashed.ok) throw new Error(trashed.message)
      await host.workspace.folders(key, { action: 'revoke', id, registration, version: resumed.version })
      const files = await readdir(target)
      assert({
        given: 'a suspended and resumed link, reviewed Trash operation, occupied Trash name and revoked grant',
        should: 'cancel old approvals, keep both files recoverable, record the action and block further access',
        actual: [
          suspended.ok,
          invalidated.ok,
          files.length,
          await readFile(join(target, 'note.md'), 'utf8'),
          await readFile(
            join(
              target,
              files.find((f) => f !== 'note.md')!,
            ),
            'utf8',
          ),
          await readdir(folder),
          (await request(list)).ok,
          (await recent(local, 50)).some((e) => e.operation === 'folder.trash' && e.status === 'complete'),
        ],
        expected: [false, false, 2, 'preserve', 'edited', ['new.md'], false, true],
      })
    } finally {
      await close()
    }
  },
)

test({ name: 'Report photos follow a confirmed filing move only under the same readable grant', ignore }, async () => {
  const { host, brief, key, pick, folder, dir, connect, close } = await fixture()
  try {
    const sample = await sharp({ create: { width: 24, height: 36, channels: 3, background: '#2288cc' } })
      .png()
      .toBuffer()
    await writeFile(join(folder, 'lamp.png'), sample)
    await mkdir(join(folder, 'filed'))
    await writeFile(join(folder, 'filed', 'other.png'), sample)
    await writeFile(join(dir, 'outside.png'), sample)
    await symlink(join(dir, 'outside.png'), join(folder, 'alias.png'))
    const selection = await pick()
    const access = { ...readOnly, subfolders: true, move: 'allow' as const }
    await host.create(brief, { folders: [{ ...selection, access }] })
    const { registration, request } = await connect()
    const read = (path: string, name = '') => host.workspace.reportPhoto(key, name, path).catch(() => undefined)
    const original = await read('lamp.png', selection.name)
    const listed = await request({ op: 'folder.list', folder: selection.id })
    const version = listed.entries!.find((entry) => entry.path === 'lamp.png')!.version
    const moved = await request({
      op: 'folder.move',
      folder: selection.id,
      path: 'lamp.png',
      destination: 'filed/lamp.png',
      version,
    })
    await writeFile(join(folder, 'new.png'), sample)
    const denied = await Promise.all(['other.png', 'alias.png', '../outside.png', 'new.png'].map((path) => read(path)))
    const preview = await read('lamp.png')
    const wrongFolder = await read('filed/lamp.png', 'Unlinked')
    const [grant] = await host.workspace.folders(key)
    await host.workspace.folders(key, {
      action: 'suspend',
      registration,
      id: grant.id,
      version: grant.version,
      suspended: true,
    })
    assert({
      given: 'a photo moved by the agent, an unrelated file with the same leaf name, a symlink and a suspended grant',
      should: 'return only re-encoded, in-scope photos until suspension',
      actual: [
        (await sharp(original).metadata()).format,
        moved.ok,
        preview?.equals(original!),
        denied.some(Boolean),
        wrongFolder,
        await read('filed/lamp.png'),
      ],
      expected: ['jpeg', true, true, false, undefined, undefined],
    })
  } finally {
    await close()
  }
})

test({ name: 'Scope and path checks cover nested folders, replacements, links and future files', ignore }, async () => {
  const { host, brief, key, pick, folder, dir, roots, connect, close } = await fixture()
  try {
    const outside = join(dir, 'private.txt')
    await writeFile(outside, 'private')
    await writeFile(join(folder, 'one.md'), 'first')
    await writeFile(join(folder, '.hidden'), 'private')
    await mkdir(join(folder, 'nested'))
    await writeFile(join(folder, 'nested', 'two.md'), 'second')
    await symlink(outside, join(folder, 'alias'))
    await symlink(dir, join(folder, 'escape'))
    await link(outside, join(folder, 'hard'))
    const selection = await pick()
    await writeFile(join(folder, 'extra.md'), 'late')
    await host.create(brief, { folders: [selection] })
    const { registration, request, manager } = await connect()
    const id = selection.id
    const list = { op: 'folder.list', folder: id }
    const initial = await request(list)
    const version = initial.entries![0].version
    const [start] = await host.workspace.folders(key)
    const access = { ...readOnly, subfolders: true, move: 'allow' as const, create: 'allow' as const }
    const [link1] = await host.workspace.folders(key, {
      action: 'edit',
      registration,
      id,
      name: start.name,
      version: start.version,
      access,
    })
    const visible = await request(list)
    const attempts: Result[] = []
    for (const path of [
      '../private.txt',
      outside,
      'alias',
      'hard',
      'escape/private.txt',
      './one.md',
      'nested/../one.md',
      'a\\b',
      'a//b',
      '.hidden',
      'extra.md',
    ])
      attempts.push(await request({ op: 'folder.read', folder: id, path, version }))
    for (const path of ['escape/wrong.md', '../wrong.md', 'nested/../../wrong.md', 'one.md'])
      attempts.push(await request({ op: 'folder.create', folder: id, path, content: 'no' }))
    for (const destination of ['nested/two.md', 'escape/moved.md', '../moved.md'])
      attempts.push(await request({ op: 'folder.move', folder: id, path: 'one.md', version, destination }))
    assert({
      given: 'a frozen folder, symlinks, hidden and hard-linked files, traversal and conflicting destinations',
      should: 'limit reads and writes to the actual selection and preserve both originals',
      actual: [
        selection.preview.top.files,
        selection.preview.all.files,
        initial.entries?.map((row) => row.path),
        visible.entries?.map((row) => row.path),
        attempts.every((a) => !a.ok),
        await readFile(outside, 'utf8'),
        await readFile(join(folder, 'one.md'), 'utf8'),
        await readFile(join(folder, 'nested', 'two.md'), 'utf8'),
      ],
      expected: [1, 2, ['one.md'], ['nested', 'nested/two.md', 'one.md'], true, 'private', 'first', 'second'],
    })
    await rename(join(folder, 'one.md'), join(dir, 'saved.md'))
    await writeFile(join(folder, 'one.md'), 'replacement')
    const fixed = await request(list)
    const [link2] = await host.workspace.folders(key, {
      action: 'edit',
      registration,
      id,
      name: 'Files',
      version: link1.version,
      access: { ...access, future: true },
    })
    const live = await request(list)
    const file = live.entries!.find((row) => row.path === 'one.md')!
    const read = await request({ op: 'folder.read', folder: id, path: file.path, version: file.version })
    const stale = await host.workspace
      .folders(key, { action: 'revoke', registration, id, version: link1.version })
      .then(
        () => false,
        () => true,
      )
    const old = await host.workspace
      .folders(key, { action: 'revoke', registration: 'old', id, version: link2.version })
      .then(
        () => false,
        () => true,
      )
    await manager.profile(key, {
      registration,
      action: 'settings',
      version: 0,
      settings: { ...defaults, paused: true },
    })
    const paused = await request(list)
    await manager.profile(key, { registration, action: 'settings', version: 1, settings: { ...defaults } })
    await rename(folder, join(dir, 'original'))
    await mkdir(folder)
    await writeFile(join(folder, 'one.md'), 'other')
    const replaced = await request(list)
    const privateRoot = await pickFolder(dir, roots, async () => roots.DIR_SKY_LOCAL).then(
      () => false,
      () => true,
    )
    assert({
      given: 'a replaced file, live access, stale owner changes, paused broker and a swapped folder',
      should: 'require live permission for later files, respect registration locks and refuse a new root',
      actual: [
        fixed.entries?.map((row) => row.path),
        live.entries?.map((row) => row.path),
        read.content,
        stale,
        old,
        paused.ok,
        replaced.ok,
        privateRoot,
      ],
      expected: [
        ['nested', 'nested/two.md'],
        ['extra.md', 'nested', 'nested/two.md', 'one.md'],
        'replacement',
        true,
        true,
        false,
        false,
        true,
      ],
    })
  } finally {
    await close()
  }
})

test(
  { name: 'Folder polls expose a scoped change signal and collisions never reserve an effect', ignore },
  async () => {
    const f = await fixture()
    try {
      const selection = await f.pick()
      await f.host.create(f.brief, {
        folders: [{ ...selection, access: { ...readOnly, subfolders: true, future: true, mkdir: 'allow' } }],
      })
      const { request } = await f.connect()
      const poll = () => request({ op: 'folders', changes: true })
      const links = () => request({ op: 'folders', changes: 'links' })
      const linked = await links()
      const before = await poll()
      await writeFile(join(f.folder, 'Lamp.txt'), 'Catalog entry')
      const after = await poll()
      const create = { op: 'folder.mkdir', folder: selection.id, path: 'Reviewed' }
      await request(create)
      const collision = await request(create)
      const corrected = await request({ ...create, path: 'Checked' })
      assert({
        given: 'a readable folder including future files and an occupied destination',
        should: 'expose only an inventory digest and allow a corrected request',
        actual: [
          linked.folderCounts,
          linked.folderVersion === (await links()).folderVersion,
          after.folderCounts?.files === before.folderCounts!.files! + 1,
          before.folderVersion?.length,
          after.folderVersion !== before.folderVersion,
          JSON.stringify(after).includes('Lamp'),
          collision.state,
          corrected.ok,
        ],
        expected: [{ readable: 1 }, true, true, 64, true, false, 'not_started', true],
      })
    } finally {
      await f.close()
    }
  },
)

test(
  { name: 'Linked folders accept UTF-8 text writes up to 240,000 chars and reject oversized payloads', ignore },
  async () => {
    const f = await fixture()
    try {
      const selection = await f.pick()
      await f.host.create(f.brief, {
        folders: [{ ...selection, access: { ...readOnly, create: 'allow', modify: 'allow' } }],
      })
      const { request } = await f.connect()
      const large = 'A'.repeat(120_000)
      const maximum = 'B'.repeat(240_000)
      const tooLarge = 'C'.repeat(240_001)
      const created = await request({ op: 'folder.create', folder: selection.id, path: 'report.md', content: large })
      const listed = await request({ op: 'folder.list', folder: selection.id })
      const version = listed.entries?.find((entry) => entry.path === 'report.md')?.version
      const modified = await request({
        op: 'folder.modify',
        folder: selection.id,
        path: 'report.md',
        version,
        content: maximum,
      })
      const listedAfter = await request({ op: 'folder.list', folder: selection.id })
      const nextVersion = listedAfter.entries?.find((entry) => entry.path === 'report.md')?.version
      const readBack = await request({
        op: 'folder.read',
        folder: selection.id,
        path: 'report.md',
        version: nextVersion,
      })
      const rejectedCreate = await request({
        op: 'folder.create',
        folder: selection.id,
        path: 'oversized.md',
        content: tooLarge,
      })
      const rejectedModify = await request({
        op: 'folder.modify',
        folder: selection.id,
        path: 'report.md',
        version: nextVersion,
        content: tooLarge,
      })
      assert({
        given: 'text writes of 120,000, 240,000, and 240,001 characters',
        should: 'allow creates and modifies up to 240,000 chars, read them back cleanly, and reject anything larger',
        actual: [created.ok, modified.ok, readBack.ok, readBack.content?.length, rejectedCreate.ok, rejectedModify.ok],
        expected: [true, true, true, 240_000, false, false],
      })
    } finally {
      await f.close()
    }
  },
)
