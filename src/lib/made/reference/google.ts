import { writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { findOwningGoogleClient } from '#commands/all/google/lib/resolveClient.ts'
import { exportFileBytes, getFile, type GoogleClient, parseGoogleUrl, WORKSPACE_MIME } from '#lib/google/mod.ts'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import type { SecretsProvider } from '#lib/secrets/SecretsProvider.ts'
import type { PdfPagesRenderer } from './pdfPages.ts'

/** What Sky needs of a file kept outside this Mac to show it. */
export interface RemoteFiles {
  /** Changes whenever the file does; null for an address Sky cannot look at */
  version: (url: string) => Promise<string | null>
  /** Pictures of its first pages, drawn into `dir` */
  draw: (url: string, dir: string, most: number) => Promise<string[]>
}

const DRIVE_FILE = 'https://www.googleapis.com/drive/v3/files'

/** The picture Drive keeps of a file's first page: all there is for a sheet, or a deck too big to export. */
async function firstPage(client: GoogleClient, id: string, dir: string): Promise<string[]> {
  const url = `${DRIVE_FILE}/${encodeURIComponent(id)}?fields=thumbnailLink&supportsAllDrives=true`
  const { thumbnailLink } = await client.getJson<{ thumbnailLink?: string }>(url)
  if (!thumbnailLink) return []
  const out = path.join(dir, '1.png')
  await writeFile(out, await client.getBytes(thumbnailLink.replace(/=s\d+$/, '=s1440')))
  return [out]
}

/** Google files, seen through whichever connected account can open them. Nothing here changes one. */
export function googleFiles(
  pages: PdfPagesRenderer,
  secrets: () => SecretsProvider = () => new KeychainSecretsProvider(),
): RemoteFiles {
  const open = async (id: string, resourceKey?: string) =>
    findOwningGoogleClient({
      secrets: secrets(),
      what: 'The file',
      attempt: (client) => getFile(client, id, resourceKey),
    })
  return {
    async version(url) {
      const ref = parseGoogleUrl(url)
      if (!ref || ref.kind === 'folder') return null
      return (await open(ref.fileId, ref.resourceKey)).value.modifiedTime ?? 'unknown'
    },
    async draw(url, dir, most) {
      const ref = parseGoogleUrl(url)
      if (!ref || ref.kind === 'folder') return []
      const { client, value } = await open(ref.fileId, ref.resourceKey)
      if (value.mimeType === WORKSPACE_MIME.slides || value.mimeType === WORKSPACE_MIME.doc) {
        const pdf = path.join(dir, 'export.pdf')
        try {
          await writeFile(pdf, await exportFileBytes(client, ref.fileId, 'application/pdf'))
          const drawn = await pages(pdf, dir, most)
          if (drawn.length > 0) return drawn
        } catch {
          // Google exports nothing over 10 MB. Its own picture of the first page is still there.
        }
      }
      return firstPage(client, ref.fileId, dir)
    },
  }
}
