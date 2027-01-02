import { Database } from 'bun:sqlite'
import { spyOn } from 'bun:test'
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { writeJson } from '#lib/jobs/files.ts'
import { jobFile, type JobRecord } from '#lib/jobs/mod.ts'
import * as executables from '#lib/sys/executable.ts'
import { trashAgent } from '#service/handler/agents/remove.ts'
import { createAboutMeHost } from '#service/handler/settings/createAboutMeHost.ts'
import { readSkyConfigFile } from '#shared/config/loader.ts'
import { setConfigValues } from '#shared/config/write.ts'
import { assert, test } from '#test'
import * as background from './background.ts'
import { browserFile, installFile } from './background.ts'
import { recent } from './broker/state.ts'
import { generatePortrait } from './generatePortrait.ts'
import { installIdentity } from './guestIdentity.ts'
import { createAgentsHost, profileEdit } from './host.ts'
import * as channel from './inference/channel.ts'
import { createAgentInference, ledger } from './inference/manager.ts'
import type { DiagnoseRecovery } from './maintenance/hostRepair.ts'
import type { MaintenanceReport } from './maintenance/report.ts'
import provision from './provision.ts'
import { plans } from './resources.ts'
import * as machines from './runtime.ts'
import { guestPort, vmName, type MachineInfo, type Operation } from './runtime.ts'
import { requestPackages } from './software/client.ts'
import { createAgentSoftware } from './software/manager.ts'
import { entry, remember } from './software/state.ts'
import { pressRelations } from './types.ts'
import { defaultWorkPolicy } from './workPolicy.ts'

async function fixture() {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'sky-agents-test-')))
  const local = path.join(dir, 'runtime')
  const config = {
    DIR_SKY_LOCAL: local,
    TIMEZONE: 'UTC',
    agentRoots: (key: string) => ({
      DIR_BASE: path.join(dir, 'notes', 'agents', key),
      DIR_USER_DATA: path.join(dir, 'data', 'agents', key),
      DIR_SKY_LOCAL: path.join(local, 'agents', key),
    }),
  }
  const operations: Operation[] = []
  const runtime = {
    findSmolvm: async () => '/mock/smolvm',
    lifecycle: () => ({
      status: async () => null,
      start: async (input: Operation) => {
        operations.push(input)
        return { status: 'running' as const, id: 'test', input, owner: 1 }
      },
      wait: async () => {},
    }),
    machine: () => ({ inspect: async () => undefined, command: async () => '', install: async () => {} }),
    health: async () => null,
  }
  return {
    config,
    operations,
    runtime,
    host: createAgentsHost(config, runtime, async () => true),
    close: () => rm(dir, { recursive: true, force: true }),
  }
}

async function failure(run: () => Promise<unknown>) {
  try {
    await run()
    return ''
  } catch (error) {
    return String(error)
  }
}

test('one private notebook per agent with a durable start and stop target', async () => {
  const { host, operations, config, runtime, close } = await fixture()
  try {
    const brief = { ...pressRelations, name: 'Press Desk' }
    const results = await Promise.allSettled([host.create(brief), host.create({ ...brief, name: 'press-desk' })])
    const roots = config.agentRoots('press-desk')
    const profile = await readFile(path.join(roots.DIR_BASE, 'me/about.md'), 'utf8')
    const reopened = createAgentsHost(config, runtime)
    const report = await reopened.list()
    await reopened.control('press-desk', 'stop')
    assert({
      given: 'concurrent creation requests, a new host process and a stop request',
      should: 'reserve the normalized name once, initialize a Markdown profile and reuse the same port',
      actual: [
        results.filter((x) => x.status === 'fulfilled').length,
        operations.map((x) => x.action),
        operations[0]?.roots,
        operations[0]?.agent,
        operations[0]?.port === operations[1]?.port,
        [brief.personality, brief.success, brief.responsibilities].every((s) => profile.includes(s)),
        report.agents.map((a) => [a.role, a.timezone]),
        await readdir(roots.DIR_USER_DATA),
      ],
      expected: [
        1,
        ['start', 'stop'],
        roots,
        { name: report.agents[0]?.name, role: brief.role, workPolicy: defaultWorkPolicy },
        true,
        true,
        [[brief.role, 'UTC']],
        [],
      ],
    })
  } finally {
    await close()
  }
})

test('A display change keeps registration and guest routing, saves work limits and respects later guest edits', async () => {
  const { host, config, operations, close, runtime } = await fixture()
  try {
    const workPolicy = {
      version: 2 as const,
      checkFirst: false,
      initiative: true,
      monitorFolders: true,
      automaticCheckout: false,
      autoComplete: true,
    }
    const heavy = plans['Heavy Coding']
    const model = 'default-openrouter-deepseek-v4.1-flash-1214'
    const { key } = await host.create(
      { ...pressRelations, name: 'Atlas' },
      { plan: heavy, codingModel: model, useForReasoning: true, workPolicy },
    )
    const origin = (await host.list()).agents[0]!
    const roots = config.agentRoots(key)
    const configPath = path.join(roots.DIR_BASE, 'test.jsonc')
    const about = createAboutMeHost({
      ...roots,
      DIR_STATE: roots.DIR_USER_DATA,
      FILE_ABOUT_ME: path.join(roots.DIR_BASE, 'me/about.md'),
    })
    await installIdentity(operations[0]!.agent, configPath, about)
    const initial = readSkyConfigFile(configPath)?.parsed.ai
    setConfigValues([{ path: ['ai', 'roles', 'reasoning'], value: 'default-opus-5.6' }], configPath)
    setConfigValues([{ path: ['ai', 'taskAssignments', 'agent-coding'], value: undefined }], configPath)
    const current = await about.read()
    await about.save({ ...current, text: current.text + '\nKeep this specific preference.' })
    const registration = origin.registration
    const form = { registration, revision: 0, action: 'identity' as const, name: 'Nova', role: 'Developer' }
    const trash = async () => {
      throw new Error('No photo')
    }
    await host.workspace.edit(key, form, trash)
    const stale = await failure(() => host.workspace.edit(key, form, trash))
    const conflict = await failure(() => host.create({ ...pressRelations, name: 'NOVA' }))
    await host.workspace.edit(key, { registration, revision: 1, action: 'resources', plan: plans.Developer }, trash)
    const reopened = createAgentsHost(config, runtime)
    await reopened.control(key, 'start')
    const saved = (await reopened.list()).agents[0]!
    const next = operations[1]!
    await installIdentity(next.agent, configPath, about)
    const read = await about.read()
    const guest = readSkyConfigFile(configPath)!.parsed
    assert({
      given: 'explicit work settings, a name change and a new plan',
      should: 'install and retain the same policy on the host and guest',
      actual: [origin.workPolicy, saved.workPolicy, guest.agent?.workPolicy],
      expected: [workPolicy, workPolicy, workPolicy],
    })
    assert({
      given: 'a new Heavy Coding guest renamed after editing its own settings',
      should: 'reuse the same machine and folder, apply edits once, and preserve personal guidance',
      actual: [
        operations[0]?.resources,
        initial?.taskAssignments?.['agent-coding'],
        initial?.roles?.reasoning,
        guest.ai?.roles?.reasoning,
        !!stale,
        conflict.includes('already uses'),
        saved.name,
        saved.key,
        saved.registration,
        next.resources,
        guest.agent?.folder,
        guest.agent?.work,
        guest.ai?.taskAssignments?.['agent-coding'],
        read.name,
        read.text.includes('Nova · Developer'),
        read.text.includes('Keep this specific preference.'),
      ],
      expected: [
        heavy.machine,
        { kind: 'preset', value: model },
        model,
        'default-opus-5.6',
        true,
        true,
        'Nova',
        'atlas',
        registration,
        plans.Developer.machine,
        'atlas',
        plans.Developer.work,
        undefined,
        'Nova',
        true,
        true,
      ],
    })
  } finally {
    await close()
  }
})

