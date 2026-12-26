import { isUtf8 } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { constants, lstatSync, type BigIntStats } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm, writeFile, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import process from 'node:process'
import { missing } from '#lib/jobs/files.ts'
import { AgentError } from '../host.ts'
import { photoPath, validName, type Entry, type LinkedFolder, type FolderChange, type Selection } from './protocol.ts'

export type Root = { location: string; identity: string }
export type Grant = LinkedFolder & Root & { members?: string[] }
type Item = Entry & { identity: string }
const unavailable = 'The linked folder changed or is unavailable. Restore it or link it again in Resources.'
const changed = 'This file changed or is outside the grant. List the linked folder again before continuing.'
const stamp = (...fields: bigint[]) => createHash('sha256').update(fields.join(':')).digest('hex').slice(0, 32)
const identity = (s: BigIntStats) => stamp(s.dev, s.ino, s.birthtimeNs)
const version = (s: BigIntStats) => stamp(s.dev, s.ino, s.birthtimeNs, s.mtimeNs, s.ctimeNs, s.size)
const regular = (s: BigIntStats) => s.isFile() && s.nlink === 1n
// Darwin O_NOFOLLOW_ANY covers *every* path component. Never substitute O_NOFOLLOW alone.
const noLinks = 0x20000000
const stat = (path: string) => lstat(path, { bigint: true })
const maxEntries = 10000
const tooMany = 'Choose a smaller folder with at most 10,000 entries.'

async function directory(path: string, expected?: string) {
  if (process.platform !== 'darwin') throw new AgentError('Linked folders require the owner’s Mac.')
  const handle = await open(path, constants.O_DIRECTORY | noLinks)
  if (expected && identity(await handle.stat({ bigint: true })) !== expected) {
    await handle.close()
    throw new AgentError(unavailable)
  }
  return handle
}

export async function rootOf(location: string): Promise<Root> {
  const root = await realpath(location)
  const handle = await directory(root)
  try {
    return { location: root, identity: identity(await handle.stat({ bigint: true })) }
  } finally {
    await handle.close()
  }
}

export async function verifyRoot(root: Root) {
  try {
    await (await directory(root.location, root.identity)).close()
  } catch {
    throw new AgentError(unavailable)
  }
}

function item(path: string, info: BigIntStats): Item {
  return {
    path,
    kind: info.isDirectory() ? 'folder' : 'file',
    bytes: Number(info.size),
    identity: identity(info),
    version: version(info),
  }
}

// Inventory is metadata only. An initial membership follows an original across a rename,
// but an unrelated replacement at the same path does not inherit that membership.
export async function inventory(root: Root, subfolders: boolean, members?: string[]) {
  const rows: Item[] = []
  const scope = members && new Set(members)
  let seen = 0
  async function walk(relative: string, id: string) {
    const path = join(root.location, relative)
    const pinned = await directory(path, id)
    try {
      const names = await readdir(path, { withFileTypes: true })
      seen += names.length
      if (seen > maxEntries) throw new AgentError(tooMany)
      for (const entry of names) {
        if (!validName(entry.name) || (!entry.isFile() && !entry.isDirectory())) continue
        const name = relative ? relative + '/' + entry.name : entry.name
        if (name.length > 1024 || (!subfolders && entry.isDirectory())) continue
        const info = await stat(join(path, entry.name)).catch((error) => {
          if (missing(error)) return undefined
          throw error
        })
        if (!info || (!info.isDirectory() && !regular(info))) continue
        const current = item(name, info)
        if (scope && !scope.has(current.identity)) continue
        rows.push(current)
        if (info.isDirectory()) await walk(name, current.identity)
      }
      await verifyRoot({ location: path, identity: id })
    } finally {
      await pinned.close()
    }
  }
  await walk('', root.identity)
  return rows
}

