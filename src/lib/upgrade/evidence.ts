import { gitText } from './git.ts'

// Keep a record of every changed path, including very large generated timing
// tables and test fixtures. A rename across this boundary must still show the
// complete addition or removal on the production side.
const summaries = ['**/*_test.ts', '.github/test-timings/*.json']

export async function sourceDiff(code: string, from: string, to: string) {
  const args = ['diff', '--no-ext-diff', '--no-textconv', '--no-color']
  const [patch, manifest] = await Promise.all([
    gitText(
      code,
      ...args,
      '--find-renames',
      '--unified=5',
      from,
      to,
      '--',
      '.',
      ...summaries.map((p) => ':(exclude,glob)' + p),
    ),
    gitText(code, ...args, '--no-renames', '--name-status', from, to, '--', ...summaries.map((p) => ':(glob)' + p)),
  ])
  return manifest ? patch + '\nTest and generated timing paths (status only)\n' + manifest : patch
}

export async function sourceTree(code: string, sha: string) {
  const tree = await gitText(code, 'ls-tree', '-r', sha)
  const paths = new Set<string>()
  let imports = ''
  for (const line of tree.split('\n')) {
    // Only regular committed blobs, never links, submodules or working files.
    if (!line.startsWith('100644 blob ') && !line.startsWith('100755 blob ')) continue
    const name = line.split('\t')[1]
    if (/^(?:src|packages|extensions)\/[\w/.-]+\.[cm]?[jt]sx?$/.test(name) && !name.endsWith('_test.ts'))
      paths.add(name)
    if (name === 'src/package.json') {
      const json = await gitText(code, 'show', sha + ':' + name)
      const map = JSON.parse(json).imports
      if (map) imports = JSON.stringify(map)
    }
  }
  return { paths, imports }
}

/** Offer actual paths with the requested suffix (e.g. after a subpath
 * import) and neighbours of a guessed filename. Only the reviewer can
 * identify the intended reader. A similarity match is never a substitution. */
export function readerOptions(name: string, files: Set<string>) {
  const parts = name.split('/')
  const sameDir = name.slice(0, name.lastIndexOf('/') + 1)
  const candidates: string[] = []
  for (const file of files) {
    if ((sameDir && file.startsWith(sameDir)) || file.endsWith('/' + parts.at(-1))) candidates.push(file)
  }
  const score = (file: string) => {
    const path = file.split('/')
    let suffix = 0
    while (suffix < parts.length && path.at(-1 - suffix) === parts.at(-1 - suffix)) suffix++
    return suffix * 10 + (file.slice(0, file.lastIndexOf('/') + 1) === sameDir ? 5 : 0)
  }
  return candidates.sort((a, b) => score(b) - score(a)).slice(0, 16)
}