test('Machine settings constrain the SmolVM command and never shrink existing disks', async () => {
  const { machine } = plans['Heavy Coding']
  const current = {
    name: vmName,
    state: 'stopped',
    cpus: 2,
    memory_mib: 4096,
    storage_gb: 24,
    overlay_gb: 8,
    port_mappings: [],
    shared_folders: [],
  }
  const args = machines.createArgs(1234, ['/mock/notes', '/mock/data'], '/mock/base', machine)
  const update = machines.updateArgs(current, machine)!
  const refused = await failure(async () => machines.updateArgs({ ...current, storage_gb: 110 }, machine))
  const sample = await machines.sampleMachine(async (args) =>
    args[0] === 'stats'
      ? JSON.stringify({ cpu_percent: 174.2, memory: { used_bytes: 2147483648 } })
      : 'overlay  8388608 1048576 7340032  13% /\n',
  )
  const fallback = await machines.sampleMachine(async (args) => {
    if (args[0] === 'stats') return '{"cpu_percent":null}'
    if (args.includes('df')) return ''
    return 'cpu 1 2 3 4 5 6 7 8\ncpu 11 2 3 14 5 6 7 8\n4\n'
  })
  assert({
    given: 'an existing agent and a saved custom size',
    should: 'only pass bounded size flags, preserve disk minima and parse live metrics',
    actual: [
      args.slice(args.indexOf('--cpus'), args.indexOf('--net-backend')),
      update.slice(3),
      !!refused,
      profileEdit.safeParse({
        registration: 'old',
        revision: 0,
        action: 'resources',
        plan: { ...plans.Standard, machine: { ...machine, cpus: 0 } },
      }).success,
      sample,
      fallback.cpu,
    ],
    expected: [
      ['--cpus', '8', '--mem', '16384', '--storage', '100', '--overlay', '32'],
      ['--cpus', '8', '--mem', '16384', '--storage', '100', '--overlay', '32'],
      true,
      false,
      { cpu: 174, usedMiB: 2048, diskUsedGiB: 1, diskTotalGiB: 8 },
      200,
    ],
  })
})

test('a missing image connection leaves the agent with initials', async () => {
  const { config, runtime, operations, close } = await fixture()
  try {
    const host = createAgentsHost(config, runtime, async () => false)
    await host.create({ ...pressRelations, name: 'Atlas' }, { portrait: true })
    assert({
      given: 'automatic photos without an image credential',
      should: 'create the notebook without scheduling a portrait or showing a pending state',
      actual: [operations.length, !!operations[0].portrait, !!(await host.list()).agents[0]?.portraitRequested],
      expected: [1, false, false],
    })
  } finally {
    await close()
  }
})

test('an uploaded profile photo is ready on first boot without requesting a generated portrait', async () => {
  const { config, runtime, operations, close } = await fixture()
  try {
    let checks = 0
    const host = createAgentsHost(config, runtime, async () => {
      checks++
      return true
    })
    const brief = { ...pressRelations, name: 'Atlas' }
    const setup = { portrait: true, appearance: 'Round glasses' }
    const invalid = await failure(() => host.create(brief, setup, Buffer.from('invalid')))
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    )
    const { key } = await host.create(brief, setup, png)
    const agent = (await host.list()).agents[0]!
    await host.control(key, 'start')
    assert({
      given: 'an invalid upload, then a valid one with generation also requested',
      should: 'reserve the agent only once, use the uploaded PNG and skip the image provider on both starts',
      actual: [
        invalid.includes('photo'),
        (await host.portrait(key))?.equals(png),
        agent.portraitVersion !== undefined,
        agent.portraitRequested,
        agent.portraitPending,
        checks,
        operations.map((op) => [op.portrait, op.appearance]),
      ],
      expected: [
        true,
        true,
        true,
        undefined,
        undefined,
        0,
        [
          [undefined, undefined],
          [undefined, undefined],
        ],
      ],
    })
  } finally {
    await close()
  }
})

test('creation separates permission grants and one-time portrait generation from the guest brief', async () => {
  const { host, config, operations, close } = await fixture()
  try {
    const outcome = 'Have a verified draft for every launch.'
    const models = { dailyRequests: 12, dailyImages: 1 }
    const appearance = 'Man with round glasses and silver hair'
    const { key } = await host.create(
      { ...pressRelations, name: 'Atlas', outcome },
      { models, portrait: true, appearance },
    )
    await host.control(key, 'start')
    const roots = config.agentRoots(key)
    const about = await readFile(path.join(roots.DIR_BASE, 'me/about.md'), 'utf8')
    const agent = (await host.list()).agents[0]
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    )
    let prompt = ''
    await generatePortrait(roots.DIR_SKY_LOCAL, { ...agent!, appearance: operations[0]!.appearance }, async (input) => {
      prompt = input.prompt
      return [{ data: png, generated: png, generationPrompt: prompt }]
    })
    assert({
      given: 'a registration with a private starting brief',
      should: 'send the name, role and selected appearance once, keeping portrait details out of the guest brief',
      actual: [
        prompt.endsWith(JSON.stringify({ name: 'Atlas', role: pressRelations.role, appearance })),
        prompt.includes(outcome),
        about.includes(appearance),
        operations[1]?.appearance,
        (await host.portrait(key))?.equals(png),
      ],
      expected: [true, false, false, undefined, true],
    })
    assert({
      given: 'an explicit opt-in at creation and a later restart',
      should: 'keep the instructions in the profile, store access on the host and only request one photo',
      actual: [
        about.includes(outcome),
        about.includes('dailyRequests'),
        agent?.outcome,
        agent?.portraitRequested,
        await ledger(roots.DIR_SKY_LOCAL).access(),
        operations.map((op) => !!op.portrait),
      ],
      expected: [true, false, outcome, true, { ...models, enabled: true }, [true, false]],
    })
  } finally {
    await close()
  }
})

test('creation follows the first boot and its remaining background workers', async () => {
  const { config, runtime, operations, close } = await fixture()
  let booting = true
  let portrait = true
  let browser = true
  const tasks = spyOn(background, 'taskStatus').mockImplementation(async (_, task) => {
    if (task === 'portrait') {
      if (!portrait) return 'complete'
      portrait = false
      return 'running'
    }
    if (!browser) return 'failed'
    browser = false
    return 'running'
  })
  const host = createAgentsHost(
    config,
    {
      ...runtime,
      lifecycle: () => ({
        ...runtime.lifecycle(),
        async status() {
          const status = booting ? 'running' : 'complete'
          booting = false
          return { id: 'test', input: operations[0]!, owner: 1, status } as const
        },
      }),
    },
    async () => true,
  )
  try {
    const created = await host.create({ ...pressRelations, name: 'Atlas' }, { portrait: true })
    await created.waitForSetup()
    assert({
      given: 'a VM that becomes ready while a photo is rendering and the browser installer later fails',
      should: 'follow both workers through completion or failure without launching another operation',
      actual: [operations.length, tasks.mock.calls.map(([, task]) => task)],
      expected: [1, ['portrait', 'portrait', 'browser', 'portrait', 'browser']],
    })
  } finally {
    tasks.mockRestore()
    await close()
  }
})

test('opening chat connects a shared model without waiting for the periodic scan', async () => {
  const { host, config, close } = await fixture()
  const binary = spyOn(machines, 'findSmolvm').mockResolvedValue('/mock/smolvm')
  let ready = false
  const connect = spyOn(channel, 'connect').mockImplementation(async (_bin, _roots, _usage, stop) => {
    setTimeout(() => {
      ready = true
    }, 10)
    return { ready: () => ready, stop, busy: () => false }
  })
  try {
    const separate = await host.create({ ...pressRelations, name: 'Studio' })
    const shared = await host.create(pressRelations, { models: { dailyRequests: 10, dailyImages: 0 } })
    const manager = createAgentInference({ ...host, assignmentPort: async () => 12345 }, config, () => () => {})
    await manager.prepareChat(separate.key, true)
    const calls = connect.mock.calls.length
    await manager.prepareChat(shared.key, false)
    await manager.prepareChat(shared.key, true)
    assert({
      given: 'a private agent and a shared agent receiving a message as soon as chat opens',
      should: 'skip the private one and share a single ready connection between the read and first send',
      actual: [calls, connect.mock.calls.length, ready, (await manager.settings(shared.key)).connected],
      expected: [0, 1, true, true],
    })
  } finally {
    binary.mockRestore()
    connect.mockRestore()
    await close()
  }
})

