import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import * as path from 'node:path'
import type { Artifact } from './result.ts'

export const digest = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
export const maxBytes = 32 * 1024 * 1024

/** Read a bounded regular file through the same descriptor that was inspected. */
export async function readArtifact(file: string, expected?: string, limit = maxBytes) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await handle.stat()
    if (!before.isFile() || !before.size || before.size > limit)
      throw new Error('Expected a nonempty regular file within the size limit.')
    const data = Buffer.alloc(before.size)
    let offset = 0
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
      if (!bytesRead) throw new Error('The file was truncated.')
      offset += bytesRead
    }
    const after = await handle.stat()
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs)
      throw new Error('The file changed while it was being checked.')
    const hash = digest(data)
    if (expected && hash !== expected) throw new Error('The file no longer matches the verified copy.')
    const ext = path.extname(file).toLowerCase()
    const artifact: Artifact = {
      path: file,
      digest: hash,
      bytes: data.length,
      kind: ext === '.pdf' ? 'pdf' : ['.txt', '.md', '.csv', '.json'].includes(ext) ? 'text' : 'file',
    }
    return { artifact, data }
  } finally {
    await handle.close()
  }
}

export const normalized = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim()

export async function documentText(data: Buffer, kind: Artifact['kind']): Promise<string> {
  if (kind === 'text') {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    if (text.includes('\0') || !text.trim() || /^\s*(?:<!doctype html|<html\b)/i.test(text))
      throw new Error('Expected a text document.')
    return text
  }
  if (
    kind !== 'pdf' ||
    !data.subarray(0, 8).toString().startsWith('%PDF-') ||
    !data.subarray(-1024).toString('latin1').trimEnd().endsWith('%%EOF')
  )
    throw new Error('Expected a complete PDF.')
  const { getDocumentProxy, extractText } = await import('unpdf')
  const pdf = await getDocumentProxy(Uint8Array.from(data), { stopAtErrors: true })
  try {
    if (pdf.numPages < 1 || pdf.numPages > 100) throw new Error('Expected 1 to 100 pages.')
    const result = await extractText(pdf, { mergePages: true })
    return result.text
  } finally {
    await pdf.loadingTask.destroy()
  }
}

/** Match a whole identifier and an explicit revision, so 7 does not match 70. */
export function matchesDocument(text: string, id: string, revision: string) {
  const tokens = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const value = normalized(text)
  if (value.match(/\b(?:revision|rev|version)\b\.?\s*[:#-]?\s*[a-z0-9_-]+(?:\.[a-z0-9_-]+)*/giu)?.length !== 1)
    return false
  return (
    new RegExp('(?:^|[^\\p{L}\\p{N}_-])' + tokens(normalized(id)) + '(?![\\p{L}\\p{N}_-])', 'u').test(value) &&
    new RegExp('\\b(?:revision|rev|version)\\b\\.?\\s*[:#-]?\\s*' + tokens(revision) + '(?![\\w.-]*[\\w-])', 'iu').test(
      value,
    )
  )
}
