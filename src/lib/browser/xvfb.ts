import { spawn, type ChildProcess } from 'node:child_process'
import { access } from 'node:fs/promises'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'

export interface VirtualDisplay {
  /** X11 display identifier (e.g. `:99`), or undefined when running natively on macOS or headless fallback. */
  display: string | undefined
  /** True when this process spawned Xvfb and owns tearing it down on close(). */
  managed: boolean
  /** Cleanly terminate a managed Xvfb process (no-op for reused displays or non-Linux hosts). */
  close(): Promise<void>
}

export interface VirtualDisplayOptions {
  /** Preferred starting display number when allocating a new Xvfb screen (default 99). */
  startDisplay?: number
  /** Virtual screen geometry (default `1440x900x24`). */
  screen?: string
  /** Override platform check in tests. */
  platform?: NodeJS.Platform
  /** Override DISPLAY env check in tests. */
  currentDisplay?: string
  /** Startup wait timeout in ms (default 3500). */
  timeoutMs?: number
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

export async function findXvfbBinary(): Promise<string | null> {
  const candidates = ['/usr/bin/Xvfb', '/usr/local/bin/Xvfb']
  for (const candidate of candidates) {
    if (await pathExists(candidate)) return candidate
  }
  const pathEnv = process.env.PATH ?? ''
  for (const dir of pathEnv.split(':').filter(Boolean)) {
    const full = `${dir}/Xvfb`
    if (await pathExists(full)) return full
  }
  return null
}

/** Pick the first X11 display number >= startDisplay with neither a lock file nor a unix socket. */
export async function findFreeDisplayNumber(
  startDisplay = 99,
  existsCheck: (filePath: string) => Promise<boolean> = pathExists,
): Promise<number> {
  for (let n = startDisplay; n < startDisplay + 100; n++) {
    const lock = `/tmp/.X${n}-lock`
    const sock = `/tmp/.X11-unix/X${n}`
    if (!(await existsCheck(lock)) && !(await existsCheck(sock))) {
      return n
    }
  }
  throw new Error('Could not find an available X11 display number for Xvfb.')
}

async function waitForX11Socket(displayNum: number, child: ChildProcess, timeoutMs: number): Promise<boolean> {
  const sock = `/tmp/.X11-unix/X${displayNum}`
  const deadline = Date.now() + timeoutMs
  let exited = false
  child.once('exit', () => {
    exited = true
  })
  while (!exited && Date.now() < deadline) {
    if (await pathExists(sock)) return true
    await delay(50)
  }
  return !exited && (await pathExists(sock))
}

/**
 * Ensure an X11 virtual framebuffer (`Xvfb`) is available on Linux so Chromium can run headed
 * (`headless: false`) inside headless agent VMs without triggering headless-browser bot walls.
 *
 * - On macOS / Windows: no-op (`managed: false`).
 * - On Linux with an already-live `DISPLAY` (e.g. supervisord `:99`): reuses it (`managed: false`).
 * - On Linux without a display: spawns a dedicated `Xvfb :<n>` and shuts it down on `close()`.
 * - If `Xvfb` is not installed: returns `{ display: undefined }` so callers can fall back to headless.
 */
export async function ensureVirtualDisplay(options: VirtualDisplayOptions = {}): Promise<VirtualDisplay> {
  const platform = options.platform ?? process.platform
  const noop: VirtualDisplay = {
    display: options.currentDisplay ?? process.env.DISPLAY,
    managed: false,
    close: async () => {},
  }
  if (platform !== 'linux') return noop

  const existing = (options.currentDisplay ?? process.env.DISPLAY ?? '').trim()
  if (existing) {
    const match = existing.match(/^:(\d+)/)
    if (!match || (await pathExists(`/tmp/.X11-unix/X${match[1]}`))) {
      return { display: existing, managed: false, close: async () => {} }
    }
  }

  const binary = await findXvfbBinary()
  if (!binary) {
    return { display: undefined, managed: false, close: async () => {} }
  }

  const displayNum = await findFreeDisplayNumber(options.startDisplay ?? 99)
  const display = `:${displayNum}`
  const screen = options.screen ?? '1440x900x24'
  const child = spawn(binary, [display, '-screen', '0', screen, '-nolisten', 'tcp', '-ac'], {
    stdio: 'ignore',
    detached: false,
  })
  child.unref()

  const ready = await waitForX11Socket(displayNum, child, options.timeoutMs ?? 3500)
  if (!ready) {
    child.kill('SIGTERM')
    return { display: undefined, managed: false, close: async () => {} }
  }

  let closed = false
  return {
    display,
    managed: true,
    async close() {
      if (closed) return
      closed = true
      if (child.exitCode !== null || child.killed) return
      child.kill('SIGTERM')
      await Promise.race([
        new Promise<void>((resolve) => child.once('exit', () => resolve())),
        delay(1000).then(() => {
          if (child.exitCode === null) child.kill('SIGKILL')
        }),
      ])
    },
  }
}

/**
 * Decide whether Playwright Chromium should launch headless:
 * - On Linux with an active virtual display (`Xvfb`), prefer headed (`false`) inside the framebuffer.
 * - On Linux without a display, fall back to headless (`true`).
 * - On macOS, honor the caller's preference (defaulting to `false`).
 */
export function resolveBrowserHeadless(
  requestedHeadless: boolean | undefined,
  display: string | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === 'linux') {
    if (display) return false
    return true
  }
  return requestedHeadless ?? false
}
