/** Resolve by extension without opening the file. MIME parts supply their own parameters. */
export function fileContentType(name: string): string {
  return Bun.file(name).type.split(';')[0] || 'application/octet-stream'
}
