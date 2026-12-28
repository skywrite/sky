import * as path from 'node:path'
import { exists, readTextFile, walk } from '#shared/fs/mod.ts'
import type { StoreError } from '../Store/types.ts'
import Automation from './mod.ts'

export type AutomationFileEntry = { automation: Automation; path: string }

export type LoadAutomationDirResult = {
  byName: Map<string, AutomationFileEntry>
  errors: StoreError[]
}

/** A notebook directory invites a README; it is documentation, not a charter */
const NOT_CHARTERS = new Set(['readme'])

export function retiredProjectCommand(run: string): boolean {
  return ['workstreams:scan', 'workstreams:setup', 'workstreams:run'].includes(run)
}

/**
 * Read every charter in a directory.
 *
 * One unreadable charter never stops the others: its complaint lands in
 * `errors` keyed by path, for `automations:status` to show. A missing directory
 * is not an error — it just means nothing is declared yet.
 */
export async function loadAutomationDir(
  dir: string,
  additionalDirs: string[] = [],
  options: { includeRetired?: boolean } = {},
): Promise<LoadAutomationDirResult> {
  const byName = new Map<string, AutomationFileEntry>()
  const errors: StoreError[] = []
  const names = new Map<string, string>()
  const duplicates = new Set<string>()

  for (const root of new Set([dir, ...additionalDirs].map((directory) => path.resolve(directory)))) {
    if (!(await exists(root))) continue

    for await (const entry of walk(root, { exts: ['.md'], includeDirs: false })) {
      const name = path.basename(entry.path, path.extname(entry.path))
      if (NOT_CHARTERS.has(name.toLowerCase())) continue
      const previous = names.get(name)
      if (previous === entry.path) continue
      // Ignore obsolete project jobs before checking for duplicate names. A grouped charter can
      // still contain useful commands, including the agent heartbeat. Leave the source untouched.
      let automation: Automation | undefined
      try {
        automation = Automation.fromMarkdown(await readTextFile(entry.path), name)
        if (!options.includeRetired) {
          const active = automation.commands.filter(({ run }) => !retiredProjectCommand(run))
          if (!active.length) continue
          automation.commands.splice(0, automation.commands.length, ...active)
        }
      } catch (err) {
        errors.push({ path: entry.path, error: err instanceof Error ? err.message : String(err) })
        // An unreadable file still claims its name. A second job must not inherit its ledger.
      }
      if (previous) {
        if (!duplicates.has(name))
          errors.push({
            path: previous,
            error: `More than one automation is named ${name}. Rename or remove the duplicate before running it.`,
          })
        duplicates.add(name)
        byName.delete(name)
        errors.push({
          path: entry.path,
          error: `More than one automation is named ${name}. Rename or remove the duplicate before running it.`,
        })
        continue
      }
      names.set(name, entry.path)
      if (automation) byName.set(name, { automation, path: entry.path })
    }
  }

  return { byName, errors }
}

export default loadAutomationDir
