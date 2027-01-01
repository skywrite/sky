import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { runExecutable } from '#lib/sys/mod.ts'

export type RevealPlatform = 'darwin' | 'win32' | 'linux'

export interface RevealCommand {
  command: string
  args: string[]
  fallback?: { command: string; args: string[] }
}

/** Human-readable OS-specific label for revealing a file in the system file manager. */
export function revealLabelFor(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return 'Show in Finder'
  if (platform === 'win32') return 'Show in Explorer'
  return 'Show in Files'
}

/** Build the native OS command to highlight `absolutePath` in its containing folder. */
export function revealCommandFor(absolutePath: string, platform: NodeJS.Platform = process.platform): RevealCommand {
  if (platform === 'darwin') {
    return { command: 'open', args: ['-R', absolutePath] }
  }
  if (platform === 'win32') {
    const winPath = absolutePath.replaceAll('/', '\\')
    return { command: 'explorer.exe', args: [`/select,${winPath}`] }
  }
  // dbus-send splits array:string values on `,`, so commas in file:// URIs must be percent-encoded.
  const uri = pathToFileURL(absolutePath).href.replaceAll(',', '%2C')
  return {
    command: 'dbus-send',
    args: [
      '--session',
      '--dest=org.freedesktop.FileManager1',
      '--type=method_call',
      '/org/freedesktop/FileManager1',
      'org.freedesktop.FileManager1.ShowItems',
      `array:string:${uri}`,
      'string:',
    ],
    fallback: { command: 'xdg-open', args: [path.dirname(absolutePath)] },
  }
}

/**
 * Reveal an already-validated local file in the host OS file manager.
 * Callers must check path containment and local-only request policy before invoking.
 */
export async function showInFileManager(
  absolutePath: string,
  options: {
    platform?: NodeJS.Platform
    exec?: typeof runExecutable
  } = {},
): Promise<{ ok: true; label: string } | { ok: false; message: string }> {
  const platform = options.platform ?? process.platform
  const exec = options.exec ?? runExecutable
  const label = revealLabelFor(platform)
  const spec = revealCommandFor(absolutePath, platform)

  const primary = await exec(spec.command, spec.args).catch((err) => ({
    success: false,
    code: 1,
    stdout: '',
    stderr: err instanceof Error ? err.message : String(err),
  }))

  // On Windows, `explorer.exe /select,...` commonly exits with code 1 even when the window opens.
  if (primary.success || (platform === 'win32' && !primary.stderr.trim())) {
    return { ok: true, label }
  }

  if (spec.fallback) {
    const second = await exec(spec.fallback.command, spec.fallback.args).catch((err) => ({
      success: false,
      code: 1,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
    }))
    if (second.success) return { ok: true, label }
    return {
      ok: false,
      message: second.stderr.trim() || primary.stderr.trim() || `Could not open ${label}.`,
    }
  }

  return { ok: false, message: primary.stderr.trim() || `Could not open ${label}.` }
}
