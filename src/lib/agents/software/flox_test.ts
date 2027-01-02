import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hash } from '#lib/jobs/files.ts'
import { assert, test } from '#test'
import { captureTools, installTools, restoreTools, toolInventory } from './flox.ts'
import { installRequest, packageSource, toolsDue, type Entry } from './policy.ts'
import { entry, type Result } from './state.ts'

const systems = ['aarch64-linux', 'x86_64-linux']
function locked(revision = 'a') {
  return {
    'lockfile-version': 1,
    manifest: {
      install: { ffmpeg: { flake: 'github:NixOS/nixpkgs/nixos-26.11#ffmpeg' } },
      options: { systems },
    },
    packages: systems.map((system) => ({
      install_id: 'ffmpeg',
      system,
      version: '7.1',
      'locked-url': 'github:NixOS/nixpkgs/' + revision.repeat(40) + '?narHash=sha256-example',
      'locked-flake-attr-path': 'legacyPackages.' + system + '.ffmpeg',
    })),
  }
}

test('Portable tools are the default and Ubuntu remains available for explicit system installs and old reviews', () => {
  const request = (pkg: string, source?: string) => installRequest.safeParse({ packages: [pkg], source }).success
  assert({
    given: 'ordinary tools, legacy requests, a previous review, custom sources and guest-provided Nix expressions',
    should: 'keep the sources separate and only allow bounded package identifiers',
    actual: [
      packageSource({ packages: ['ffmpeg', 'jq'] }),
      packageSource({ packages: ['nodejs_22'] }),
      packageSource({ packages: ['ffmpeg'], source: 'ubuntu' }),
      packageSource({ packages: ['g++'] }),
      packageSource({ packages: ['openssh-server'] }),
      entry('install', ['ffmpeg'], undefined).source,
      request('nodejs_22', 'flox'),
      request('nodejs_22', 'ubuntu'),
      request('ffmpeg', 'custom'),
      ['#ffmpeg', 'github:example/tool', 'foo.bar', './local', '--impure', 'ffmpeg;id', 'jq$HOME'].filter((pkg) =>
        request(pkg, 'flox'),
      ),
    ],
    expected: ['flox', 'flox', 'ubuntu', 'ubuntu', 'ubuntu', 'ubuntu', true, false, false, []],
  })
})

test('A Flox plan must lock every requested tool to the same revision and version on both systems', () => {
  const missing = locked()
  missing.packages.pop()
  const version = locked()
  version.packages[0].version = '7.2'
  const source = locked()
  source.manifest.install.ffmpeg.flake = 'github:example/tool#ffmpeg'
  const revision = locked()
  revision.packages[1] = locked('c').packages[1]
  const attribute = locked()
  attribute.packages[1]['locked-flake-attr-path'] += '.other'
  const valid = (plan: ReturnType<typeof locked>, names = ['ffmpeg']) => {
    try {
      return toolInventory(JSON.stringify(plan), names)
    } catch {
      return false
    }
  }
  assert({
    given:
      'a complete lock and locks with an absent package, missing platform, changed version, source, revision or attribute',
    should: 'expose one portable inventory item only for a complete matching pair',
    actual: [
      valid(locked()),
      valid(locked(), ['ffmpeg', 'jq']),
      [missing, version, source, revision, attribute].filter((plan) => valid(plan)),
    ],
    expected: [[{ name: 'ffmpeg', version: '7.1' }], false, []],
  })
})

