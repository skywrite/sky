import { appOf } from '#lib/made/reference/appOf.ts'
import { type ChatFileRef, referenceIdOf } from '#universal/ai/chatFiles.ts'
import { coverOf } from '../made/reference/items.ts'
import { useReferences } from '../made/reference/useReferences.ts'
import { ChatFileIcon } from './chatFileIcon.tsx'
import './ReferenceChip.css'

/** A reference file on a message: recognized by its picture, and opened where it lives. */
export function ReferenceChip({ name, url }: Pick<ChatFileRef, 'name' | 'url'>) {
  const { items } = useReferences(false)
  const id = referenceIdOf(url)
  const item = items?.find((each) => (id ? each.id === id : each.link === url))
  const cover = item && coverOf(item)
  const words = (
    <>
      {cover ? <img className="sky-ref-clip" src={cover.small} alt="" /> : <ChatFileIcon file={{ name: '' }} />}
      <span className="sky-chat-file-label">
        <span className="sky-chat-file-name" title={name}>
          {name}
        </span>
        <span className="sky-chat-file-meta">
          {item?.kind ?? (id ? 'Reference file' : url.startsWith('/') ? 'Note' : appOf(url).word)}
        </span>
      </span>
    </>
  )
  // Until the message is sent it has no address of its own: there is nothing to open yet.
  return id ? (
    <span className="sky-chat-file-content">{words}</span>
  ) : (
    <a href={url} target="_blank" rel="noopener noreferrer" title={`Open ${name}`}>
      {words}
    </a>
  )
}
