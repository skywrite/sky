import { stat } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

export interface LocalAssetRoots {
  notebookDir?: string
  userDataDir?: string
  homeDir?: string
}

/** Resolve an absolute, `~/`, or notebook/user-data-relative local file path if it exists as a regular file. */
export async function resolveLocalFile(rawPath: string, roots: LocalAssetRoots): Promise<string | null> {
  const home = roots.homeDir ?? os.homedir()
  const expanded = rawPath.startsWith('~/') ? path.join(home, rawPath.slice(2)) : rawPath
  const candidates = path.isAbsolute(expanded)
    ? [expanded]
    : [
        ...(roots.notebookDir ? [path.resolve(roots.notebookDir, expanded)] : []),
        ...(roots.userDataDir ? [path.resolve(roots.userDataDir, expanded)] : []),
        path.resolve(home, expanded),
      ]
  for (const candidate of candidates) {
    const info = await stat(candidate).catch(() => null)
    if (info?.isFile()) return candidate
  }
  return null
}
