/** Upload limits and the ordinary markdown links kept on a chat's user turn. */
export const MAX_CHAT_FILE_BYTES = 20 * 1024 * 1024
export const MAX_CHAT_FILES = 10

export interface ChatFileRef {
  name: string
  url: string
  markup?: { url: string; count: number }
}

export function chatFileError(files: readonly { name: string; size: number }[]): string | null {
  if (files.length > MAX_CHAT_FILES) return `Attach up to ${MAX_CHAT_FILES} files at a time.`
  const empty = files.find((file) => file.size === 0)
  if (empty) return `${empty.name} is empty.`
  if (files.reduce((total, file) => total + file.size, 0) > MAX_CHAT_FILE_BYTES)
    return 'Attachments must total 20 MB or less.'
  return null
}

export function withChatFiles(message: string, files: readonly ChatFileRef[]): string {
  const links = files.map(
    ({ name, url, markup }) =>
      `[📎 ${name.replace(/[\\[\]]/g, '\\$&')}](${url})${markup ? ` [Markup: ${markup.count}](${markup.url})` : ''}`,
  )
  return [message.trim(), ...links].filter(Boolean).join('\n\n')
}

const REFERENCE_PAGE = '/made/reference-files?ref='

/** The address a reference file rides on a message by, until the service puts its own in place. */
export const referenceClipUrl = (id: string): string => `${REFERENCE_PAGE}${encodeURIComponent(id)}`

/** The reference file such an address names; null for any other address. */
export function referenceIdOf(url: string): string | null {
  if (!url.startsWith(REFERENCE_PAGE)) return null
  const id = url.slice(REFERENCE_PAGE.length)
  try {
    return decodeURIComponent(id)
  } catch {
    // Typed by hand and broken: it names nothing, which is what the person is then told.
    return id
  }
}

/**
 * A clip that is not a file kept with the day but one of the person's reference files: a note, or
 * something with an address of its own.
 */
export const isReferenceClip = ({ url }: Pick<ChatFileRef, 'url'>): boolean => !url.startsWith('/chat/files/')

/** Only trailing attachment links are clips; the person's other markdown stays verbatim. */
export function splitChatFiles(message: string): { text: string; files: ChatFileRef[] } {
  let text = message.trimEnd()
  const files: ChatFileRef[] = []
  const link =
    /(?:^|\n\n)\[📎 ((?:\\.|[^\]\\\n])*)\]\((\/chat\/files\/\d{4}-\d{2}-\d{2}\/[^\s/()?#]+|\/explorer\/[^\s()?#]+|\/made\/reference-files\?ref=[^\s()&#]+|https:\/\/[^\s()]+)\)(?: \[Markup: ([1-9]|1\d|20)\]\((\/chat\/files\/\d{4}-\d{2}-\d{2}\/[^\s/()?#]+)\))?$/
  for (let match = link.exec(text); match; match = link.exec(text)) {
    files.unshift({
      name: match[1]!.replace(/\\([\\[\]])/g, '$1'),
      url: match[2]!,
      ...(match[4] ? { markup: { url: match[4], count: Number(match[3]) } } : {}),
    })
    text = text.slice(0, match.index).trimEnd()
  }
  return { text, files }
}