export function summarize(rows: Item[]): Selection['preview'] {
  function summary(entries: Item[]) {
    const types = new Map<string, number>()
    let bytes = 0
    for (const entry of entries) {
      bytes += entry.bytes
      const ext = extname(entry.path).slice(1).toLowerCase()
      const type = /^[a-z0-9]{1,16}$/.test(ext) ? ext : 'other'
      types.set(type, (types.get(type) ?? 0) + 1)
    }
    return {
      files: entries.length,
      bytes,
      types: Array.from(types)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([type]) => type),
    }
  }
  const files = rows.filter((row) => row.kind === 'file')
  return { top: summary(files.filter((row) => !row.path.includes('/'))), all: summary(files) }
}

async function parentOf(grant: Grant, path: string) {
  const relative = dirname(path)
  if (relative !== '.' && !grant.access.subfolders)
    throw new AgentError('Subfolders are outside this grant. Ask the owner to include subfolders in Resources.')
  await verifyRoot(grant)
  if (relative === '.') return directory(grant.location, grant.identity)
  let location = grant.location
  let id = grant.identity
  for (const part of relative.split('/')) {
    location = join(location, part)
    const info = await stat(location)
    id = identity(info)
    if (!info.isDirectory() || (grant.members && !grant.members.includes(id))) throw new AgentError(changed)
  }
  return directory(location, id)
}

async function existing(grant: Grant, path: string, expected: string, write: boolean) {
  const file = join(grant.location, path)
  function verify(info: BigIntStats) {
    if (!regular(info) || version(info) !== expected || (grant.members && !grant.members.includes(identity(info))))
      throw new AgentError(changed)
  }
  verify(await stat(file))
  const handle = await open(file, (write ? constants.O_RDWR : constants.O_RDONLY) | constants.O_NONBLOCK | noLinks)
  try {
    verify(await handle.stat({ bigint: true }))
    return handle
  } catch (error) {
    await handle.close()
    throw error
  }
}

async function boundedRead(handle: FileHandle, limit: number) {
  const size = (await handle.stat()).size
  if (size > limit) throw new AgentError('This file exceeds the read limit of ' + limit / 1024 / 1024 + ' MB.')
  const bytes = Buffer.alloc(size)
  let offset = 0
  while (offset < size) {
    const { bytesRead } = await handle.read(bytes, offset, size - offset, offset)
    if (!bytesRead) throw new AgentError(changed)
    offset += bytesRead
  }
  return bytes
}

