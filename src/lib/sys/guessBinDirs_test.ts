import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { promisify } from 'node:util'
import { assert, test } from '#test'
import { hasExecutable, resolveExecutablePath } from './executable.ts'
import { guessBinDirs } from './guessBinDirs.ts'

const unix = { home: '/home/example', codeDir: '/opt/sky', directoryExists: () => true }

test('guessBinDirs preserves explicit runtime selections without guessing a version', () => {
  const node = '/home/example/.nvm/versions/node/v20/bin'
  const python = '/home/example/.pyenv/shims'
  const managers = { NVM_DIR: '/home/example/.nvm', PYENV_ROOT: '/home/example/.pyenv' }
  const inherited = guessBinDirs({
    ...unix,
    platform: 'darwin',
    env: { ...managers, PATH: [node, python, '/usr/bin', '/usr/bin/', '', '.', 'relative'].join(':') },
  })
  const service = guessBinDirs({ ...unix, platform: 'darwin', env: managers })
  assert({
    given: 'a shell with selected runtimes and a service that only knows where the managers live',
    should: 'keep explicit selections first and never add nvm versions or pyenv shims on its own',
    actual: [
      inherited.slice(0, 4),
      inherited.filter((dir) => dir.startsWith('/usr/bin')),
      service.filter((dir) => dir.includes('.nvm') || dir.includes('.pyenv')),
      service.filter((dir) => dir.includes('homebrew') || dir.includes('pnpm')),
    ],
    expected: [
      [node, python, '/usr/bin', '/opt/sky/bin'],
      ['/usr/bin'],
      [],
      ['/home/example/Library/pnpm', '/opt/homebrew/bin', '/opt/homebrew/sbin'],
    ],
  })
})

test('guessBinDirs includes Linux package managers and configured tool directories only when present', () => {
  const installed = [
    '/home/example/.local/bin',
    '/opt/bun/bin',
    '/opt/rust/bin',
    '/opt/go-tools',
    '/opt/go/bin',
    '/opt/extra/bin',
    '/opt/pipx',
    '/home/example/.dotnet/tools',
    '/opt/gems/bin',
    '/opt/npm/bin',
    '/opt/pnpm',
    '/home/linuxbrew/.linuxbrew/bin',
    '/snap/bin',
  ]
  const paths = guessBinDirs({
    ...unix,
    platform: 'linux',
    env: {
      BUN_INSTALL: '/opt/bun',
      CARGO_HOME: '/opt/rust',
      GOBIN: '/opt/go-tools',
      GOPATH: '/opt/go:/opt/extra',
      PIPX_BIN_DIR: '/opt/pipx',
      GEM_HOME: '/opt/gems',
      NPM_CONFIG_PREFIX: '/opt/npm',
      PNPM_HOME: '/opt/pnpm',
    },
    directoryExists: (dir) => installed.includes(dir) || dir.startsWith('/opt/homebrew'),
  })
  assert({
    given: 'Linux with custom install prefixes and a missing Sky bin directory',
    should: 'include only installed directories for this platform',
    actual: paths,
    expected: installed,
  })
})

test('Windows search respects drive letters, case, spaces, PATH order and PATHEXT', async () => {
  const installed = [
    'D:\\Tools',
    'C:\\Sky App\\bin',
    'C:\\Example\\.cargo\\bin',
    'C:\\Example\\go\\bin',
    'D:\\Roaming\\npm',
    'D:\\Local\\pnpm',
    'C:\\Example\\scoop\\shims',
    'D:\\Choco\\bin',
    'D:\\Local\\Microsoft\\WindowsApps',
    'C:\\Windows\\System32',
  ]
  const paths = guessBinDirs({
    platform: 'win32',
    home: 'C:\\Example',
    codeDir: 'C:\\Sky App',
    env: {
      Path: '"D:\\Tools";d:/tools/;C:\\Sky App\\bin',
      AppData: 'D:\\Roaming',
      LocalAppData: 'D:\\Local',
      ChocolateyInstall: 'D:\\Choco',
    },
    directoryExists: (dir) => installed.some((item) => item.toLowerCase() === win32.resolve(dir).toLowerCase()),
  })
  const options = {
    platform: 'win32' as const,
    env: { Path: paths.join(';'), PATHEXT: '.CMD;.EXE' },
    executable: async (file: string) =>
      ['D:\\Tools\\tool.EXE', 'C:\\Sky App\\bin\\tool.CMD', 'C:\\Sky App\\bin\\sky.CMD'].includes(file),
  }
  assert({
    given: 'a duplicate path and executables with different extensions',
    should: 'check each directory in order and accept explicit extensions',
    actual: [paths, await resolveExecutablePath('tool', options), await resolveExecutablePath('sky.CMD', options)],
    expected: [installed, 'D:\\Tools\\tool.EXE', 'C:\\Sky App\\bin\\sky.CMD'],
  })
})

test('a service can run user tools and Sky with a minimal PATH', { ignore: process.platform === 'win32' }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'sky-bin-'))
  try {
    const local = join(home, '.local', 'bin')
    const code = join(home, 'Sky Checkout')
    const bin = join(code, 'bin')
    await mkdir(local, { recursive: true })
    await mkdir(bin, { recursive: true })
    await writeFile(join(bin, 'sky'), '#!/bin/sh\necho ready\n', { mode: 0o700 })
    await writeFile(join(local, 'device-location'), `#!/bin/sh\necho '{"latitude":48.85837,"longitude":2.294481}'\n`, {
      mode: 0o700,
    })
    await writeFile(join(local, 'plain'), 'text', { mode: 0o600 })
    const script = `
      import { configureBinPath } from './lib/sys/guessBinDirs.ts'
      import { resolveExecutablePath, runExecutable } from './lib/sys/executable.ts'
      import { fetchDeviceLocation } from './lib/location/fetchDeviceLocation.ts'
      const initial = process.env.PATH
      process.env.SKY_PRESERVE_PATH = '1'
      configureBinPath()
      if (process.env.PATH !== initial) throw new Error('Upgrade rehearsal PATH was changed')
      delete process.env.SKY_PRESERVE_PATH
      configureBinPath()
      const sky = await runExecutable('sky')
      const restricted = await runExecutable('sky', [], { env: { PATH: process.env.HOME } })
      const file = await resolveExecutablePath('sky')
      console.log(JSON.stringify([await fetchDeviceLocation(), sky.stdout.trim(), file, restricted.success]))
    `
    const { stdout } = await promisify(execFile)(process.execPath, ['--no-env-file', '-e', script], {
      cwd: join(import.meta.dirname, '../..'),
      env: { HOME: home, SKY_CODE_DIR: code, PATH: '/usr/bin:/bin' },
      timeout: 10000,
    })
    assert({
      given: 'a background launch with only system paths and tools installed under a temporary home',
      should: 'find the helper and Sky, keep explicit child paths isolated, and reject non-executables',
      actual: [
        JSON.parse(stdout),
        await hasExecutable(join(bin, 'sky')),
        await hasExecutable(local),
        await resolveExecutablePath(join(local, 'plain')),
        await resolveExecutablePath('missing; echo unsafe'),
      ],
      expected: [
        [{ latitude: 48.85837, longitude: 2.294481 }, 'ready', join(bin, 'sky'), false],
        true,
        false,
        null,
        null,
      ],
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
