import { isUtf8 } from 'node:buffer'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'
import type { OwnerEntry } from '#shared/models/Markdown/Store/owner.ts'
import { defaultSharing, type NotebookSharing, type NotebookView, ownerFiles } from '../notebookProtocol.ts'

// The same bounded, UTF-8 Markdown reads as the agent workspace. Never send partial behavioral guidance.
const maxBytes = 1024 * 1024
const noLinks = process.platform === 'darwin' ? 0x20000000 /* O_NOFOLLOW_ANY */ : constants.O_NOFOLLOW

async function document(root: string, relative: string): Promise<OwnerEntry> {
  try {
    const file = join(root, relative)
    const parent = dirname(file)
    if (!(await lstat(parent)).isDirectory()) return { status: 'unavailable' }
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | noLinks)
    try {
      const stat = await handle.stat({ bigint: true })
      if (!stat.isFile() || stat.nlink !== 1n || stat.size > maxBytes) return { status: 'unavailable' }
      // A replaced directory or file must never redirect this read outside the owner's notebook.
      const current = await lstat(file, { bigint: true })
      if (stat.ino !== current.ino || stat.dev !== current.dev || (await realpath(file)) !== file)
        return { status: 'unavailable' }
      // Bound the read even if a writer appends data after stat. Discard torn reads.
      const bytes = Buffer.alloc(Number(stat.size) + 1)
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
      const after = await handle.stat({ bigint: true })
      if (bytesRead !== Number(stat.size) || after.ctimeNs !== stat.ctimeNs || after.mtimeNs !== stat.mtimeNs)
        return { status: 'unavailable' }
      const content = bytes.subarray(0, bytesRead)
      if (!isUtf8(content)) return { status: 'unavailable' }
      return { status: 'available', content: content.toString('utf8') }
    } finally {
      await handle.close()
    }
  } catch (err) {
    return { status: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unavailable' }
  }
}

/** Called under the broker's registration lock. Withheld paths are never probed, even for existence. */
export async function projectNotebook(base: string, sharing: NotebookSharing = defaultSharing): Promise<NotebookView> {
  if (!sharing.about && !sharing.soul)
    return { [ownerFiles.about]: { status: 'revoked' }, [ownerFiles.soul]: { status: 'revoked' } }
  const root = await realpath(base)
  if (!(await lstat(root)).isDirectory()) throw new Error('Owner notebook unavailable')
  const read = (key: keyof typeof ownerFiles) =>
    sharing[key] ? document(root, ownerFiles[key]) : { status: 'revoked' as const }
  const [about, soul] = await Promise.all([read('about'), read('soul')])
  return { [ownerFiles.about]: about, [ownerFiles.soul]: soul }
}