test('A private software relay enforces host settings across restarts without mounting history', async () => {
  const { host, config, runtime, close } = await fixture()
  const home = await mkdtemp('/tmp/sky-package-socket-')
  const shim = path.join(home, 'machine')
  // Only substitute the VM transport. Run the broker, private socket and client in their own processes.
  await writeFile(
    shim,
    '#!/bin/sh\nfor script do :; done\nexport HOME="' +
      home +
      '"\nexec "' +
      process.execPath +
      '" --no-env-file -e "$script"\n',
    { mode: 0o700 },
  )
  const binary = spyOn(machines, 'findSmolvm').mockResolvedValue(shim)
  const manager = createAgentSoftware({ ...host, assignmentPort: async () => 12345 }, config, () => () => {})
  try {
    const { key } = await host.create({ ...pressRelations, name: 'Atlas' })
    const roots = config.agentRoots(key)
    const socket = path.join(home, '.sky/software.sock')
    await mkdir(path.dirname(socket))
    const { registration, settings } = await manager.profile(key)
    const change = {
      action: 'settings' as const,
      settings: { install: 'off' as const, maintenance: false },
      registration,
    }
    const stale = await failure(() => manager.profile(key, { ...change, registration: 'different' }))
    await manager.profile(key, change)
    await manager.prepare(key)
    for (let i = 0; i < 100 && !(await manager.profile(key)).connected; i++) await delay(20)
    const denied = await requestPackages({ packages: ['jq'] }, undefined, socket)
    const options: RequestInit & { unix: string } = {
      method: 'POST',
      unix: socket,
      body: JSON.stringify({ command: 'id', packages: ['jq'] }),
    }
    const invalid = (await (await fetch('http://localhost/install', options)).json()) as { status: string }
    const reopened = createAgentSoftware(createAgentsHost(config, runtime), config, () => () => {})
    const saved = await reopened.profile(key)
    assert({
      given: 'a new agent, a stale registration, a disabled request, a command field and a reopened host',
      should: 'default to automatic, enforce the saved policy and record denials only on the owner',
      actual: [
        settings,
        stale.includes('changed'),
        denied.status,
        invalid.status,
        saved.settings,
        saved.history.map((e) => [e.status, e.packages]),
        (await readdir(path.join(roots.DIR_SKY_LOCAL, 'software/history'))).length,
        await readdir(roots.DIR_USER_DATA),
        await readdir(roots.DIR_BASE),
      ],
      expected: [
        { install: 'automatic', maintenance: true },
        true,
        'denied',
        'denied',
        change.settings,
        [
          ['denied', []],
          ['denied', ['jq']],
        ],
        2,
        [],
        ['me'],
      ],
    })
  } finally {
    manager.disconnect('atlas')
    binary.mockRestore()
    await rm(home, { recursive: true, force: true })
    await close()
  }
})

test('A host restart recovers a running package operation and records a lost worker only once', async () => {
  const { host, config, close } = await fixture()
  try {
    const { key } = await host.create({ ...pressRelations, name: 'Atlas' })
    const roots = config.agentRoots(key)
    const software = createAgentSoftware(host, config, () => () => {})
    const { registration } = await software.profile(key)
    const id = 'abc123'
    const dir = path.join(roots.DIR_SKY_LOCAL, 'software/jobs')
    const request = entry('install', ['jq'])
    const job = { id, status: 'running', owner: process.pid, input: { entry: request, registration } }
    await writeJson(path.join(dir, 'current.json'), { id })
    await writeJson(jobFile(dir, id), job)
    const stop = await failure(() => host.control(key, 'stop'))
    const remove = await failure(() =>
      host.remove(key, registration, async () => {
        throw new Error('Unexpected move')
      }),
    )
    await remember(roots, { ...request, changes: [{ name: 'jq', version: '1.7' }] })
    await writeJson(jobFile(dir, id), { ...job, owner: 2147483647 })
    const recovered = await software.profile(key)
    const again = await software.profile(key)
    assert({
      given: 'a package transaction, a stop, a deletion and an unexpected worker exit',
      should: 'prevent lifecycle changes until the job ends and retain the proposed version in one failure',
      actual: [
        stop.includes('Software'),
        remove.includes('Software'),
        recovered.running,
        again.history.map((e) => [e.status, e.changes]),
      ],
      expected: [true, true, undefined, [['failed', [{ name: 'jq', version: '1.7' }]]]],
    })
  } finally {
    await close()
  }
})

test('a provisioned guest cannot manage agents even with SmolVM available', async () => {
  const { host, config, operations, close } = await fixture()
  try {
    const { key } = await host.create({ ...pressRelations, name: 'Atlas' })
    const file = path.join(config.DIR_SKY_LOCAL, 'config.jsonc')
    await writeFile(file, JSON.stringify({ agent: { name: 'Review', role: 'Editor' } }))
    const denied = await Promise.all([
      failure(() => host.create(pressRelations)),
      failure(() => host.list()),
      failure(() => host.control(key, 'start')),
      failure(() => host.control(key, 'stop')),
      failure(() => host.keepRunning()),
      failure(() => host.remove(key, 'sample', async () => {})),
      failure(() => host.assignmentPort(key)),
      failure(() => host.portrait(key)),
    ])
    await writeFile(file, '{}')
    denied.push(await failure(() => host.create(pressRelations)))
    assert({
      given: 'an identity added after startup, an existing registration and a later gap in settings',
      should: 'deny every management operation before creating directories or starting jobs',
      actual: [
        denied.every((message) => message.includes('Only the owner')),
        await readdir(path.dirname(config.agentRoots(key).DIR_BASE)),
        operations.length,
      ],
      expected: [true, [key], 1],
    })
  } finally {
    await close()
  }
})

test('deletion verifies the registration, workspace and a confirmed VM stop before moving files', async () => {
  const { config, host, runtime, operations, close } = await fixture()
  try {
    const { key } = await host.create({ ...pressRelations, name: 'Atlas' })
    const { roots, port } = operations[0]!
    const registration = (await host.list()).agents[0]!.registration
    await mkdir(machines.stateDir(roots))
    const current = {
      name: vmName,
      state: 'running',
      port_mappings: [{ host: port + 1, guest: guestPort }],
      shared_folders: [
        { host: roots.DIR_BASE, guest: '/home/sky/Sky', mode: 'rw' },
        { host: roots.DIR_USER_DATA, guest: '/home/sky/Sky-Data', mode: 'rw' },
      ],
    }
    const calls: string[][] = []
    const running = createAgentsHost(config, {
      ...runtime,
      machine: () => ({
        inspect: async () => current,
        install: async () => {},
        command: async (args) => {
          calls.push(args)
          if (calls.length === 2) current.state = 'stopped'
          return ''
        },
      }),
    })
    const remove = (agent = key, version = registration) =>
      running.remove(agent, version, async (target) => {
        calls.push(['move', target.DIR_SKY_LOCAL])
      })
    const unsafe = await failure(() => remove())
    current.port_mappings[0]!.host = port
    const wrong = await failure(() => remove('../atlas'))
    const stale = await failure(() => remove(key, 'replaced'))
    const stillRunning = await failure(() => remove())
    await remove()
    await remove()
    assert({
      given: 'a mismatched VM, invalid key, stale confirmation, incomplete stop, then a running and stopped VM',
      should: 'stop only the verified VM and move its files only when stopped',
      actual: [!!unsafe, !!wrong, !!stale, !!stillRunning, calls],
      expected: [
        true,
        true,
        true,
        true,
        [
          ['stop', '--name', vmName],
          ['stop', '--name', vmName],
          ['move', roots.DIR_SKY_LOCAL],
          ['move', roots.DIR_SKY_LOCAL],
        ],
      ],
    })
    await rename(roots.DIR_USER_DATA, roots.DIR_USER_DATA + '-saved')
    await symlink(roots.DIR_BASE, roots.DIR_USER_DATA)
    assert({
      given: 'a symlink in place of the data directory',
      should: 'leave the linked directory alone',
      actual: [!!(await failure(() => remove())), calls.length],
      expected: [true, 4],
    })
  } finally {
    await close()
  }
})

test('Trash waits for the VM disks even after SmolVM forgets the worker', { timeout: 15_000 }, async () => {
  const { host, config, runtime, key, close } = await runningAgent()
  try {
    const roots = config.agentRoots(key)
    const registration = (await host.list()).agents[0]!.registration
    const folder = path.join(machines.stateDir(roots), 'cache/vms/sample')
    const trash = path.join(config.DIR_SKY_LOCAL, 'trash')
    await mkdir(folder, { recursive: true })
    await writeFile(path.join(folder, 'storage.raw'), '')
    await host.control(key, 'stop')
    const missing = createAgentsHost(config, runtime)
    let moves = 0
    const remove = (owner: typeof host) =>
      owner.remove(key, registration, async (target) => {
        moves++
        await trashAgent(target, trash)
      })
    const disk = await open(path.join(folder, 'overlay.raw'), 'w')
    try {
      const stopped = await failure(() => remove(host))
      const forgotten = await failure(() => remove(missing))
      assert({
        given: 'one open disk, a stopped record with no PID and then no machine record at all',
        should: 'identify the holder and leave sharing and all three folders alone',
        actual: [
          [stopped, forgotten].every((error) => error.includes('Atlas') && error.includes('Process ' + process.pid)),
          moves,
          (await host.list()).agents[0]?.registration,
        ],
        expected: [true, 0, registration],
      })
    } finally {
      await disk.close()
    }
    const scan = spyOn(executables, 'runExecutable').mockResolvedValue({
      success: false,
      code: 1,
      stdout: '',
      stderr: '',
    })
    try {
      const unverified = await failure(() => remove(missing))
      assert({
        given: 'a disk scan that cannot even see the open directory',
        should: 'explain how to retry without moving any files',
        actual: [unverified.includes('lsof'), moves],
        expected: [true, 0],
      })
    } finally {
      scan.mockRestore()
    }
    await remove(missing)
    const moved = path.join(trash, 'Sky agent - ' + key)
    assert({
      given: 'a retry once the worker releases the last open disk',
      should: 'move the complete agent into one recoverable Trash folder',
      actual: [moves, (await readdir(moved)).sort(), (await host.list()).agents.length],
      expected: [1, ['Data', 'Notebook', 'Runtime'], 0],
    })
  } finally {
    await close()
  }
})

