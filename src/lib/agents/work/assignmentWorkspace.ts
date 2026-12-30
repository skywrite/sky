import { isUtf8 } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { constants, lstatSync, renameSync } from 'node:fs'
import { mkdir, open, readdir, realpath, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import process from 'node:process'
import { z } from 'zod'
import { photoPath, validName } from '#lib/agents/folders/protocol.ts'
import { hash, missing } from '#lib/jobs/files.ts'

const relative = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => value.split('/').every(validName))
const content = z
  .string()
  .max(24_000)
  .refine((text) => !text.includes('\0'))
const version = z.string().regex(/^[a-f0-9]{16}$/)
const offset = z.number().int().nonnegative().optional()
export const workspaceInput = z.strictObject({
  request: z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('list'), path: relative.optional(), offset }),
    z.strictObject({ op: z.literal('read'), path: relative, offset, version: version.optional() }),
    z.strictObject({ op: z.literal('write'), path: relative, content, version: version.optional() }),
    z.strictObject({ op: z.literal('append'), path: relative, content, version: version.optional() }),
    z.strictObject({ op: z.literal('edit'), path: relative, find: content.min(1), replacement: content, version }),
    z.strictObject({ op: z.literal('mkdir'), path: relative }),
    z.strictObject({ op: z.literal('move'), path: relative, destination: relative, version }),
  ]),
})
type Request = z.infer<typeof workspaceInput>['request']
export const noteInput = z.strictObject({ note: content.trim().min(1).max(4000) })
const notes = 'notes.md'
const maxBytes = 1024 * 1024
const noLinks = process.platform === 'darwin' ? 0x20000000 /* O_NOFOLLOW_ANY */ : constants.O_NOFOLLOW
const changed = 'The file changed. Read the current version before making changes.'
const absent = 'Path not found. List the directory or create its parent with mkdir.'
const tooLarge = 'Use UTF-8 text files up to 1 MiB. Move completed notes to a new name if needed.'
class WorkspaceError extends Error {}

type Directory = { fd: number; path: string }

// Pin each parent while resolving the next component. In the managed Linux guest all operations
// below the trusted local root use a directory descriptor and one validated name at a time.
async function inDirectory<T>(
  local: string,
  key: string,
  parts: string[],
  run: (dir: Directory) => Promise<T>,
  initialize = true,
) {
  let path = process.platform === 'darwin' ? join(await realpath(dirname(local)), basename(local)) : local
  let handle = await open(path, constants.O_DIRECTORY | noLinks)
  try {
    for (const [index, name] of ['workspaces', key, ...parts].entries()) {
      path = join(process.platform === 'linux' ? '/proc/self/fd/' + handle.fd : path, name)
      if (initialize && index < 2) {
        await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') throw error
        })
      }
      const parent = handle
      handle = await open(path, constants.O_DIRECTORY | noLinks)
      await parent.close()
    }
    return await run({ fd: handle.fd, path: process.platform === 'linux' ? '/proc/self/fd/' + handle.fd : path })
  } finally {
    await handle.close()
  }
}

async function readText(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | noLinks)
  try {
    const stat = await file.stat({ bigint: true })
    if (!stat.isFile() || stat.nlink !== 1n) throw new WorkspaceError('Use a regular file without links.')
    if (stat.size > maxBytes) throw new WorkspaceError(tooLarge)
    // A terminal program may also use this directory. Recheck the named file after any
    // staging or imports and immediately before replacing or moving it.
    function checkCurrent() {
      const now = lstatSync(path, { bigint: true })
      if (now.dev !== stat.dev || now.ino !== stat.ino || now.ctimeNs !== stat.ctimeNs || now.nlink !== 1n)
        throw new WorkspaceError(changed)
    }
    const bytes = Buffer.alloc(Number(stat.size) + 1)
    let used = 0
    while (used < bytes.length) {
      const { bytesRead } = await file.read(bytes, used, bytes.length - used)
      if (!bytesRead) break
      used += bytesRead
    }
    if (used !== Number(stat.size)) throw new WorkspaceError(changed)
    checkCurrent()
    const data = bytes.subarray(0, used)
    if (!isUtf8(data) || data.includes(0)) throw new WorkspaceError(tooLarge)
    return { text: data.toString('utf8'), version: hash(data).slice(0, 16), checkCurrent }
  } finally {
    await file.close()
  }
}

