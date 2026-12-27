import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import type { LanguageModelV4FilePart, LanguageModelV4Prompt } from '@ai-sdk/provider'
import { isContextOverflowMessage } from '#universal/ai/contextAdjustment.ts'

interface Position {
  earlier: boolean
  currentTurn: boolean
  rejected: boolean
}

interface Attachment extends Position {
  key: string
  file: LanguageModelV4FilePart
  source: string
  bytes: number
}

// Small uploads and explicitly requested originals can stay side by side
// while the model uses tools. Always reserve room for fresh files first.
export const IMAGE_REPLAY_BYTES = 4 * 1024 * 1024
// Allow a side-by-side comparison, even if the model asked for more pages in parallel.
const PDF_PAGE_LIMIT = 2
// Linked-folder photo reads happen sequentially across many steps in one turn; keep only
// the latest pair inline so base64 previews cannot accumulate unbounded across steps.
const LINKED_FOLDER_PREFIX = 'linked-folder:'
export const LINKED_FOLDER_IMAGE_LIMIT = 2

function isLinkedFolderImage(source: string, file: LanguageModelV4FilePart) {
  return source.startsWith(LINKED_FOLDER_PREFIX) && file.mediaType.startsWith('image/')
}

function pdfPage(file: LanguageModelV4FilePart) {
  const page = file.providerOptions?.sky?.pdfPage
  return typeof page === 'number' && Number.isSafeInteger(page) && page > 0 ? page : undefined
}

/** Visit only input files; generated files, reasoning and tool receipts stay intact. */
function mapFiles(
  prompt: LanguageModelV4Prompt,
  visit: (
    file: LanguageModelV4FilePart,
    key: string,
    header: string,
    position: Position,
  ) => LanguageModelV4FilePart | { type: 'text'; text: string },
): LanguageModelV4Prompt {
  let user = -1
  const lastUser = prompt.findLastIndex((message) => message.role === 'user')
  let lastOverflow = -1
  const lastAssistant = prompt.findLastIndex((message, index) => {
    if (message.role !== 'assistant') return false
    // Older snapshots lack hostNotice. Only a host failure after the last real model step
    // can identify a file the provider already rejected, even across several retries.
    const notice = message.content.find(
      (part) =>
        part.type === 'text' &&
        /\[The response failed:[\s\S]*Completed tool results above remain valid; check them before retrying any action\.\]$/.test(
          part.text,
        ),
    )
    if (message.providerOptions?.sky?.hostNotice === true || notice) {
      if (
        lastOverflow < 0 &&
        message.content.some((part) => part.type === 'text' && isContextOverflowMessage(part.text))
      )
        lastOverflow = index
      return false
    }
    return message.content.some((part) =>
      part.type === 'text' || part.type === 'reasoning' ? part.text.trim().length > 0 : true,
    )
  })
  return prompt.map((message, index) => {
    const position = {
      earlier: index < lastAssistant,
      currentTurn: index >= lastUser,
      rejected: index > lastAssistant && index < lastOverflow,
    }
    if (message.role === 'user') {
      user++
      let header = ''
      return {
        ...message,
        content: message.content.map((part, partIndex) => {
          if (part.type === 'text') header = part.text
          return part.type === 'file' ? visit(part, `user:${user}:${partIndex}`, header, position) : part
        }),
      }
    }
    if (message.role !== 'tool') return message
    return {
      ...message,
      content: message.content.map((part) => {
        if (part.type !== 'tool-result' || part.output.type !== 'content') return part
        let header = ''
        return {
          ...part,
          output: {
            ...part.output,
            value: part.output.value.map((content, contentIndex) => {
              if (content.type === 'text') header = content.text
              return content.type === 'file'
                ? visit(content, `tool:${part.toolCallId}:${contentIndex}`, header, position)
                : content
            }),
          },
        }
      }),
    }
  })
}