test('agent portraits come only from the host registration', async () => {
  const { host, config, close } = await fixture()
  try {
    const { key } = await host.create({ ...pressRelations, name: 'Atlas' })
    const other = await host.create({ ...pressRelations, name: 'Studio' })
    const roots = config.agentRoots(key)
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    )
    const photo = path.join(roots.DIR_SKY_LOCAL, 'portrait.png')
    await writeFile(path.join(roots.DIR_USER_DATA, 'portrait.png'), image)
    const before = await host.portrait(key)
    await writeFile(photo, 'not an image')
    const invalid = await host.portrait(key)
    await writeFile(photo, image)
    await symlink(photo, path.join(config.agentRoots(other.key).DIR_SKY_LOCAL, 'portrait.png'))
    const report = await host.list()
    assert({
      given: 'a guest file, invalid bytes, a local portrait and another registration with a symlink',
      should: 'serve only the registered PNG without following links or accepting paths',
      actual: [
        before,
        invalid,
        (await host.portrait(key))?.equals(image),
        await host.portrait(other.key),
        await host.portrait('../atlas'),
        report.agents.filter((a) => a.portraitVersion !== undefined).map((a) => a.key),
      ],
      expected: [null, null, true, null, null, [key]],
    })
    const initial = report.agents.find((a) => a.key === key)!
    const photoEdit = {
      action: 'identity' as const,
      registration: initial.registration,
      name: initial.name,
      role: initial.role,
      revision: 0,
    }
    const moved: string[] = []
    const trash = async (file: string) => {
      const target = path.join(roots.DIR_SKY_LOCAL, 'trash-' + moved.length)
      await rename(file, target)
      moved.push(target)
      return target
    }
    const duplicate = await failure(() => host.workspace.edit(key, { ...photoEdit, name: 'Studio' }, trash))
    const error = await failure(() => host.workspace.edit(key, { ...photoEdit, photo: 'not-a-photo' }, trash))
    const unchanged = (await host.portrait(key))?.equals(image)
    await host.workspace.edit(key, { ...photoEdit, photo: null }, trash)
    const hidden = await host.portrait(key)
    await host.workspace.edit(key, { ...photoEdit, revision: 1, photo: image.toString('base64') }, trash)
    assert({
      given: 'an invalid upload followed by removal and a new photo',
      should: 'keep the first photo recoverable and display the new one',
      actual: [
        duplicate.includes('already uses'),
        !!error,
        unchanged,
        hidden,
        moved.length,
        (await readFile(moved[0])).equals(image),
        (await host.portrait(key))?.equals(image),
      ],
      expected: [true, true, true, null, 1, true, true],
    })
  } finally {
    await close()
  }
})

test('agent creation never adopts existing files or follows a linked folder', async () => {
  const { config, host, operations, close } = await fixture()
  try {
    const roots = config.agentRoots('studio')
    await mkdir(roots.DIR_BASE, { recursive: true })
    const note = path.join(roots.DIR_BASE, 'a.md')
    await writeFile(note, 'Keep this')
    const occupied = await failure(() => host.create({ ...pressRelations, name: 'Studio' }))
    const data = config.agentRoots('desk').DIR_USER_DATA
    await mkdir(path.dirname(path.dirname(data)), { recursive: true })
    await symlink(roots.DIR_BASE, path.dirname(data))
    const linked = await failure(() => host.create({ ...pressRelations, name: 'Desk' }))
    const escape = await failure(() => host.control('../studio', 'start'))
    assert({
      given: 'an existing notebook, a linked data parent and an invalid control request',
      should: 'leave all existing data alone and launch no jobs',
      actual: [
        !!occupied,
        !!linked,
        !!escape,
        operations.length,
        await readFile(note, 'utf8'),
        await readdir(roots.DIR_BASE),
      ],
      expected: [true, true, true, 0, 'Keep this', ['a.md']],
    })
  } finally {
    await close()
  }
})

test('provisioning resumes the local image, opens chat before Chromium and checks saved mappings', async () => {
  const { host, runtime, operations, close } = await fixture()
  try {
    await host.create({ ...pressRelations, name: 'Atlas' }, { portrait: true })
    const op = operations[0]!
    const { DIR_BASE, DIR_USER_DATA } = op.roots
    const commands: string[][] = [],
      steps: string[] = []
    const identities: Operation['agent'][] = []
    const shared_folders = [
      { host: DIR_BASE, guest: '/home/sky/Sky', mode: 'rw' },
      { host: DIR_USER_DATA, guest: '/home/sky/Sky-Data', mode: 'rw' },
    ]
    let current: MachineInfo | undefined
    let interrupt = true
    const vm = {
      inspect: async () => current,
      command: async (args: string[]) => {
        commands.push(args)
        if (args[0] === 'start')
          current = {
            name: vmName,
            state: 'running',
            shared_folders,
            port_mappings: [{ host: op.port, guest: guestPort }],
          }
        return ''
      },
      install: async (step: string, _timezone: string, agent?: Operation['agent']) => {
        steps.push(step)
        if (step === 'identity' && agent) identities.push(agent)
        if (step === 'workspace' && interrupt) {
          interrupt = false
          throw new Error('Setup interrupted')
        }
      },
    }
    const runner = {
      ...runtime,
      machine: () => vm,
      start: async (_binary: string, _roots: machines.Roots, registration: string) => {
        if (!registration || registration !== op.registration) throw new Error('Missing network binding')
        await vm.command(['start', '--mediated-egress'])
      },
      skyImage: async () => {
        steps.push('cache')
        return '/cache/sky.smolmachine'
      },
      health: async () => {
        steps.push('healthy')
        return 'running' as const
      },
      launch: async (task: string) => {
        steps.push(task)
        if (task === 'browser') throw new Error('Browser unavailable')
      },
    }
    const problem = await failure(() => provision(op, runner))
    const retry = { ...op, portrait: false }
    await provision(retry, runner)
    const updated = { ...op.agent, role: 'Research' }
    await provision({ ...retry, agent: updated }, runner)
    await writeJson(browserFile(op.roots), 'ready')
    await provision(retry, runner)
    const create = commands[0]!
    shared_folders.push({ host: '/unexpected', guest: '/extra', mode: 'rw' })
    const unsafe = await failure(() => provision(op, runner))
    assert({
      given: 'an interrupted setup, failed background launch, later starts and an unexpected third share',
      should: 'use one local image and photo, retry only unfinished setup and refuse the altered machine',
      actual: [
        problem.includes('interrupted'),
        steps,
        identities,
        commands.map((c) => c[0]),
        create.filter((_, i) => create[i - 1] === '--volume'),
        create.includes('--block-private'),
        create.includes('--no-workspace'),
        create.includes('--ssh-agent'),
        create.includes('--image'),
        create[create.indexOf('--from') + 1],
        unsafe.includes('folders have changed'),
      ],
      expected: [
        true,
        [
          'portrait',
          'cache',
          'workspace',
          'workspace',
          'identity',
          'service',
          'healthy',
          'browser',
          'identity',
          'healthy',
          'browser',
          'identity',
          'healthy',
        ],
        [op.agent, updated, op.agent],
        ['create', 'start', 'exec'],
        [DIR_BASE + ':/home/sky/Sky:rw', DIR_USER_DATA + ':/home/sky/Sky-Data:rw'],
        true,
        true,
        false,
        false,
        '/cache/sky.smolmachine',
        true,
      ],
    })
  } finally {
    await close()
  }
})

