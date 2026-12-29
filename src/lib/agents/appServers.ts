import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { mkdir, open, readdir, readFile, stat } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { join } from 'node:path'
import process from 'node:process'
import { z } from 'zod'
import { hash } from '#lib/outbox/files.ts'
import type { HostedApp } from '#lib/views/apps.ts'
import { AppSlug } from '#lib/views/schema.ts'
import { Instant } from '#universal/dates/nbdt/mod.ts'

const manifest = z.strictObject({
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().max(240).optional(),
  version: z.string().trim().min(1).max(120).optional(),
  command: z.array(z.string().min(1).max(4096)).min(1).max(64),
})
type Entry = {
  spec: z.infer<typeof manifest>
  description: HostedApp
  child?: ChildProcess
  port?: number
  retry?: ReturnType<typeof setTimeout>
  failures: number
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
export function guestAppServers(local: string) {
  const root = join(local, 'app-servers')
  const entries = new Map<string, Entry>()
  let watcher: FSWatcher | undefined
  let closed = false
  let scanning = Promise.resolve()
  let debounce: ReturnType<typeof setTimeout> | undefined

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
          env: { PATH, HOME, LANG, TZ, TMPDIR, HOST: host, PORT: String(port) },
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
          const spec = await readFile(join(root, file), 'utf8')
            .then((raw) => manifest.parse(JSON.parse(raw)))
            .catch(() => null)
          // A partial edit must not bring down a working app.
          if (!spec || closed || JSON.stringify(spec) === JSON.stringify(old?.spec)) continue
          const info = await stat(join(root, file)).catch(() => null)
          if (!info || closed) continue
          const stamp = Instant.fromEpochMilliseconds(Math.trunc(info.mtimeMs)).toString()
          const entry: Entry = {
            spec,
            failures: 0,
            description: {
              slug,
              title: spec.title,
              summary: spec.summary,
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

  function close() {
    closed = true
    clearTimeout(debounce)
    watcher?.close()
    process.off('exit', close)
    for (const entry of entries.values()) stop(entry)
    entries.clear()
  }

  return {
    async start() {
      await mkdir(root, { recursive: true, mode: 0o700 })
      if (closed || watcher) return
      process.once('exit', close)
      watcher = watch(root, (_, file) => {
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
    port(slug: string, revision: string) {
      const entry = entries.get(slug)
      if (entry?.description.revision === revision && entry.description.server === 'running') return entry.port
    },
    close,
  }
}
export type GuestAppServers = ReturnType<typeof guestAppServers>