function sourcePath(file: LanguageModelV4FilePart, header: string): string | undefined {
  const meta = file.providerOptions?.sky
  for (const value of [meta?.attachmentPath, meta?.sourcePath]) if (typeof value === 'string' && value) return value
  // Older saved chats predate source metadata. Their read_file/upload header
  // still identifies a local source. A bare filename is not a reopenable path.
  return /^Saved copy: (.+)$/m.exec(header)?.[1] ?? /^File: (.+)$/m.exec(header)?.[1]
}

function inlineBytes(file: LanguageModelV4FilePart): number {
  if (file.data.type !== 'data') return 0
  return typeof file.data.data === 'string' ? file.data.data.length : Math.ceil(file.data.data.byteLength / 3) * 4
}

function attachments(prompt: LanguageModelV4Prompt): Attachment[] {
  const found: Attachment[] = []
  mapFiles(prompt, (file, key, header, position) => {
    const bytes = inlineBytes(file)
    const source = sourcePath(file, header)
    if (bytes && source) found.push({ key, file, source, ...position, bytes })
    return file
  })
  return found
}

function contentKey({ file, source }: Attachment): string {
  if (file.data.type !== 'data') return source
  const bytes = typeof file.data.data === 'string' ? Buffer.from(file.data.data, 'base64') : file.data.data
  return `${file.mediaType}:${pdfPage(file) ?? ''}:${createHash('sha256').update(bytes).digest('hex')}`
}

function recentImages(files: Attachment[], pending: Set<string>, pages: number, linked: number) {
  let room = IMAGE_REPLAY_BYTES
  const seen = new Set<string>()
  const keep = new Set<string>()
  for (const item of files.toReversed()) {
    if (!item.currentTurn || pending.has(item.key) || !item.file.mediaType.startsWith('image/')) continue
    if (item.bytes > room) {
      if (!item.earlier) break
      continue
    }
    const hash = contentKey(item)
    if (seen.has(hash)) continue
    if (item.earlier && pdfPage(item.file)) {
      if (!pages) continue
      pages--
    }
    if (item.earlier && isLinkedFolderImage(item.source, item.file)) {
      if (!linked) continue
      linked--
    }
    seen.add(hash)
    room -= item.bytes
    if (item.earlier) keep.add(item.key)
  }
  return keep
}

/**
 * Binary files are working input, not permanent prompt text. Keep the original
 * history for recovery; send references once a later model step exists. This
 * does not assert inspection: a step may have failed or deferred a batch member.
 */
export class AttachmentContext {
  private readonly state: { deferredAttachments?: string[] }
  private replayImages = true

  constructor(state: { deferredAttachments?: string[] } = {}) {
    this.state = state
  }