// Some builds of libvips cannot decode phone HEIC images. Feed the Mac converter
// only the verified bytes, with a disposable cache outside the linked folder.
async function preview(bytes: Buffer, path: string) {
  const { default: sharp } = await import('sharp')
  const jpeg = (data: Uint8Array) =>
    sharp(data, { limitInputPixels: 64_000_000 })
      .autoOrient()
      .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer()
  try {
    return await jpeg(bytes)
  } catch (error) {
    if (!/\.hei[cf]$/i.test(path)) throw error
    const { getMediaPreviewJpeg } = await import('#lib/photos/preview.ts')
    const dir = await mkdtemp(join(tmpdir(), 'sky-folder-preview-'))
    try {
      const file = join(dir, 'photo' + extname(path))
      await writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
      return await jpeg(await getMediaPreviewJpeg(file, { cacheDir: dir, width: 1600 }))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
}

// The owner opens one current photo from a report. Resolve only that name and pin its version
// through the same membership and link checks as a broker read.
export async function currentPhoto(grant: Grant, path: string) {
  if (!photoPath(path)) return
  await (await parentOf(grant, path)).close()
  const expected = version(await stat(join(grant.location, path)))
  const { image } = await readLinked(grant, path, expected)
  if (image) return Buffer.from(image.data, 'base64')
}

export async function readLinked(grant: Grant, path: string, expected: string) {
  await (await parentOf(grant, path)).close()
  const handle = await existing(grant, path, expected, false)
  try {
    const image = photoPath(path)
    const bytes = await boundedRead(handle, (image ? 32 : 8) * 1024 * 1024)
    if (version(await handle.stat({ bigint: true })) !== expected) throw new AgentError(changed)
    if (image) {
      try {
        const data = await preview(bytes, path)
        return { image: { mediaType: 'image/jpeg' as const, data: data.toString('base64') } }
      } catch {
        throw new AgentError('Could not decode “' + path + '”. Try a JPEG or PNG copy.')
      }
    }
    if (/\.(pdf|docx)$/i.test(path)) {
      const { previewDocument } = await import('#service/handler/agents/document.ts')
      return { content: (await previewDocument(new File([bytes], basename(path)))).text }
    }
    if (bytes.includes(0) || bytes.length > 240000)
      throw new AgentError('Choose a text document of up to 240 KB, PDF, DOCX or supported photo.')
    return { content: new TextDecoder('utf8', { fatal: true }).decode(bytes) }
  } finally {
    await handle.close()
  }
}

// Validate again after review. No open handle, arbitrary absolute path or permission
// furnished by the guest can carry an operation across a grant change.
export async function changeFile(
  grant: Grant,
  change: Exclude<FolderChange, { op: 'folder.request' }>,
  execute: boolean,
  trashDir?: string,
  starting?: () => void,
) {
  const { path, op } = change
  const parent = await parentOf(grant, path)
  let destination: FileHandle | undefined
  let source: FileHandle | undefined
  try {
    if ('version' in change) source = await existing(grant, path, change.version, op === 'folder.modify')
    if (op === 'folder.mkdir' && !grant.access.subfolders)
      throw new AgentError('Ask the owner to include subfolders before creating a folder.')
    const target =
      op === 'folder.move' ? change.destination : op === 'folder.create' || op === 'folder.mkdir' ? path : undefined
    if (target) {
      if (op === 'folder.move') destination = await parentOf(grant, target)
      const occupied = await stat(join(grant.location, target)).catch((error) => {
        if (missing(error)) return null
        throw error
      })
      if (occupied)
        throw new AgentError('“' + target + '” already exists. Choose an unused name. Nothing was replaced.')
    }
    if (!execute) return
    const { moveExclusive, createDirectory } = await import('./darwin.ts')
    const leaf = basename(path)
    // Directory checks, dynamic imports and probing Trash may have yielded to other
    // Mac processes. Check the named source again immediately before each rename.
    function move(fileVersion: string, name: string) {
      const current = lstatSync(join(grant.location, path), { bigint: true })
      if (!regular(current) || version(current) !== fileVersion) throw new AgentError(changed)
      starting?.()
      moveExclusive(parent.fd, leaf, destination!.fd, name)
    }
    if (op === 'folder.move') move(change.version, basename(change.destination))
    if (op === 'folder.trash') {
      const { defaultTrashDir } = await import('#service/handler/attachments/keep.ts')
      const trash = trashDir ?? defaultTrashDir('')
      await mkdir(trash, { recursive: true })
      destination = await directory(await realpath(trash))
      const exists = await stat(join(trash, leaf)).catch((error) => {
        if (missing(error)) return null
        throw error
      })
      const name = exists ? randomUUID() + '-' + leaf : leaf
      move(change.version, name)
    }
    if (op === 'folder.modify') {
      const bytes = await boundedRead(source!, 8 * 1024 * 1024)
      if (bytes.includes(0) || !isUtf8(bytes)) throw new AgentError('Only existing UTF-8 text files can be modified.')
      if (version(await source!.stat({ bigint: true })) !== change.version) throw new AgentError(changed)
      const replacement = Buffer.from(change.content)
      starting?.()
      await source!.writeFile(replacement)
      await source!.truncate(replacement.length)
    }
    if (op === 'folder.mkdir') {
      starting?.()
      createDirectory(parent.fd, leaf)
      grant.members?.push(identity(await stat(join(grant.location, path))))
    }
    if (op === 'folder.create') {
      starting?.()
      const handle = await open(
        join(grant.location, path),
        noLinks | constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
        0o600,
      )
      try {
        await handle.writeFile(change.content)
        grant.members?.push(identity(await handle.stat({ bigint: true })))
      } finally {
        await handle.close()
      }
    }
  } finally {
    await source?.close()
    await destination?.close()
    await parent.close()
  }
}
