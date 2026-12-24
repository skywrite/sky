import { readFile as readBytes } from 'node:fs/promises'
import * as path from 'node:path'
import { readFile, retainAttachment, toUserContent } from '#commands/lib/chat/fileTools.ts'
import type { ChatMessageFiles } from '#shared/models/Chat/ChatSession/mod.ts'
import type { ChatFileRef } from '#universal/ai/chatFiles.ts'
import type { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { ReferenceHost, ReferenceMaterial } from '../made/reference/createReferenceHost.ts'

/** What reading a message's reference files takes from the chat that got it. */
export interface ReferenceReading {
  host: Pick<ReferenceHost, 'material'>
  /** The notebook's root */
  notebook: string
  today: PlainDate
  attachmentsRoot: string
}

/** What one reference file gives a message. */
interface ReadReference {
  content: ChatMessageFiles['content']
  attachments: ChatMessageFiles['attachments']
  notes: NonNullable<ChatMessageFiles['notes']>
  /** The clips the message keeps for it: its own address, or the copies made of its files */
  links: ChatFileRef[]
  /** What it adds to the size of the message */
  bytes: number
}

const LEAVE = 'Make something new, and leave this as it is unless they ask you to change it.'

/** What the model is told ahead of the thing itself. */
function preface({ title, source, app }: ReferenceMaterial): string {
  const kept = `Reference file: ${JSON.stringify(title)}. The person keeps it to start new things from.`
  if (source.kind !== 'url') return `${kept} ${LEAVE}`
  return `${kept} It is in ${app}: ${source.url}\nOpen it with your tools before you make anything from it, to see how it is built and how it looks. ${LEAVE}`
}

/** Pages as Sky has drawn them, for what a model has to see or cannot read. Each points at the file it shows. */
async function drawn(pictures: ReferenceMaterial['pictures']): Promise<ReadReference['content']> {
  return Promise.all(
    pictures.map(async ({ picture, of }) => ({
      type: 'file' as const,
      data: (await readBytes(picture)).toString('base64'),
      mediaType: 'image/jpeg',
      filename: path.basename(of),
      providerOptions: { sky: { sourcePath: of, attachmentPath: of } },
    })),
  )
}

const sizeOf = (content: ReadReference['content']) =>
  content.reduce((total, part) => total + (part.type === 'file' ? Math.ceil((String(part.data).length * 3) / 4) : 0), 0)

/**
 * Turn a reference file on a message into what the model gets: a note's text, a file's contents, or the
 * address of something kept elsewhere, always with the word that it is there to start from and not to change.
 */
export async function readReference(clip: ChatFileRef, reading: ReferenceReading): Promise<ReadReference> {
  const material = await reading.host.material(clip)
  if ('refused' in material) throw new Error(material.refused)
  const { title, source, link } = material
  const read: ReadReference = {
    content: [{ type: 'text', text: preface(material) }],
    attachments: [],
    notes: [],
    links: link ? [{ name: title, url: link }] : [],
    bytes: 0,
  }
  if (source.kind === 'url') return read
  let pdfBytes = 0

  const options = {
    today: reading.today,
    attachmentsRoot: reading.attachmentsRoot,
    cwd: reading.attachmentsRoot,
    onAttachments: (added: ChatMessageFiles['attachments']) => read.attachments.push(...added),
  }
  if (source.kind === 'note') {
    const { output, document } = await readFile(
      { path: source.file },
      {
        ...options,
        notebook: {
          dir: reading.notebook,
          onRead: (paths, attachments) =>
            read.notes.push(...paths.map((each) => ({ path: each, attachments: attachments ?? [] }))),
        },
      },
    )
    if (!output.success) throw new Error(`${title}: ${output.error}`)
    if (document) read.content.push(...toUserContent(output, document))
    if (document?.kind === 'pdf') pdfBytes += output.bytes
    read.content.push(...(await drawn(material.pictures)))
    read.bytes = pdfBytes + sizeOf(read.content)
    return read
  }

  for (const file of source.files) {
    // One file goes by the title the person knows it by; several keep the names that tell them apart.
    const name = source.files.length === 1 ? `${title}${path.extname(file)}` : path.basename(file)
    const copy = { ...options, copyAs: name }
    const { output, document } = await readFile({ path: file }, copy)
    if (output.success && output.source === 'attachment' && document) {
      if (document.kind === 'pdf') pdfBytes += output.bytes
      read.content.push(...toUserContent({ ...output, path: output.attachmentPath }, document))
      read.links.push({ name, url: dayClip(reading.today, output.attachment) })
      continue
    }
    // A kind Sky cannot read, or too big to send whole: its pages as pictures say what it looks like.
    const pictures = material.pictures.filter(({ of }) => of === file)
    const why = output.success ? 'Sky could not read it.' : output.error
    if (pictures.length === 0) throw new Error(`${title}: ${why}`)
    const kept = await retainAttachment(file, copy)
    if (!kept) throw new Error(`${title}: Sky could not copy it for this chat.`)
    read.content.push(
      {
        type: 'text',
        text: `File: ${kept.path}\nIts text could not be read: ${why}\nThese are pictures of its pages.`,
      },
      ...(await drawn(pictures.map(({ picture }) => ({ picture, of: kept.path })))),
    )
    read.links.push({ name, url: dayClip(reading.today, kept.attachment.file) })
  }
  read.bytes = pdfBytes + sizeOf(read.content)
  return read
}

const dayClip = (day: PlainDate, file: string) => `/chat/files/${day.ymd}/${encodeURIComponent(file)}`