test('An owner approves an exact Flox lock and the agent only publishes its own executable links', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sky-tools-test-'))
  try {
    const roots = { DIR_BASE: join(dir, 'base'), DIR_USER_DATA: join(dir, 'data'), DIR_SKY_LOCAL: dir }
    let active = ''
    let plan = JSON.stringify(locked())
    const calls: string[] = []
    const vm = {
      async command(args: string[]) {
        const user = args[args.indexOf('--user') + 1]
        const step = args.includes('sky-tools') ? args[args.indexOf('sky-tools') + 1] : 'link'
        calls.push(user + '/' + step)
        if (step === 'inspect') return active
        if (step === 'plan') return plan
        if (step === 'apply') active = plan
        return ''
      },
    }
    const run = async (approved?: Entry, maintenance = false) => {
      const event = maintenance ? entry('tools', []) : entry('install', ['ffmpeg'], 'flox')
      const result: Result = { entry: event }
      await installTools(
        vm,
        { roots, port: 9999, registration: 'atlas', entry: event, access: 'ask', approved },
        result,
        async () => {},
      )
      return result
    }
    const request = await run()
    plan = JSON.stringify(locked('b'))
    const changed = await run(request.entry)
    const before = calls.splice(0)
    const unapproved = await readdir(dir)
    const accepted = await run(changed.entry)
    const after = calls.splice(0)
    const snapshot = join(dir, 'software', 'flox', accepted.entry.lockDigest!)
    const manifest = await readFile(join(snapshot, 'manifest.toml'), 'utf8')
    plan = JSON.stringify(locked('c'))
    const repackaged = await run()
    plan = active
    const update = await run(undefined, true)
    assert({
      given: 'Ask, a different Nixpkgs commit with identical versions, a second approval and a maintenance run',
      should:
        'hold both plans until approved, reserve root for bootstrap and clean only after verifying the published lock',
      actual: [
        request.entry.status,
        changed.entry.status,
        unapproved,
        before.includes('sky-flox/apply'),
        accepted.entry.status,
        accepted.tools,
        after,
        manifest.includes('"ffmpeg".flake = "github:NixOS/nixpkgs/nixos-26.11#ffmpeg"'),
        (await readFile(join(snapshot, 'manifest.lock'), 'utf8')) === plan,
        repackaged.entry.status,
        update.entry.status,
        calls.at(-1),
      ],
      expected: [
        'review',
        'review',
        [],
        false,
        'complete',
        [{ name: 'ffmpeg', version: '7.1' }],
        ['root/migrate', 'sky-flox/inspect', 'sky-flox/plan', 'sky-flox/apply', 'sky-flox/inspect', 'sky/link'],
        true,
        true,
        'review',
        'complete',
        'sky-flox/clean',
      ],
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Beam replays the exact host-verified Flox lock, including the other CPU architecture', async () => {
  const local = await mkdtemp(join(tmpdir(), 'sky-flox-replay-'))
  try {
    const lock = JSON.stringify(locked())
    const digest = hash(lock)
    const dir = join(local, 'software', 'flox', digest)
    const manifest = [
      'schema-version = "1.19.0"',
      '[options]',
      'systems = ' + JSON.stringify(systems),
      '[install]',
      '"ffmpeg".flake = "github:NixOS/nixpkgs/nixos-26.11#ffmpeg"',
      '',
    ].join('\n')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'manifest.toml'), manifest)
    await writeFile(join(dir, 'manifest.lock'), lock)
    let active = lock
    const calls: string[] = []
    const vm = {
      command: async (args: string[]) => {
        if (args[0] === 'cp') {
          calls.push(args.includes(join(dir, 'manifest.lock')) ? 'copy lock' : 'wrong file')
          return ''
        }
        const step = args.includes('sky-tools') ? args[args.indexOf('sky-tools') + 1] : 'link'
        calls.push(args[args.indexOf('--user') + 1] + '/' + step)
        if (step === 'manifest') return manifest
        if (step === 'lock' || step === 'inspect') return active
        if (step === 'restore' && args.at(-1) !== manifest) throw new Error('wrong manifest')
        if (step === 'apply' && args.at(-1) !== digest) throw new Error('wrong digest')
        return ''
      },
    }
    const source = await captureTools(vm, local)
    const tools = await restoreTools(vm, dir, source.digest)
    const verified = calls.splice(0)
    const rejected = (p: Promise<unknown>) =>
      p.then(
        () => false,
        () => true,
      )
    active = JSON.stringify(locked('b'))
    const unknown = await rejected(captureTools(vm, local))
    const changed = await rejected(restoreTools(vm, dir, digest))
    const published = calls.includes('sky/link')
    calls.length = 0
    await writeFile(join(dir, 'manifest.lock'), active)
    const broken = await rejected(restoreTools(vm, dir, digest))
    await writeFile(join(dir, 'manifest.lock'), lock)
    await writeFile(join(dir, 'manifest.toml'), manifest + '[hook]\n')
    const edited = await rejected(restoreTools(vm, dir, digest))
    assert({
      given: 'a verified lock, a changed guest revision, a modified backup and a manifest with a hook',
      should:
        'never plan new versions, reject unverified inputs before contacting the destination and only link an exact replay',
      actual: [tools, verified, unknown, changed, published, broken, edited, calls],
      expected: [
        [{ name: 'ffmpeg', version: '7.1' }],
        [
          'sky-flox/lock',
          'sky-flox/manifest',
          'root/migrate',
          'sky-flox/inspect',
          'copy lock',
          'sky-flox/restore',
          'sky-flox/apply',
          'sky-flox/inspect',
          'sky-flox/manifest',
          'sky/link',
        ],
        true,
        true,
        false,
        true,
        true,
        [],
      ],
    })
  } finally {
    await rm(local, { recursive: true, force: true })
  }
})

test('Portable maintenance catches up on an older guest and honors the existing maintenance switch', () => {
  const day = 86400000
  const now = day * 10
  const settings = { install: 'ask' as const, maintenance: true }
  const report = { settings, history: [] }
  const failed = { ...entry('tools', []), at: now }
  assert({
    given: 'first use, disabled maintenance, a recent check, an interrupted migration and a pending review',
    should: 'run weekly, wait a day on failure and leave decisions with the owner',
    actual: [
      toolsDue(report, now),
      toolsDue({ ...report, settings: { ...settings, maintenance: false } }, now),
      toolsDue({ ...report, toolsChecked: now }, now + 6 * day),
      toolsDue({ ...report, toolsChecked: now }, now + 7 * day),
      toolsDue({ settings, history: [failed] }, now),
      toolsDue({ settings, history: [failed] }, now + day),
      toolsDue({ settings, history: [{ ...failed, status: 'review' }] }, now + 2 * day),
    ],
    expected: [true, false, false, true, false, true, false],
  })
})
