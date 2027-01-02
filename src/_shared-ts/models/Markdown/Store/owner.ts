import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import * as path from 'node:path'
import type { NotebookRoots } from '#shared/config/notebookRoots.ts'
import MarkdownStore from './mod.ts'

interface SourceFile {
  revision: string
  content: string
}

export type OwnerEntry = { status: 'available'; content: string } | { status: 'missing' | 'revoked' | 'unavailable' }

/** One complete view from an authorized source. Keys are notebook-relative paths, never host paths. */
export type OwnerProjection = ReadonlyMap<string, OwnerEntry>

export interface OwnerSnapshot {
  store: MarkdownStore
  baseDir: string
  dirs: string[]
  /** Only paths that were actually visible in this snapshot can be paged or opened. */
  files: ReadonlyMap<string, SourceFile>
  /** Explicitly reported absences do not enter any search or document index. */
  absences: ReadonlyMap<string, Exclude<OwnerEntry['status'], 'available'>>
}

export class OwnerUnavailable extends Error {
  constructor(cause?: unknown) {
    super('The owner notebook is unavailable. Check the agent broker or Sky-Owner mount and retry.', { cause })
  }
}

/**
 * A mount can change without sending local watch events. Until the broker supplies revisions,
 * reconcile on demand and only read changed files. Publish a complete index at once so concurrent
 * requests never observe a half-applied removal or reuse an index after a failed scan.
 */
export class OwnerNotebook {
  private current?: OwnerSnapshot
  private pending?: Promise<OwnerSnapshot>

  private readonly roots: NotebookRoots

  private readonly project?: () => Promise<OwnerProjection>

  constructor(roots: NotebookRoots, project?: () => Promise<OwnerProjection>) {
    this.project = project
    this.roots = roots
    if (roots.scope !== 'owner') throw new Error('Expected owner notebook roots')
  }

  get baseDir(): string {
    return this.roots.DIR_BASE
  }

  snapshot(): Promise<OwnerSnapshot> {
    // A permission can change while a previous response is in flight. Each broker read
    // needs its own authorization, even if the resulting index can be reused.
    if (this.project) return this.refresh()
    return (this.pending ??= this.refresh().finally(() => {
      this.pending = undefined
    }))
  }

  private async refresh(): Promise<OwnerSnapshot> {
    const baseDir = this.roots.DIR_BASE
    const previous = this.current
    const files = new Map<string, SourceFile>()
    let changed = !previous
    async function visit(dir: string) {
      const entries = await readdir(dir, { withFileTypes: true })
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
        const file = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          await visit(file)
          continue
        }
        if (!entry.isFile() || !file.endsWith('.md')) continue
        const stat = await lstat(file, { bigint: true })
        if (!stat.isFile() || stat.nlink > 1n) continue
        const revision = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
        const last = previous?.files.get(file)
        if (last?.revision === revision) files.set(file, last)
        else {
          changed = true
          // The file may have been replaced since lstat. Only cache bytes from the inspected file.
          const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
          try {
            const opened = await handle.stat({ bigint: true })
            if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.nlink > 1n || !opened.isFile())
              throw new OwnerUnavailable()
            files.set(file, { revision, content: await handle.readFile('utf8') })
          } finally {
            await handle.close()
          }
        }
      }
    }

    const absences = new Map<string, Exclude<OwnerEntry['status'], 'available'>>()
    try {
      let dirs: string[]
      if (this.project) {
        // A broker view is authoritative. Never supplement it with files found in the guest.
        dirs = this.roots.markdownDirs([])
        for (const [relative, entry] of await this.project()) {
          const parts = relative.split('/')
          if (
            parts.length < 2 ||
            parts.some((part) => !part || part.startsWith('.') || /[\\:\0]/.test(part)) ||
            !relative.endsWith('.md') ||
            !dirs.includes(path.join(baseDir, parts[0]))
          )
            throw new OwnerUnavailable()
          const file = path.join(baseDir, relative)
          if (entry.status === 'available') {
            if (previous?.files.get(file)?.content !== entry.content) changed = true
            files.set(file, { revision: '', content: entry.content })
          } else {
            if (previous?.absences.get(file) !== entry.status) changed = true
            absences.set(file, entry.status)
          }
        }
      } else {
        for (const dir of [path.dirname(baseDir), baseDir]) {
          if (!(await lstat(dir)).isDirectory()) throw new OwnerUnavailable()
        }
        const entries = await readdir(baseDir, { withFileTypes: true })
        dirs = this.roots.markdownDirs(entries)
        const visible = new Set(
          entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(baseDir, entry.name)),
        )
        for (const dir of dirs) {
          if (visible.has(dir)) await visit(dir)
        }
      }
      if (!changed && previous && previous.files.size === files.size && previous.absences.size === absences.size)
        return previous
      const store = await MarkdownStore.emptyFor(this.roots, dirs)
      for (const [file, source] of files) store.set(file, source.content)
      this.current = { store, baseDir, dirs, files, absences }
      return this.current
    } catch (err) {
      this.current = undefined
      throw new OwnerUnavailable(err)
    }
  }
}