test('old install checkpoints keep the original disk and defer only missing browser work', async () => {
  const { host, runtime, operations, close } = await fixture()
  try {
    const results: string[][] = []
    for (const installed of [0, 1, 2, 3, 4]) {
      await host.create({ ...pressRelations, name: 'Atlas ' + installed })
      const op = operations.at(-1)!
      const { roots, port } = op
      await writeJson(installFile(roots), installed)
      const steps: string[] = []
      const vm = {
        inspect: async () => ({
          name: vmName,
          state: 'running',
          port_mappings: [{ host: port, guest: guestPort }],
          shared_folders: [
            { host: roots.DIR_BASE, guest: '/home/sky/Sky', mode: 'rw' },
            { host: roots.DIR_USER_DATA, guest: '/home/sky/Sky-Data', mode: 'rw' },
          ],
        }),
        command: async (args: string[]) => {
          steps.push(args[0])
          return ''
        },
        install: async (step: string) => {
          steps.push(step)
        },
      }
      const runner = {
        ...runtime,
        machine: () => vm,
        start: async () => {
          throw new Error('An already running guest must keep its binding')
        },
        skyImage: async () => {
          throw new Error('Existing guest must not require the cache')
        },
        health: async () => 'running' as const,
        launch: async (task: string) => {
          steps.push(task)
        },
      }
      await provision(op, runner)
      results.push(steps)
    }
    assert({
      given: 'each checkpoint saved by the previous installer',
      should: 'keep completed work, including a previously installed browser and supervised service',
      actual: results,
      expected: [
        ['system', 'sky', 'identity', 'service', 'exec', 'browser'],
        ['sky', 'identity', 'service', 'exec', 'browser'],
        ['identity', 'service', 'exec', 'browser'],
        ['identity', 'service', 'exec'],
        ['identity'],
      ],
    })
  } finally {
    await close()
  }
})

/** An agent that was set up and started, with a VM that can go down in every way SmolVM tells apart. */
async function runningAgent(diagnoseRecovery?: DiagnoseRecovery) {
  const base = await fixture()
  const { key } = await base.host.create({ ...pressRelations, name: 'Atlas' })
  const roots = base.config.agentRoots(key)
  const vm: Partial<MachineInfo> = {}
  const job = {
    id: 'test',
    owner: 1,
    status: 'complete' as JobRecord<void>['status'],
    input: {} as Operation,
    error: '',
  }
  const starts: number[] = []
  const world = { now: 0, startFails: false, hangs: false, reboot: '' }
  const up = () => Object.assign(vm, { state: 'running', pid: 7 })
  const host = createAgentsHost(base.config, {
    ...base.runtime,
    diagnoseRecovery,
    lifecycle: () => ({
      status: async () => job,
      start: async (input: Operation) => {
        Object.assign(job, { input, status: world.startFails ? 'failed' : 'complete', error: 'The disk is full.' })
        if (input.action === 'start') starts.push(world.now)
        if (input.action === 'stop') Object.assign(vm, { state: 'stopped', pid: null })
        else if (!world.startFails) up()
        return job
      },
      wait: async () => {},
    }),
    machine: () => ({
      inspect: async () =>
        ({
          name: vmName,
          port_mappings: [{ host: base.operations[0].port, guest: guestPort }],
          shared_folders: [
            { guest: '/home/sky/Sky', host: roots.DIR_BASE, mode: 'rw' },
            { guest: '/home/sky/Sky-Data', host: roots.DIR_USER_DATA, mode: 'rw' },
          ],
          ...vm,
        }) as MachineInfo,
      command: async (args: string[]) =>
        args[0] === 'exec' && args[args.indexOf('--user') + 1] === 'sky' ? world.reboot : '',
      install: async () => {},
    }),
    health: async () => (vm.state === 'running' && !world.hangs ? 'running' : null),
  })
  await host.control(key, 'start')
  starts.length = 0
  return {
    ...base,
    host,
    key,
    vm,
    job,
    starts,
    world,
    /** What SmolVM reports after a crash, and after the Mac shut down. */
    crash: () => Object.assign(vm, { state: 'stopped', pid: 7 }),
    check: async (minute: number) => {
      world.now = minute
      await host.keepRunning(minute * 60_000 + 1_000_000_000)
    },
    shown: async () => {
      const agent = (await host.list()).agents.find((a) => a.key === key)!
      return [agent.status, agent.message, !!agent.restarted]
    },
  }
}

test('An owner restart belongs to the confirmed profile and keeps automatic recovery enabled', async () => {
  const { host, key, job, vm, world, starts, crash, check, close } = await runningAgent()
  try {
    Object.assign(vm, { cpus: 2, memory_mib: 4096, storage_gb: 24, overlay_gb: 8 })
    const { registration } = (await host.list()).agents[0]!
    const version = { registration, revision: 1 }
    const restart = () => host.control(key, 'restart', version)
    await host.workspace.edit(
      key,
      { registration, revision: 0, action: 'resources', plan: plans.Developer },
      async () => {
        throw new Error('No files to remove')
      },
    )
    const stale = await failure(() => host.control(key, 'restart', { registration, revision: 0 }))
    const replaced = await failure(() => host.control(key, 'restart', { ...version, registration: 'other' }))
    vm.credentials = [{ name: 'sample' }]
    const blocked = await failure(restart)
    delete vm.credentials
    job.status = 'running'
    const busy = await failure(restart)
    job.status = 'complete'
    vm.state = 'stopped'
    const stopped = await failure(restart)
    assert({
      given: 'an older profile, a replacement agent, direct credentials, ongoing setup or a stopped VM',
      should: 'reject the restart before queuing any work',
      actual: [!!stale, !!replaced, !!blocked, !!busy, !!stopped, job.input.action],
      expected: [true, true, true, true, true, 'start'],
    })
    vm.state = 'running'
    world.hangs = true
    const unresponsive = (await host.list()).agents[0]!
    await restart()
    world.hangs = false
    const input = job.input
    job.status = 'running'
    const during = (await host.list()).agents[0]!
    const repeated = await failure(restart)
    job.status = 'failed'
    const failed = (await host.list()).agents[0]!
    job.status = 'complete'
    crash()
    await check(1)
    assert({
      given: 'an unresponsive guest, a repeat click, a worker failure while reachable and a later crash after success',
      should: 'queue the saved size once, report progress and errors and recover a crashed VM',
      actual: [
        unresponsive.unresponsive,
        input.action,
        input.registration,
        input.resources,
        during.status,
        !!repeated,
        failed.status,
        failed.restartError,
        starts,
      ],
      expected: [
        true,
        'restart',
        registration,
        plans.Developer.machine,
        'restarting',
        true,
        'running',
        'The disk is full.',
        [1],
      ],
    })
  } finally {
    await close()
  }
})

test('The owner supervisor reaches its own harness and rechecks the VM after diagnosis', async () => {
  for (const stop of [false, true]) {
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const restored = Promise.withResolvers<void>()
    let sessions = 0
    let reconnects = 0
    const { host, world, key, vm, close } = await runningAgent(async (_, inspect) => {
      const evidence = await inspect()
      if (!evidence.shared || evidence.inferenceSocket) throw new Error('Unexpected probe')
      sessions++
      started.resolve()
      await resume.promise
      return 'reconnect'
    })
    Object.assign(host, {
      inference: {
        prepareChat: async () => {},
        settings: async () => ({ enabled: true, connected: true, usage: { requests: 0 } }),
        repair: () => {
          reconnects++
          restored.resolve()
        },
      },
    })
    world.reboot = JSON.stringify({
      version: 'a'.repeat(64),
      localService: false,
      codexSocket: false,
      inferenceSocket: false,
    })
    const report: MaintenanceReport = {
      agent: key,
      protocol: 1,
      items: [
        {
          id: 'b'.repeat(64),
          at: 1,
          state: 'checking',
          component: 'heartbeat',
          attempts: 3,
          signals: ['connection'],
          repair: { phase: 'failed', at: 2 },
        },
      ],
    }
    const check = (n: number) => host.keepRunning(1_000_000_000 + n * 60_000, async () => report)
    try {
      vm.port_mappings = []
      await check(0)
      const wrongMachine = sessions
      delete vm.port_mappings
      await check(1)
      await Promise.race([started.promise, delay(1500)])
      await check(2)
      const message = (await host.list()).agents[0]?.maintenance?.[0]?.message
      if (stop) await host.control(key, 'stop')
      resume.resolve()
      await Promise.race([restored.promise, delay(stop ? 100 : 1500)])
      await delay(30)
      await check(3)
      assert({
        given: stop
          ? 'the owner stops the agent during diagnosis'
          : 'a failed guest harness and a stale socket on the verified VM',
        should:
          'keep the registration available, avoid overlapping investigations and act only on the original running VM',
        actual: [wrongMachine, sessions, message?.includes('own Pi connection'), reconnects],
        expected: [0, 1, true, stop ? 0 : 1],
      })
    } finally {
      resume.resolve()
      await close()
    }
  }
})

