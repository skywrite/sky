/** A stored attachment path is relative and may include subfolders. */
export function isRelativeAttachmentPath(file: string): boolean {
  return (
    !!file &&
    !/[\\:\u0000-\u001f]/.test(file) &&
    file.split('/').every((part) => !!part && part !== '.' && part !== '..')
  )
}

export type Attachment = {
  file: string
  rel?: string[]
  caption?: string
  /** Preserves any additional or unknown keys on round trips. */
  extra?: Record<string, unknown>
}

function parseAttachmentRel(raw: unknown): string[] | undefined {
  if (typeof raw === 'string') {
    const separator = raw.includes(';') ? ';' : ','
    const parts = raw
      .split(separator)
      .map((s) => s.trim())
      .filter((s) => s !== '')
    return parts.length > 0 ? parts : undefined
  }
  if (Array.isArray(raw)) {
    const parts = raw
      .map((item) => {
        if (typeof item === 'string') return item.trim()
        if (item != null && typeof item === 'object' && 'ref' in item && typeof item.ref === 'string') {
          return item.ref.trim()
        }
        return ''
      })
      .filter((s) => s !== '')
    return parts.length > 0 ? parts : undefined
  }
  return undefined
}

export function parseAttachments(raw: unknown): Attachment[] {
  if (!Array.isArray(raw)) return []

  return raw
    .filter(
      (item): item is Record<string, unknown> =>
        item != null && typeof item === 'object' && typeof item.file === 'string',
    )
    .map((item) => {
      const attachment: Attachment = { file: item.file as string }
      const rel = parseAttachmentRel(item.rel)
      if (rel) attachment.rel = rel
      if (typeof item.caption === 'string' && item.caption.trim() !== '') {
        attachment.caption = item.caption.trim()
      }
      const extra: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(item)) {
        if (key === 'file' || key === 'rel' || key === 'caption' || value === undefined) continue
        extra[key] = value
      }
      if (Object.keys(extra).length > 0) attachment.extra = extra
      return attachment
    })
}

/**
 * Prior attachments first, then additions whose `file` is new — a file
 * recorded twice (a resumed chat re-reading its document) keeps one entry.
 */
export function mergeAttachments(
  prior: readonly Attachment[] | undefined,
  added: readonly Attachment[] | undefined,
): Attachment[] {
  const merged: Attachment[] = [...(prior ?? [])]
  const seen = new Set(merged.map((a) => a.file))
  for (const attachment of added ?? []) {
    if (seen.has(attachment.file)) continue
    seen.add(attachment.file)
    merged.push(attachment)
  }
  return merged
}

export function attachmentsToYaml(attachments: Attachment[]): Record<string, unknown>[] {
  return attachments.map((a) => {
    const entry: Record<string, unknown> = { file: a.file }
    if (a.rel && a.rel.length > 0) {
      entry.rel = a.rel.some((name) => name.includes(',') || name.includes(';')) ? [...a.rel] : a.rel.join(', ')
    }
    if (a.caption && a.caption.trim() !== '') {
      entry.caption = a.caption.trim()
    }
    if (a.extra) {
      for (const [key, value] of Object.entries(a.extra)) {
        if (key !== 'file' && key !== 'rel' && key !== 'caption' && value !== undefined) {
          entry[key] = value
        }
      }
    }
    return entry
  })
}