async function move(from: Directory, name: string, to: Directory, destination: string, checkCurrent?: () => void) {
  const { moveExclusive } =
    process.platform === 'linux'
      ? await import('#lib/agents/folders/linux.ts')
      : await import('#lib/agents/folders/darwin.ts')
  checkCurrent?.()
  try {
    moveExclusive(from.fd, name, to.fd, destination)
  } catch {
    throw new WorkspaceError('Could not save to “' + destination + '”. List the folder and choose an unused name.')
  }
}

// The assignment run lock serializes tool calls. Stage the whole change so an interrupted
// append or edit leaves a complete file for the next run.
async function save(dir: Directory, name: string, text: string, checkCurrent?: () => void) {
  if (Buffer.byteLength(text) > maxBytes) throw new WorkspaceError(tooLarge)
  const temp = '.' + randomUUID() + '.tmp'
  const path = join(dir.path, temp)
  const file = await open(path, 'wx', 0o600)
  try {
    await file.writeFile(text)
    await file.sync()
    if (!checkCurrent) await move(dir, temp, dir, name)
    else {
      checkCurrent()
      renameSync(path, join(dir.path, name))
    }
  } finally {
    await file.close()
    await unlink(path).catch((error: unknown) => {
      if (!missing(error)) throw error
    })
  }
  return { saved: true, version: hash(text).slice(0, 16), length: text.length }
}

function problem(error: unknown) {
  if (error instanceof WorkspaceError) return { error: error.message }
  if (missing(error)) return { error: absent }
  return { error: 'Check the path and current file before retrying. Use ordinary files and folders without links.' }
}

async function list(dir: Directory, start: number, limit: number) {
  const names = (await readdir(dir.path, { withFileTypes: true }))
    .filter((item) => validName(item.name) && (item.isFile() || item.isDirectory()))
    .map((item) => item.name + (item.isDirectory() ? '/' : ''))
    .sort()
  const end = start + limit
  return { entries: names.slice(start, end), next: end < names.length ? end : undefined }
}

async function recentNotes(dir: Directory) {
  try {
    const file = await readText(join(dir.path, notes))
    const start = Math.max(0, file.text.length - 4000)
    const split = /[\uDC00-\uDFFF]/.test(file.text.charAt(start))
    return {
      path: notes,
      recent: file.text.slice(split ? start + 1 : start),
      truncated: start > 0,
      version: file.version,
    }
  } catch (error) {
    return missing(error) ? undefined : problem(error)
  }
}

export type AssignmentWorkspace = ReturnType<typeof assignmentWorkspace>

/** Reuse the terminal journal identity across attempts and owner feedback, never across distinct briefs. */
export const assignmentWorkspaceKey = (id: string, requestHash: string) => hash(JSON.stringify([id, requestHash]))
export const agentWorkspaceKey = hash('agent')

export function assignmentWorkspace(local: string, id: string, requestHash: string) {
  return workspace(local, assignmentWorkspaceKey(id, requestHash))
}

export function agentWorkspace(local: string) {
  return workspace(local, agentWorkspaceKey)
}