  prepare(prompt: LanguageModelV4Prompt) {
    const pending = new Set(this.state.deferredAttachments)
    const files = attachments(prompt)
    let pageSlots = PDF_PAGE_LIMIT
    let linkedSlots = LINKED_FOLDER_IMAGE_LIMIT
    for (const { file, key, source, earlier, rejected } of files) {
      if (rejected) pending.add(key)
      else if (!earlier && !pending.has(key) && pdfPage(file)) {
        if (pageSlots) pageSlots--
        else pending.add(key)
      } else if (!earlier && !pending.has(key) && isLinkedFolderImage(source, file)) {
        if (linkedSlots) linkedSlots--
        else pending.add(key)
      }
    }
    // Only a later read can satisfy a pending inspection. An older copy of the same file
    // must not undo the deferral and put the rejected bytes right back in the request.
    for (const [index, file] of files.entries()) {
      if (!pending.has(file.key)) continue
      const reread = files.some(
        (other, i) =>
          i > index &&
          other.earlier &&
          !pending.has(other.key) &&
          other.source === file.source &&
          contentKey(other) === contentKey(file),
      )
      if (reread) pending.delete(file.key)
    }
    if (pending.size || this.state.deferredAttachments) this.state.deferredAttachments = [...pending]
    const keep = this.replayImages ? recentImages(files, pending, pageSlots, linkedSlots) : new Set<string>()
    let referenced = 0
    const deferredFilenames: string[] = []
    const prepared = mapFiles(prompt, (file, key, header, { earlier }) => {
      const source = sourcePath(file, header)
      if (!source || !inlineBytes(file) || keep.has(key) || (!earlier && !pending.has(key))) return file
      const page = pdfPage(file)
      if (page) {
        const input = JSON.stringify({ path: source, page })
        const deferred = pending.has(key)
        if (deferred) deferredFilenames.push(basename(file.filename ?? source))
        else referenced++
        return {
          type: 'text',
          text: deferred
            ? `[PDF page ${page} image deferred to fit the request. This is not evidence of inspection. Use read_file ${input} with a focused question. If needed, retry originals=true separately.]`
            : `[Earlier PDF page ${page} image omitted. Keep recorded findings. To recheck, use read_file ${input} with a question or originals=true.]`,
        }
      }
      if (isLinkedFolderImage(source, file)) {
        const deferred = pending.has(key)
        if (deferred) deferredFilenames.push(basename(file.filename ?? source))
        else referenced++
        return {
          type: 'text',
          text: deferred
            ? `[Linked-folder preview ${JSON.stringify(source)} deferred to fit the request. This image still needs inspection. Call folder.read for this path separately and record the relevant facts before reading the next file.]`
            : `[Earlier linked-folder preview ${JSON.stringify(source)} omitted. Keep recorded findings; this reference alone is not evidence of inspection. To recheck, call folder.read again for this path.]`,
        }
      }
      if (pending.has(key)) {
        deferredFilenames.push(basename(file.filename ?? source))
        if (file.mediaType === 'application/pdf')
          return {
            type: 'text',
            text: `[Attachment ${JSON.stringify(file.filename ?? source)} (PDF), contents deferred because the request was too large. This file still needs inspection wherever later findings leave gaps. Use read_file with path ${JSON.stringify(source)} for numbered text, a focused question or a page. Follow nextCursor for complete coverage.]`,
          }
        return {
          type: 'text',
          text: `[Attachment ${JSON.stringify(file.filename ?? source)} (${file.mediaType}): contents deferred because the request was too large. This file still needs inspection. The original is preserved at ${JSON.stringify(source)}. If sent in a batch, inspect it separately. If it already failed on its own, do not request the same whole file again. Use other evidence, state what remains unverified and ask for a smaller excerpt if needed.]`,
        }
      }
      referenced++
      const reopen = file.mediaType.startsWith('image/')
        ? `Use read_image with images=[{"path":${JSON.stringify(source)}}] for a transcription or originals=true for visual verification.`
        : `Use read_file with path ${JSON.stringify(source)} to inspect details not already recorded.`
      return {
        type: 'text',
        text: `[Attachment ${JSON.stringify(file.filename ?? source)} (${file.mediaType}): earlier binary contents are not repeated in this request. Keep using recorded findings; this reference alone is not evidence of inspection. The original file and full history are preserved. ${reopen} Inspect large files one at a time and record the relevant facts before reading the next file.]`,
      }
    })
    return { prompt: prepared, referenced, deferred: deferredFilenames.length, deferredFilenames }
  }

  /** Drop optional replays before clearing text or deferring an uninspected file. */
  releaseEarlierImages(prompt: LanguageModelV4Prompt): boolean {
    if (!this.replayImages || !attachments(prompt).some((item) => item.earlier)) return false
    this.replayImages = false
    return true
  }

  /** Byte limits have a measurable shortfall. For token limits, try the newest file alone before deferring it. */
  reduce(prompt: LanguageModelV4Prompt, target: number | 'keep-newest' | 'all'): boolean {
    const files = attachments(prompt)
    const pending = new Set(this.state.deferredAttachments)
    let removed = 0
    for (const file of target === 'all' ? files : files.slice(0, -1)) {
      pending.add(file.key)
      removed += file.bytes
      if (typeof target === 'number' && removed >= target) break
    }
    if (removed) this.state.deferredAttachments = [...pending]
    return removed > 0
  }

  remaining(prompt: LanguageModelV4Prompt): string[] {
    return attachments(prompt).map(({ file, source }) => file.filename ?? source)
  }
}
