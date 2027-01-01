import { assert, test } from '#test'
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