// Upgrades adopt existing workspace directories in place. Their data paths and running servers stay valid.
export function workspace(local: string, key: string) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new WorkspaceError('Invalid workspace key.')
  async function request(input: Request, initialize = true) {
    if (!workspaceInput.safeParse({ request: input }).success)
      return { error: 'Check the operation and use relative paths without hidden names or traversal.' }
    const parts = input.path?.split('/') ?? []
    try {
      if (input.op === 'list')
        return await inDirectory(local, key, parts, (dir) => list(dir, input.offset ?? 0, 40), initialize)
      const name = parts.pop()!
      return await inDirectory(
        local,
        key,
        parts,
        async (dir) => {
          const path = join(dir.path, name)
          if (input.op === 'mkdir') {
            await mkdir(path, { mode: 0o700 })
            return { created: true }
          }
          if (input.op === 'write' && !input.version) return save(dir, name, input.content)
          const file = await readText(path).catch((error: unknown) => {
            if (missing(error)) return undefined
            throw error
          })
          if (!file) {
            if (input.op === 'append' && !input.version) return save(dir, name, input.content)
            throw new WorkspaceError(absent)
          }
          if (input.version && file.version !== input.version) throw new WorkspaceError(changed)
          const { text, checkCurrent } = file
          switch (input.op) {
            case 'read': {
              const start = input.offset ?? 0
              let end = start + 12_000
              if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--
              return {
                content: text.slice(start, end),
                version: file.version,
                next: end < text.length ? end : undefined,
              }
            }
            case 'move': {
              const target = input.destination.split('/')
              const leaf = target.pop()!
              await inDirectory(local, key, target, (to) => move(dir, name, to, leaf, checkCurrent))
              return { moved: true, version: file.version }
            }
            case 'edit': {
              const at = text.indexOf(input.find)
              if (at < 0 || text.indexOf(input.find, at + 1) >= 0)
                throw new WorkspaceError('Use an exact passage that appears once. Read the file to check it.')
              return save(
                dir,
                name,
                text.slice(0, at) + input.replacement + text.slice(at + input.find.length),
                checkCurrent,
              )
            }
            case 'write':
              return save(dir, name, input.content, checkCurrent)
            case 'append':
              return save(dir, name, text + input.content, checkCurrent)
          }
        },
        initialize,
      )
    } catch (error) {
      return problem(error)
    }
  }

  return {
    local,
    directory: join(local, 'workspaces', key),
    // App bundles can exceed the paged tool limit. Take a single checked snapshot before validation.
    async appFile(relativePath: string, seed?: string) {
      const parts = relativePath.split('/')
      if (!parts.every(validName)) throw new WorkspaceError('Invalid app filename.')
      const name = parts.pop()!
      return inDirectory(local, key, parts, async (dir) => {
        const path = join(dir.path, name)
        if (seed !== undefined) {
          const existing = await readText(path).catch((error: unknown) => {
            if (!missing(error)) throw error
          })
          if (existing && existing.text !== seed) throw new WorkspaceError(changed)
          if (!existing) await save(dir, name, seed)
          return seed
        }
        return (await readText(path)).text
      })
    },
    async photo(path: string) {
      if (!photoPath(path)) return
      const parts = path.split('/')
      const name = parts.pop()!
      return inDirectory(
        local,
        key,
        parts,
        async (dir) => {
          const handle = await open(join(dir.path, name), constants.O_RDONLY | constants.O_NONBLOCK | noLinks)
          try {
            const before = await handle.stat()
            if (!before.isFile() || before.nlink !== 1 || !before.size || before.size > 12 * 1024 * 1024) return
            const data = Buffer.alloc(before.size)
            let offset = 0
            while (offset < data.length) {
              const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
              if (!bytesRead) return
              offset += bytesRead
            }
            const after = await handle.stat()
            if (after.size !== before.size || after.nlink !== 1 || after.ctimeMs !== before.ctimeMs) return
            return data
          } finally {
            await handle.close()
          }
        },
        false,
      ).catch(() => undefined)
    },
    request: (input: Request) => request(input),
    // A status check must not create a workspace, even when there are no notes yet.
    inspect: (path?: string, offset = 0) =>
      request(
        path && !path.endsWith('/') ? { op: 'read', path, offset } : { op: 'list', path: path?.slice(0, -1), offset },
        false,
      ),
    saveNote: (note: string) => request({ op: 'append', path: notes, content: note + '\n' }),
    async recall() {
      try {
        return await inDirectory(
          local,
          key,
          [],
          async (dir) => ({
            ...(await list(dir, 0, 12)),
            notes: await recentNotes(dir),
          }),
          false,
        )
      } catch (error) {
        return missing(error) ? undefined : problem(error)
      }
    },
  }
}
