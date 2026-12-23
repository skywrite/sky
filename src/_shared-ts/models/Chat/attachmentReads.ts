import * as path from 'node:path'
import { isRelativeAttachmentPath } from '#shared/models/Markdown/Document/attachment.ts'
import { Document } from '#shared/models/Markdown/mod.ts'
import { parseSlackConversation } from '#shared/models/Message/slack/parse.ts'
import { slackAttachmentFile } from '#shared/models/Message/slack/write.ts'
import parseTimePath from '#shared/nbfs/parseTimePath.ts'
import { isReferenceClip, splitChatFiles } from '#universal/ai/chatFiles.ts'
import { splitChatImages } from '#universal/ai/chatImages.ts'
import type { ConversationMessage } from './type.d.ts'

export type ReadFileInput = {
  path: string
  /** Notebook-relative path of the record that owns this attachment. */
  document?: string
}

export type AttachmentRead = {
  name: string
  source: string
  date?: string
  read_file: ReadFileInput
}

export function documentAttachmentReads(source: string, doc: Document): AttachmentRead[] {
  if (!isRelativeAttachmentPath(source)) return []
  const files = [...new Set(doc.attachments.map(({ file }) => file).filter(isRelativeAttachmentPath))]
  if (files.length === 0) return []
  const time = parseTimePath(source)
  const date = time?.kind === 'day' ? time.date.ymd : undefined
  const names = new Map<string, string>()
  if (doc.markdown.includes('[Original file]')) {
    try {
      for (const original of parseSlackConversation(doc.markdown).attachments) {
        const file = slackAttachmentFile(original)
        if (file) names.set(file, original.name)
      }
    } catch {
      // A hand-edited Slack section still has its recorded attachment filename.
    }
  }
  return files.map((file) => ({
    name: names.get(file) ?? path.basename(file),
    source,
    ...(date ? { date } : {}),
    read_file: { document: source, path: file },
  }))
}

/** A model-facing copy. The source note keeps its original frontmatter. */
export function withAttachmentInputs(doc: Document, reads: AttachmentRead[]): Document {
  const inputs = new Map(reads.map((read) => [read.read_file.path, read.read_file]))
  const attachments = (doc.yaml.attachments as unknown[]).map((row) => {
    if (!row || typeof row !== 'object' || !('file' in row) || typeof row.file !== 'string') return row
    const input = inputs.get(row.file)
    return input ? { ...row, read_file: input } : row
  })
  return new Document({ ...doc.yaml, attachments }, doc.markdown, doc.yamlError)
}

/** Uploads retain their display names and durable file links across turns and restores. */
export function conversationAttachmentReads(turns: readonly ConversationMessage[]): AttachmentRead[] {
  const reads: AttachmentRead[] = []
  for (const turn of turns) {
    const clips = turn.role === 'user' ? splitChatFiles(turn.content).files : splitChatImages(turn.content).images
    for (const clip of clips) {
      // A reference file is a note or an address of its own, not a copy kept with the day.
      if (isReferenceClip(clip)) continue
      const add = (name: string, url: string) =>
        reads.push({
          name,
          source: `Chat message${turn.when ? ` at ${turn.when}` : ''}`,
          date: url.split('/')[3],
          read_file: { path: url },
        })
      add(clip.name, clip.url)
      if (clip.markup) add(`Markup for ${clip.name}`, clip.markup.url)
    }
  }
  return reads
}
