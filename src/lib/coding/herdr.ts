import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { readJson, writeJson } from '#lib/jobs/files.ts'
import { runCommand } from '#lib/sys/command.ts'
import {
  DesktopError,
  destination,
  harnesses,
  reviewDefaults,
  type CodingDesktop,
  type DesktopOptions,
} from './desktop.ts'
import { discussionArgs, reviewCommand } from './harness.ts'

// Herdr Desktop and the terminal multiplexer use different protocols. Only the desktop
// command sees the spaces the person chose. Never infer the target from focus or directory.
const windowState = z.object({
  spaces: z.array(
    z.object({
      id: z.string(),
      name: z.string().nullable(),
      machine: z.unknown(),
      tabs: z.array(z.object({ name: z.string().nullable(), terminals: z.array(z.object({ terminal: z.string() })) })),
    }),
  ),
})
const launched = z.object({ terminal: z.string().min(1) })

export async function installed(command: string) {
  const paths = command.startsWith('/')
    ? [command]
    : [
        join(homedir(), '.local/bin', command),
        ...['/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH ?? '').split(':')]
          .filter((p) => p.startsWith('/'))
          .map((p) => join(p, command)),
      ]
  for (const path of paths)
    if (
      await access(path, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return path
}

export function herdrDesktop(local: string, code: string, deps = { installed, run: runCommand }): CodingDesktop {
  const preferences = join(local, 'coding', 'destination.json')
  // A one-off launch still updates the last destination, independently of the defaults set in Settings.
  const defaultsFile = join(local, 'coding', 'review-defaults.json')
  const command = (name: (typeof harnesses)[number]) => reviewCommand(name, code, deps.installed)
  async function call(...args: string[]) {
    const app = await deps.installed('herdr-app')
    if (!app) throw new DesktopError('Install Herdr Desktop with its herdr-app command on this Mac, then retry.')
    const result = await deps.run(app, args, { timeout: 5000, maxBuffer: 2 * 1024 * 1024 })
    if (!result.success)
      throw new DesktopError(
        args[0] === 'ls'
          ? 'Open Herdr Desktop on this Mac and retry.'
          : 'Herdr didn’t confirm this action. Check the selected Space before trying again.',
      )
    if (!result.stdout.trim()) return null
    try {
      return JSON.parse(result.stdout)
    } catch {
      throw new DesktopError('Check the Herdr Desktop version and reopen this review.')
    }
  }
  async function spaces() {
    const parsed = windowState.safeParse(await call('ls'))
    if (!parsed.success) throw new DesktopError('Sky couldn’t read your Spaces. Check Herdr Desktop and try again.')
    return parsed.data.spaces.filter((s) => s.machine === null || s.machine === '')
  }
  async function focus(terminal: string) {
    await call('do', 'pane.focus', JSON.stringify({ terminal }))
    await deps.run('/usr/bin/open', ['-b', 'dev.herdr.app'], { timeout: 3000 })
  }
  async function options(): Promise<DesktopOptions> {
    const [list, preferred, defaults, available] = await Promise.all([
      spaces().catch((error: unknown) => {
        if (error instanceof DesktopError) return error
        throw error
      }),
      readJson(preferences).then((v) => destination.safeParse(v).data),
      readJson(defaultsFile).then((v) => reviewDefaults.safeParse(v).data),
      Promise.all(harnesses.map(async (name) => ((await command(name)) ? name : null))),
    ])
    return {
      spaces: list instanceof DesktopError ? [] : list.map(({ id, name }) => ({ id, name: name || 'Unnamed Space' })),
      spaceProblem: list instanceof DesktopError ? list.message : undefined,
      harnesses: available.filter((h) => h !== null),
      preferred,
      defaults,
    }
  }
  return {
    options,
    async saveDefaults(defaults) {
      const current = await options()
      if (defaults && !current.harnesses.includes(defaults.harness))
        throw new DesktopError('That coding harness is unavailable. Refresh and choose an installed harness.')
      if (defaults?.space && !current.spaces.some((s) => s.id === defaults.space))
        throw new DesktopError(
          current.spaceProblem ?? 'That local Space is no longer open. Refresh and choose another Space.',
        )
      await writeJson(defaultsFile, defaults)
      return { ...current, defaults: defaults ?? undefined }
    },
    async open(where, handoff, foreground) {
      const { space, harness } = destination.parse(where)
      const target = (await spaces()).find((s) => s.id === space)
      if (!target) throw new DesktopError('That local Space is no longer open. Refresh and choose another Space.')
      const argv = await command(harness)
      if (!argv) throw new DesktopError('That coding harness is unavailable. Refresh and choose an installed harness.')
      if (harness === 'codex' && handoff.discussion) argv.push(...discussionArgs(handoff.discussion, argv[0]))
      // The label includes a review reference, so an uncertain launch cannot silently open a second tab.
      if (target.tabs.some((t) => t.name === handoff.name))
        throw new DesktopError('A tab with this review name already exists. Check it in Herdr before opening another.')
      const result = launched.safeParse(
        await call(
          'do',
          'tab.new',
          JSON.stringify({
            space,
            folder: handoff.folder,
            name: handoff.name,
            argv,
            task: handoff.task,
            focus: foreground,
          }),
        ),
      )
      if (!result.success) throw new DesktopError('Check Herdr for the new tab. Sky couldn’t confirm its terminal ID.')
      if (foreground) await deps.run('/usr/bin/open', ['-b', 'dev.herdr.app'], { timeout: 3000 })
      await writeJson(preferences, where).catch(() => {})
      return { destination: where, terminal: result.data.terminal }
    },
    async focus(session) {
      const space = (await spaces()).find((s) => s.id === session.destination.space)
      if (!space?.tabs.some((tab) => tab.terminals.some((t) => t.terminal === session.terminal))) return false
      await focus(session.terminal)
      return true
    },
  }
}