test('The host reads maintenance from the registered VM and clears notices when the owner stops it', async () => {
  const { close, host, key, operations, vm, starts } = await runningAgent()
  try {
    const reads: unknown[] = []
    const check = (minute: number) =>
      host.keepRunning(1_000_000_000 + minute * 60_000, async (port, agent) => {
        reads.push([port, agent])
        return {
          agent,
          protocol: 1,
          items: [
            { id: 'a'.repeat(64), at: 1, state: 'decision', component: 'day-start', attempts: 4, workId: 'repair' },
          ],
        }
      })
    vm.port_mappings = []
    await check(0)
    await check(10)
    const items = async () => (await host.list()).agents[0]?.maintenance ?? []
    const unverified = await items()
    delete vm.port_mappings
    await check(11)
    await check(11)
    const profile = await items()
    await host.control(key, 'stop')
    const stopped = await items()
    await check(20)
    assert({
      given: 'a changed port mapping, its restoration, repeated polls and a deliberate stop',
      should: 'report the setup issue, read once from the verified VM, link the repair, then stay quiet',
      actual: [
        unverified[0]?.message.includes('could not verify'),
        reads,
        profile[0]?.workId,
        profile[0]?.state,
        stopped,
        await items(),
        starts,
      ],
      expected: [true, [[operations[0].port, key]], 'repair', 'decision', [], [], []],
    })
  } finally {
    await close()
  }
})

test('Proposal polling shares the verified mapping and a failed exchange cannot report a service outage', async () => {
  const { close, host, key, vm, operations } = await runningAgent()
  try {
    const polls: unknown[] = []
    const check = (minute: number, supported = true) =>
      host.keepRunning(
        1_000_000_000 + minute * 60_000,
        async (_port, agent) => (supported ? { protocol: 1, agent, items: [] } : undefined),
        async (agent) => {
          polls.push([agent.port, agent.key, agent.registration])
          throw new Error('Proposals unavailable')
        },
      )
    const registration = (await host.list()).agents[0].registration
    vm.port_mappings = []
    await check(0)
    delete vm.port_mappings
    await check(1, false)
    await check(2)
    await check(2)
    await check(12)
    const expected = [operations[0].port, key, registration]
    assert({
      given: 'a mismatched VM, an old guest and repeated requests after a guest upgrade',
      should: 'use only confirmed registrations, share the polling interval and keep maintenance healthy',
      actual: [polls, (await host.list()).agents[0]?.maintenance ?? []],
      expected: [[expected, expected], []],
    })
  } finally {
    await close()
  }
})

test('Sky starts a VM again that went down by itself, and never one that somebody stopped', async () => {
  const results: Record<string, unknown> = {}
  const cases: Record<string, (agent: Awaited<ReturnType<typeof runningAgent>>) => unknown> = {
    'a crash or a restart of the Mac': ({ crash }) => crash(),
    'a VM that is running': () => {},
    'a VM that hangs': ({ world }) => void (world.hangs = true),
    'a crash beside agents that can’t be read': async ({ config, crash }) => {
      crash()
      for (const key of ['aaa', 'zzz']) {
        await mkdir(config.agentRoots(key).DIR_SKY_LOCAL)
        await writeFile(path.join(config.agentRoots(key).DIR_SKY_LOCAL, 'agent.json'), '{}')
      }
    },
    'a crash during an operation': ({ job, crash }) => {
      crash()
      job.status = 'running'
    },
    'Stop agent in Sky': ({ host, key }) => host.control(key, 'stop'),
    'a crash while stopping': async ({ host, key, crash }) => {
      await host.control(key, 'stop')
      crash()
    },
    'a stop in a terminal': ({ vm }) => Object.assign(vm, { state: 'stopped', pid: null }),
    'a VM that never started': ({ vm }) => Object.assign(vm, { state: 'created', pid: null }),
    'an owner’s start that failed': async ({ host, key, world, crash }) => {
      crash()
      world.startFails = true
      await host.control(key, 'start')
    },
    'a crash with a direct credential': ({ vm, crash }) => {
      crash()
      vm.credentials = [{ name: 'anthropic' }]
    },
  }
  for (const [name, happen] of Object.entries(cases)) {
    const agent = await runningAgent()
    try {
      await happen(agent)
      agent.starts.length = 0
      await agent.check(1)
      results[name] = [agent.starts.length, ...(await agent.shown())]
    } finally {
      await agent.close()
    }
  }
  assert({
    given: 'a VM that went down in different ways',
    should: 'start it only if it went down by itself, and say what happened',
    actual: results,
    expected: {
      'a crash or a restart of the Mac': [1, 'running', 'Sky is running', true],
      'a VM that is running': [0, 'running', 'Sky is running', false],
      'a VM that hangs': [
        0,
        'failed',
        'The VM is running but Sky did not answer. Restart the agent to try again.',
        false,
      ],
      'a crash beside agents that can’t be read': [1, 'running', 'Sky is running', true],
      'a crash during an operation': [0, 'starting', 'Preparing the virtual machine', false],
      'Stop agent in Sky': [0, 'stopped', 'The notebook is saved. Start this agent to reopen it.', false],
      'a crash while stopping': [0, 'stopped', 'The notebook is saved. Start this agent to reopen it.', false],
      'a stop in a terminal': [0, 'stopped', 'The notebook is saved. Start this agent to reopen it.', false],
      'a VM that never started': [0, 'stopped', 'The notebook is saved. Start this agent to reopen it.', false],
      'an owner’s start that failed': [0, 'failed', 'Setup failed. The disk is full.', false],
      'a crash with a direct credential': [0, 'failed', 'The VM went down, and Sky can’t start it yet.', false],
    },
  })
})

test('A VM that keeps going down is started twice within an hour and then left to the owner', async () => {
  const agent = await runningAgent()
  const { crash, check, shown, starts, host, key, config, world } = agent
  try {
    const waiting = 'The VM went down. Sky starts it again within five minutes.'
    const gaveUp = 'The VM went down, and two restarts within an hour didn’t bring it back for good.'
    const states: unknown[] = []
    crash()
    await check(0)
    crash()
    await check(1)
    states.push(await shown())
    await check(5)
    crash()
    await check(6)
    states.push(await shown())
    await check(600)
    const first = [...starts]

    // The owner starts it. Later crashes are far apart, and one start in between fails.
    await host.control(key, 'start')
    starts.length = 0
    for (const minute of [700, 800, 900]) {
      crash()
      await check(minute)
    }
    world.startFails = true
    crash()
    await check(1000)
    states.push(await shown())
    await check(1004)
    await check(1005)
    await check(1010)
    states.push(await shown())
    const events = await recent(config.agentRoots(key).DIR_SKY_LOCAL)
    assert({
      given: 'crashes shortly after each other, and later ones far apart',
      should: 'wait between restarts, give up on the third within an hour until the owner starts it, and log each one',
      actual: [first, starts, states, events.map((event) => event.detail).filter((text) => text.includes('VM'))],
      expected: [
        [0, 5],
        [700, 800, 900, 1000, 1005],
        [
          ['stopped', waiting, false],
          ['failed', gaveUp, false],
          ['stopped', waiting, false],
          ['failed', gaveUp + ' The disk is full.', false],
        ],
        [
          'Two restarts within an hour didn’t bring the VM back for good. Sky left it stopped.',
          ...Array(5).fill('The VM went down. Sky started it again.'),
          'Two restarts within an hour didn’t bring the VM back for good. Sky left it stopped.',
          ...Array(2).fill('The VM went down. Sky started it again.'),
        ],
      ],
    })
  } finally {
    await agent.close()
  }
})

test('A failed guest can request one VM restart through its existing lifecycle', async () => {
  const agent = await runningAgent()
  const { world, check, starts, vm, job, host, key } = agent
  try {
    const boot = '11111111-1111-4111-8111-111111111111'
    world.reboot = boot
    await check(0)
    world.hangs = true
    vm.credentials = [{ name: 'example' }]
    await check(1)
    vm.credentials = []
    world.reboot = 'do something else'
    await check(2)
    world.reboot = boot
    await check(3)
    const requested = job.input.recoverBoot
    await check(12)
    await host.control(key, 'stop')
    await check(20)
    assert({
      given: 'a healthy VM, a direct credential, invalid output, a valid boot request, a repeat and an owner stop',
      should: 'queue only the valid request made as the guest user and leave a stopped VM down',
      actual: [starts, requested, vm.state],
      expected: [[3], boot, 'stopped'],
    })
  } finally {
    await agent.close()
  }
})

