import { Fragment, type ReactNode } from 'react'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { objectKey, type ReplyObjects } from './objects.ts'

/** A recognized inline reference replaces its quote. Unquoted objects follow the reply. */
export function ObjectReply({ reply, children }: { reply?: ReplyObjects; children?: ReactNode }) {
  if (!reply) return children
  const remaining = new Map(reply.items)
  const inline = reply.parts?.every((part) => 'html' in part || remaining.has(objectKey(part)))
    ? reply.parts
    : undefined
  const parts = inline?.map((part, index) => {
    if ('html' in part) return <RenderedHtml key={'text-' + index} className="sky-body sky-rendered" html={part.html} />
    const key = objectKey(part)
    const content = remaining.get(key)
    if (!remaining.delete(key)) return null
    return <Fragment key={key}>{content}</Fragment>
  })
  return (
    <>
      {parts ?? children}
      {Array.from(remaining, ([key, content]) => (
        <Fragment key={key}>{content}</Fragment>
      ))}
    </>
  )
}
