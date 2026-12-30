import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { mkdir, open, readdir } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { basename, join } from 'node:path'
import process from 'node:process'
import type { z } from 'zod'
import { hash } from '#lib/outbox/files.ts'
import type { HostedApp } from '#lib/views/apps.ts'
import { AppSlug } from '#lib/views/schema.ts'
import { appActivity } from './appActivity.ts'
import { type appManifest, readRegistration } from './appRegistry.ts'
import { appWakeFile, appWorkspaceKey } from './appWake.ts'

type Entry = {
  spec: z.infer<typeof appManifest>
  description: HostedApp
  child?: ChildProcess
  port?: number
  retry?: ReturnType<typeof setTimeout>
  failures: number
  pending?: string
}
const host = '127.0.0.1'

function allocatePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, host, () => {
      const address = server.address()
      server.close(() => {
        if (address && typeof address === 'object') resolve(address.port)
        else reject(new Error('Could not allocate a local port for the app.'))
      })
    })
  })
}

function listening(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = connect(port, host)
    function finish(ready: boolean) {
      socket.destroy()
      resolve(ready)
    }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.setTimeout(500, () => finish(false))
  })
}

// Only the managed guest's unprivileged service starts these processes. There is no remote registration API.
export function guestAppServers(
  local: string,
  onWake?: (signal: AbortSignal) => Promise<void>,
  options: { payments?: boolean; graceMs?: number; updatePending?: () => Promise<boolean> } = {},
) {
  const root = join(local, 'app-servers')
  const entries = new Map<string, Entry>()
  const activity = appActivity((slug) => {
    // Reread the manifest at release. Later builds and cancellations supersede a queued version.
    if (entries.get(slug)?.pending) void refresh().catch(() => {})
  }, options.graceMs)
  let watcher: FSWatcher | undefined
  let closed = false
  let scanning = Promise.resolve()
  let debounce: ReturnType<typeof setTimeout> | undefined
  const shutdown = new AbortController()
  let wakeTimer: ReturnType<typeof setTimeout> | undefined
  let delivering = false
  let changed = false

  function scheduleWake() {
    if (!onWake || closed) return
    changed = true
    if (delivering || wakeTimer) return
    wakeTimer = setTimeout(async () => {
      wakeTimer = undefined
      changed = false
      delivering = true
      // A failed handoff leaves the marker for the next Heartbeat or service start.
      try {
        await onWake(shutdown.signal)
      } catch {
        // Do not restart a failing worker in a tight loop.
      } finally {
        delivering = false
        if (changed) scheduleWake()
      }
    }, 100)
  }

  function stop(entry: Entry) {
    clearTimeout(entry.retry)
    const child = entry.child
    if (!child?.pid) return
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      child.kill()
    }
  }

  async function launch(entry: Entry) {
    const { slug } = entry.description
    const current = () => !closed && entries.get(slug) === entry
    if (!current()) return
    // Fence old frames on every replacement, including a crash or VM reboot with the same slug.
    entry.description.revision = hash(randomUUID())
    entry.description.server = 'starting'
    const cwd = join(root, slug)
    function failed() {
      if (!current()) return
      entry.child = undefined
      entry.port = undefined
      entry.description.server = 'offline'
      entry.retry = setTimeout(() => void launch(entry), Math.min(30_000, 1000 * 2 ** entry.failures++))
    }
    try {
      const port = await allocatePort()
      await mkdir(cwd, { recursive: true, mode: 0o700 })
      const key = appWorkspaceKey(entry.spec)
      const workspace = key && join(local, 'workspaces', key)
      if (workspace) await mkdir(workspace, { recursive: true, mode: 0o700 })
      const log = await open(join(cwd, 'server.log'), 'a', 0o600)
      try {
        if (!current()) return
        const argv = entry.spec.command
        // On Linux the kernel also stops the foreground process if this service is killed during an upgrade.
        const [command, ...args] =
          process.platform === 'linux' ? ['/usr/bin/setpriv', '--pdeathsig', 'TERM', '--', ...argv] : argv
        const { PATH, HOME, LANG, TZ, TMPDIR } = process.env
        const child = spawn(command, args, {
          cwd,
          detached: true,
          env: {
            PATH,
            HOME,
            LANG,
            TZ,
            TMPDIR,
            HOST: host,
            PORT: String(port),
            SKY_APP_SLUG: slug,
            ...(options.payments && { SKY_APP_PAYMENTS: import.meta.resolve('./payments.ts') }),
            ...(workspace && { SKY_APP_WORKSPACE: workspace, SKY_APP_WAKE: appWakeFile(local, slug, entry.spec) }),
          },
          stdio: ['ignore', log.fd, log.fd],
        })
        entry.child = child
        entry.port = port
        child.once('error', () => {})
        child.once('close', failed)
        child.unref()
      } finally {
        await log.close()
      }
    } catch {
      failed()
    }
  }

  function refresh() {
    scanning = scanning
      .catch(() => {})
      .then(async () => {
        if (closed) return
        const files = new Set(await readdir(root))
        for (const [slug, entry] of entries) {
          if (files.has(slug + '.json')) continue
          entries.delete(slug)
          stop(entry)
        }
        for (const file of files) {
          if (!file.endsWith('.json')) continue
          const slug = file.slice(0, -5)
          if (!AppSlug.safeParse(slug).success) continue
          const old = entries.get(slug)
          const registration = await readRegistration(local, slug).catch(() => undefined)
          // A partial edit must not bring down a working app.
          if (closed) return
          if (!registration || registration.revision === old?.description.serverRevision) {
            if (old) old.pending = undefined
            continue
          }
          // An explicit removal above still revokes access. A healthy release can keep serving its
          // existing files while a replacement waits. A dead process must be allowed to recover.
          if (old?.child && activity.active(slug)) {
            old.pending = registration.revision
            continue
          }
          const { spec, updatedAt: stamp } = registration
          const entry: Entry = {
            spec,
            failures: 0,
            description: {
              slug,
              title: spec.title,
              summary: spec.summary,
              workId: spec.workId,
              serverRevision: registration.revision,
              source: 'agent',
              kind: 'app',
              createdAt: old?.description.createdAt ?? stamp,
              updatedAt: stamp,
              revision: '',
              server: 'starting',
            },
          }
          entries.set(slug, entry)
          if (old) stop(old)
          await launch(entry)
          // Recover work after a boot or a registration being restored, even without another click.
          if (files.has(basename(appWakeFile(local, slug, spec)))) scheduleWake()
        }
      })
    return scanning
  }

  async function get(slug: string): Promise<HostedApp | undefined> {
    const entry = entries.get(slug)
    if (!entry) return
    const port = entry.port
    if (port) {
      const ready = await listening(port)
      if (entries.get(slug) !== entry || entry.port !== port) return
      if (ready) {
        entry.description.server = 'running'
        entry.failures = 0
      } else if (entry.description.server === 'running') entry.description.server = 'offline'
    }
    return { ...entry.description }
  }

  function current(slug: string, revision: string) {
    const entry = entries.get(slug)
    if (entry?.description.revision === revision && entry.description.server === 'running' && entry.port)
      return { port: entry.port, title: entry.description.title }
  }

  function close() {
    closed = true
    activity.close()
    shutdown.abort()
    clearTimeout(wakeTimer)
    clearTimeout(debounce)
    watcher?.close()
    process.off('exit', close)
    for (const entry of entries.values()) stop(entry)
    entries.clear()
  }

  return {
    activity,
    pending: (slug: string) => entries.get(slug)?.pending,
    async waitingForUpdate() {
      const active = [...entries.values()].filter((entry) => activity.active(entry.description.slug))
      const pending = active.find((entry) => entry.pending)
      if (pending) return pending.description.title
      if (active.length && (await options.updatePending?.())) return active[0].description.title
    },
    async start() {
      await mkdir(root, { recursive: true, mode: 0o700 })
      if (closed || watcher) return
      process.once('exit', close)
      watcher = watch(root, (_, file) => {
        if (!file || file.endsWith('.wake')) scheduleWake()
        if (file && !file.endsWith('.json')) return
        clearTimeout(debounce)
        debounce = setTimeout(() => void refresh().catch(() => {}), 100)
      })
      watcher.on('error', () => watcher?.close())
      await refresh()
    },
    // Directory notifications can coalesce or be lost. Reconcile on discovery as well as on boot.
    async get(slug: string) {
      await refresh()
      return get(slug)
    },
    async list() {
      await refresh()
      return (await Promise.all([...entries.keys()].map(get))).filter((item) => item !== undefined)
    },
    current,
    port: (slug: string, revision: string) => current(slug, revision)?.port,
    close,
  }
}
export type GuestAppServers = ReturnType<typeof guestAppServers>