test('VM recovery checks the guest again before shutdown and resumes through the normal mediated start', async () => {
  const { host, operations, runtime, close } = await fixture()
  try {
    await host.create({ ...pressRelations, name: 'Atlas' })
    const boot = '11111111-1111-4111-8111-111111111111'
    const op = { ...operations[0]!, recoverBoot: boot }
    const { roots, port } = op
    await writeJson(installFile(roots), 4)
    let state = 'running'
    let storage = 24
    let shutdown = true
    let answer = '22222222-2222-4222-8222-222222222222'
    let healthy = false
    const actions: string[] = []
    const runner = {
      ...runtime,
      machine: () => ({
        inspect: async () => ({
          name: vmName,
          state,
          cpus: 2,
          memory_mib: 4096,
          storage_gb: storage,
          overlay_gb: 8,
          port_mappings: [{ host: port, guest: guestPort }],
          shared_folders: [
            { host: roots.DIR_BASE, guest: '/home/sky/Sky', mode: 'rw' },
            { host: roots.DIR_USER_DATA, guest: '/home/sky/Sky-Data', mode: 'rw' },
          ],
        }),
        command: async (args: string[]) => {
          if (args[0] === 'exec') return answer
          actions.push(args[0] === 'update' ? args.join(' ') : args[0]!)
          if (args[0] === 'stop' && shutdown) state = 'stopped'
          return ''
        },
        install: async (step: string) => {
          actions.push(step)
        },
      }),
      start: async () => {
        actions.push('mediated start')
        state = 'running'
        healthy = true
      },
      launch: async () => {},
      skyImage: async () => {
        throw new Error('The existing disk must be preserved.')
      },
      health: async () => (healthy ? ('running' as const) : null),
    }
    await provision(op, runner)
    answer = boot
    healthy = true
    await provision(op, runner)
    healthy = false
    state = 'stopped'
    await provision(op, runner)
    const skipped = [...actions]
    state = 'running'
    await provision(op, runner)
    assert({
      given: 'a changed boot, a recovered service, a stopped VM, then the original idle guest request',
      should: 'honor only the last request and restore the existing VM with its mediated network',
      actual: [skipped, actions, state, healthy],
      expected: [[], ['stop', 'mediated start', 'identity'], 'running', true],
    })
    actions.length = 0
    const manual: Operation = { ...operations[0]!, action: 'restart', resources: plans.Developer.machine }
    storage = 64
    const shrink = await failure(() => provision(manual, runner))
    storage = 24
    state = 'stopped'
    const stopped = await failure(() => provision(manual, runner))
    state = 'running'
    shutdown = false
    const unverified = await failure(() => provision(manual, runner))
    assert({
      given: 'a disk that grew since confirmation, a terminal stop and an unsuccessful shutdown',
      should: 'only try to stop the last machine and never resize or start it',
      actual: [
        shrink.includes('only grow'),
        stopped.includes('no longer running'),
        unverified.includes('verify shutdown'),
        actions,
      ],
      expected: [true, true, true, ['stop']],
    })
    actions.length = 0
    shutdown = true
    await provision(manual, runner)
    assert({
      given: 'a healthy VM and an explicit owner restart with saved resources',
      should: 'stop, resize the existing VM and start with network mediation in one job',
      actual: [actions, state],
      expected: [
        [
          'stop',
          'update --name ' + vmName + ' --cpus 4 --mem 8192 --storage 48 --overlay 16',
          'mediated start',
          'identity',
        ],
        'running',
      ],
    })
  } finally {
    await close()
  }
})

test('A start works again after another program took the old process number of the VM', async () => {
  const { config, host, operations, runtime, close } = await fixture()
  try {
    const { key } = await host.create({ ...pressRelations, name: 'Atlas' })
    const roots = config.agentRoots(key)
    const folder = path.join(machines.stateDir(roots), 'machine')
    const file = path.join(machines.stateDir(roots), 'Library/Application Support/smolvm/server/smolvm.db')
    await Promise.all([folder, path.dirname(file)].map((dir) => mkdir(dir, { recursive: true })))
    await writeJson(installFile(roots), 4)
    await writeJson(browserFile(roots), 'ready')
    const start = (state: string, pid: number, run: () => Promise<void>) =>
      provision(operations[0], {
        ...runtime,
        machine: () => ({
          inspect: async () => ({
            name: vmName,
            state,
            pid,
            port_mappings: [{ host: operations[0].port, guest: guestPort }],
            shared_folders: [
              { host: roots.DIR_BASE, guest: '/home/sky/Sky', mode: 'rw' },
              { host: roots.DIR_USER_DATA, guest: '/home/sky/Sky-Data', mode: 'rw' },
            ],
          }),
          command: async ([name]) => (name === 'data-dir' ? folder + '\n' : ''),
          install: async () => {},
        }),
        health: async () => 'running',
        skyImage: async () => '',
        launch: async () => {},
        start: run,
      })
    // The layout of SmolVM 1.41. This test's own process stands in for the other program.
    const records = new Database(file, { create: true })
    records.run('CREATE TABLE vms (name TEXT PRIMARY KEY NOT NULL, data BLOB NOT NULL)')
    const seen: unknown[] = []
    for (const [state, pid] of [
      ['stopped', process.pid],
      ['unreachable', process.pid],
      ['stopped', 2 ** 30],
    ] as const) {
      const record = JSON.stringify({ state: 'running', pid, cpus: 2 })
      records.run('INSERT OR REPLACE INTO vms VALUES (?, CAST(? AS BLOB))', [vmName, record])
      await writeFile(path.join(folder, 'agent.pid'), pid + '\n1')
      await start(state, pid, async () => {
        const [row] = records.query<{ data: string }, []>('SELECT CAST(data AS TEXT) data FROM vms').all()
        const { state: written, pid: number, cpus } = JSON.parse(row.data)
        seen.push([written, number === pid, cpus, (await readdir(folder)).length])
      })
    }
    records.close()
    await rm(path.dirname(file), { recursive: true })
    await start('stopped', process.pid, async () => void seen.push('started without the records'))
    assert({
      given: 'a VM whose number is taken, one whose process still lives, one whose number is free, and missing records',
      should: 'write down that the VM is stopped only before a start that SmolVM would refuse, and always start it',
      actual: seen,
      expected: [
        ['stopped', true, 2, 0],
        ['running', true, 2, 1],
        ['running', true, 2, 1],
        'started without the records',
      ],
    })
  } finally {
    await close()
  }
})

test('provisioning invokes onHealthy and host proactively connects shared inference once a VM becomes healthy', async () => {
  const { config, runtime, operations, close } = await fixture()
  const healthyHooks: string[] = []
  const preparedChats: [string, boolean][] = []
  const healthyOps: string[] = []
  let finishBoot: (() => void) | undefined
  const bootComplete = new Promise<void>((resolve) => {
    finishBoot = resolve
  })
  const host = createAgentsHost(
    config,
    {
      ...runtime,
      lifecycle: () => ({
        status: async () => null,
        start: async (input: Operation) => {
          operations.push(input)
          return { status: 'running' as const, id: 'boot-' + operations.length, input, owner: 1 }
        },
        wait: async () => bootComplete,
      }),
      onHealthy: (key) => {
        healthyHooks.push(key)
      },
    },
    async () => true,
  ) as ReturnType<typeof createAgentsHost> & {
    inference?: { prepareChat: (key: string, sending: boolean) => Promise<void> }
  }
  host.inference = {
    prepareChat: async (key, sending) => {
      preparedChats.push([key, sending])
    },
  }
  try {
    const { key } = await host.create({ ...pressRelations, name: 'Atlas' })
    const op = operations[0]!
    const { roots, port } = op
    await writeJson(installFile(roots), 4)
    await writeJson(browserFile(roots), 'ready')
    await provision(op, {
      ...runtime,
      machine: () => ({
        inspect: async () => ({
          name: vmName,
          state: 'running',
          port_mappings: [{ host: port, guest: guestPort }],
          shared_folders: [
            { host: roots.DIR_BASE, guest: '/home/sky/Sky', mode: 'rw' },
            { host: roots.DIR_USER_DATA, guest: '/home/sky/Sky-Data', mode: 'rw' },
          ],
        }),
        command: async () => '',
        install: async () => {},
      }),
      health: async () => 'running',
      skyImage: async () => '',
      launch: async () => {},
      start: async () => {},
      onHealthy: (operation) => {
        healthyOps.push(operation.agent.name)
      },
    })
    const beforeBootResolves = [healthyHooks.length, preparedChats.length]
    finishBoot!()
    await delay(20)
    await host.control(key, 'stop')
    await delay(20)
    assert({
      given: 'a provisioning run confirming guest /health and a host waiting on the lifecycle job',
      should:
        'invoke provision onHealthy immediately and proactively connect host shared inference only on start, not stop',
      actual: [healthyOps, beforeBootResolves, healthyHooks, preparedChats],
      expected: [['Atlas'], [0, 0], [key], [[key, false]]],
    })
  } finally {
    await close()
  }
})

