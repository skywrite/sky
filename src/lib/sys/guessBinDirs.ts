import { statSync } from 'node:fs'
import * as path from 'node:path'
import { DIR_CODE_SRC, DIR_HOME } from '#config'

function isDirectory(dir: string) {
  try {
    return statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false
  } catch {
    return false
  }
}

/** Keep the caller's search order, then fill in paths a service without a shell profile may be missing. */
export function guessBinDirs({
  platform = process.platform,
  env = process.env,
  home = DIR_HOME,
  codeDir = path.dirname(DIR_CODE_SRC),
  directoryExists = isDirectory,
}: {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  home?: string
  codeDir?: string
  directoryExists?: (dir: string) => boolean
} = {}): string[] {
  const windows = platform === 'win32'
  const { delimiter, dirname, isAbsolute, join, resolve } = windows ? path.win32 : path.posix
  const vars = windows ? Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v])) : env
  const paths: string[] = []
  const seen = new Set<string>()
  function add(root: string | undefined, ...parts: string[]) {
    if (!root || !isAbsolute(root) || root.includes(delimiter)) return
    const dir = parts.length ? join(root, ...parts) : root
    const id = windows ? resolve(dir).toLowerCase() : resolve(dir)
    if (seen.has(id)) return
    seen.add(id)
    if (directoryExists(dir)) paths.push(dir)
  }

  // nvm puts the selected Node version's bin directory on PATH. pyenv adds shims that can
  // select Python from the working directory's .python-version. Honor both when inherited.
  // Never scan ~/.nvm/versions or inject ~/.pyenv/shims. A service starts in Sky's checkout
  // without the user's shell selections, so guessing can silently switch Node or Python.
  for (const dir of (vars.PATH ?? '').split(delimiter)) add(windows ? dir.replace(/^"(.+)"$/, '$1') : dir)

  add(codeDir, 'bin')
  if (vars.SKY_BUN) add(dirname(vars.SKY_BUN))
  add(home, '.local', 'bin')
  add(home, 'bin')
  add(home, '.bin')
  add(vars.BUN_INSTALL || join(home, '.bun'), 'bin')
  add(vars.CARGO_HOME || join(home, '.cargo'), 'bin')
  add(vars.GOBIN)
  for (const dir of (vars.GOPATH || join(home, 'go')).split(delimiter)) add(dir, 'bin')
  add(vars.PIPX_BIN_DIR)
  add(home, '.dotnet', 'tools')
  add(vars.GEM_HOME, 'bin')
  const npm = vars.NPM_CONFIG_PREFIX || vars.npm_config_prefix
  if (windows) {
    const local = vars.LOCALAPPDATA || join(home, 'AppData', 'Local')
    const roaming = vars.APPDATA || join(home, 'AppData', 'Roaming')
    const system = vars.SYSTEMROOT || vars.WINDIR || 'C:\\Windows'
    const programs = vars.PROGRAMFILES || 'C:\\Program Files'
    add(npm || join(roaming, 'npm'))
    add(vars.PNPM_HOME || join(local, 'pnpm'))
    add(vars.SCOOP || join(home, 'scoop'), 'shims')
    add(vars.CHOCOLATEYINSTALL || join(vars.PROGRAMDATA || 'C:\\ProgramData', 'chocolatey'), 'bin')
    add(local, 'Microsoft', 'WindowsApps')
    add(local, 'Microsoft', 'WinGet', 'Links')
    add(programs, 'Git', 'cmd')
    add(programs, 'nodejs')
    add(programs, 'dotnet')
    add(programs, 'Go', 'bin')
    add(system, 'System32')
    add(system)
    add(system, 'System32', 'WindowsPowerShell', 'v1.0')
  } else {
    add(npm || join(home, '.npm-global'), 'bin')
    const data = platform === 'darwin' ? join(home, 'Library') : vars.XDG_DATA_HOME || join(home, '.local', 'share')
    add(vars.PNPM_HOME || join(data, 'pnpm'))
    if (platform === 'darwin') {
      add('/opt/homebrew/bin')
      add('/opt/homebrew/sbin')
      add('/opt/local/bin')
      add('/opt/local/sbin')
    } else if (platform === 'linux') {
      add('/home/linuxbrew/.linuxbrew/bin')
      add('/home/linuxbrew/.linuxbrew/sbin')
      add('/snap/bin')
    }
    for (const dir of ['/usr/local/bin', '/usr/local/sbin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']) add(dir)
  }
  return paths
}

/** Only the CLI and service opt in. Importing a library must leave the host's PATH alone. */
export function configureBinPath() {
  if (process.env.SKY_PRESERVE_PATH !== '1') process.env.PATH = guessBinDirs().join(path.delimiter)
}