test('SmolVM CLI smoke check verifies create, inspect, guest.sh install args, health handoff, and tampered-mount rejection', async () => {
  const { host, operations, close } = await fixture()
  const shimDir = await realpath(await mkdtemp(path.join(tmpdir(), 'sky-smolvm-shim-')))
  try {
    await host.create({ ...pressRelations, name: 'Atlas' })
    const op = operations[0]!
    const stateFile = path.join(shimDir, 'vm-state.json')
    const logFile = path.join(shimDir, 'invocations.jsonl')
    const shim = path.join(shimDir, 'smolvm')
    const script = `#!/usr/bin/env bun
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs'
const args = process.argv.slice(2)
const statePath = ${JSON.stringify(stateFile)}
const logPath = ${JSON.stringify(logFile)}
const stateIdx = args.indexOf('--state-dir')
const sub = args.slice(stateIdx >= 0 ? stateIdx + 2 : 0)
appendFileSync(logPath, JSON.stringify({ stateDir: stateIdx >= 0 ? args[stateIdx + 1] : null, sub }) + '\\n')
if (sub[0] !== 'machine') process.exit(1)
const action = sub[1]
if (action === 'ls') {
  console.log(existsSync(statePath) ? readFileSync(statePath, 'utf8') : '[]')
} else if (action === 'create') {
  const volumes = []
  const ports = []
  for (let i = 2; i < sub.length; i++) {
    if (sub[i] === '--volume') {
      const [h, g, m] = sub[++i].split(':')
      volumes.push({ host: h, guest: g, mode: m })
    } else if (sub[i] === '--port') {
      const [h, g] = sub[++i].split(':')
      ports.push({ host: Number(h), guest: Number(g) })
    }
  }
  const machine = {
    name: ${JSON.stringify(vmName)},
    state: 'created',
    cpus: 2,
    memory_mib: 2048,
    storage_gb: 20,
    overlay_gb: 10,
    port_mappings: ports,
    shared_folders: volumes,
  }
  writeFileSync(statePath, JSON.stringify([machine]))
} else if (action === 'start') {
  const list = JSON.parse(readFileSync(statePath, 'utf8'))
  list[0].state = 'running'
  writeFileSync(statePath, JSON.stringify(list))
} else if (action === 'exec') {
  // Accept guest.sh installs and sky-boot detach invocations cleanly.
} else {
  process.exit(1)
}
`
    await writeFile(shim, script, { mode: 0o755 })
    await chmod(shim, 0o755)

    let healthyAgent = ''
    await provision(op, {
      findSmolvm: async () => shim,
      machine: machines.machine,
      skyImage: async () => '/mock/sky.smolmachine',
      start: async (binary, roots) => {
        await machines.machine(binary, roots).command(['start', '--name', vmName])
      },
      health: async () => 'running',
      launch: async () => {},
      onHealthy: (operation) => {
        healthyAgent = operation.agent.name
      },
    })

    const entries = (await readFile(logFile, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { stateDir: string; sub: string[] })
    const createCall = entries.find((entry) => entry.sub[1] === 'create')!
    const identityCall = entries.find((entry) => entry.sub[1] === 'exec' && entry.sub.includes('identity'))!
    const identityPayload = JSON.parse(identityCall.sub.at(-1)!) as { name: string; role: string }
    const marker = JSON.parse(await readFile(installFile(op.roots), 'utf8')) as number

    // Tamper the reported shared_folders in shim state and confirm checkMachine fails closed.
    const tampered = JSON.parse(await readFile(stateFile, 'utf8')) as MachineInfo[]
    tampered[0]!.shared_folders.push({ host: '/tmp/unauthorized', guest: '/mnt/extra', mode: 'rw' })
    await writeFile(stateFile, JSON.stringify(tampered))
    const tamperedError = await failure(() =>
      provision(op, {
        findSmolvm: async () => shim,
        machine: machines.machine,
        skyImage: async () => '/mock/sky.smolmachine',
        start: async () => {},
        health: async () => 'running',
        launch: async () => {},
      }),
    )

    assert({
      given: 'a deterministic SmolVM CLI shim running through machines.machine and provision',
      should:
        'pass isolated mount/port/block-private flags, execute guest.sh with identity JSON, reach marker 4 + onHealthy, and reject tampered mounts',
      actual: [
        createCall.stateDir === machines.stateDir(op.roots),
        createCall.sub.includes('--block-private'),
        createCall.sub.includes('--no-workspace'),
        createCall.sub.includes(`${op.port}:${guestPort}`),
        identityCall.sub.some((arg) => arg.includes('/usr/local/bin/sky-boot') || arg.includes('umask')),
        identityPayload.name,
        identityPayload.role,
        marker,
        healthyAgent,
        tamperedError.includes('workspace folders have changed'),
      ],
      expected: [true, true, true, true, true, 'Atlas', pressRelations.role, 4, 'Atlas', true],
    })
  } finally {
    await rm(shimDir, { recursive: true, force: true })
    await close()
  }
})

test('The owner can grant and revoke Codex without granting general shared inference', async () => {
  const { host, operations, config, runtime, close } = await fixture()
  const binary = spyOn(machines, 'findSmolvm').mockResolvedValue('/mock/smolvm')
  const connect = spyOn(channel, 'connect').mockImplementation(async (_binary, _roots, _usage, stop) => ({
    ready: () => true,
    busy: () => false,
    stop,
  }))
  try {
    const credentials = {
      harness: 'codex' as const,
      codexModel: 'default-gpt-6.2-sol',
      models: { enabled: false, dailyRequests: 1 },
    }
    const invalid = await failure(() =>
      host.create(pressRelations, { ...credentials, codexModel: 'default-gemini-4-neon' }),
    )
    const { key } = await host.create(pressRelations, credentials)
    const file = path.join(config.agentRoots(key).DIR_BASE, 'test.jsonc')
    await installIdentity(operations[0]!.agent, file)
    const seeded = readSkyConfigFile(file)!.parsed
    const registration = (await host.list()).agents[0]!.registration
    const reopened = createAgentsHost(config, runtime)
    const manager = createAgentInference({ ...reopened, assignmentPort: async () => 12345 }, config, () => () => {})
    Object.assign(reopened, { inference: manager })
    await manager.prepareChat(key, true)
    const reserve = connect.mock.calls[0]![2]
    const granted = await reserve('codex', 'gpt-6.2-sol', false)
    const exhausted = await reserve('codex', 'gpt-6.2-sol', false)
    const api = await reserve('openai', 'gpt-6.2-sol', false)
    const change = { action: 'harness' as const, harness: 'pi' as const, registration, revision: 0 }
    const trash = async () => {
      throw new Error('Unexpected photo update')
    }
    await reopened.workspace.edit(key, change, trash)
    const revoked = await reserve('codex', 'gpt-6.2-sol', false)
    const stale = await failure(() => reopened.workspace.edit(key, { ...change, harness: 'codex' }, trash))
    setConfigValues([{ path: ['ai', 'taskAssignments', 'agent-codex'], value: undefined }], file)
    await reopened.control(key, 'start')
    await installIdentity(operations[1]!.agent, file)
    const updated = readSkyConfigFile(file)!.parsed
    assert({
      given: 'creation with a Codex preset, restart, guest reset, owner revocation and stale re-enable',
      should: 'isolate connections, keep the supervisor independent and honor revocation on the old channel',
      actual: [
        !!invalid,
        seeded.agent?.harness,
        seeded.ai?.taskAssignments?.['agent-codex'],
        seeded.ai?.roles?.reasoning,
        connect.mock.calls.map((args) => args[5]),
        granted,
        exhausted,
        api,
        revoked,
        !!stale,
        updated.agent?.harness,
        updated.ai?.taskAssignments?.['agent-codex'],
      ],
      expected: [
        true,
        'codex',
        { kind: 'preset', value: credentials.codexModel },
        undefined,
        [true],
        true,
        { denied: 'daily-requests', limit: 1 },
        false,
        false,
        true,
        'pi',
        undefined,
      ],
    })
  } finally {
    binary.mockRestore()
    connect.mockRestore()
    await close()
  }
})
