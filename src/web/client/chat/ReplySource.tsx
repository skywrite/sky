import type { ReplySource as Source } from '#lib/needsResponse/replyChat.ts'
import { ServiceLogo } from '../day/ServiceLogo.tsx'
import './ReplySource.css'

/** The source of the question, separate from anything the owner has said in Chat. */
export function ReplySource({ source }: { source: Source }) {
  const { sender, topic, conversation, recommendation, picked, draft } = source
  const request = conversation.messages.find((message) => message.requested) ?? conversation.messages.at(-1)
  return (
    <section className="sky-chat-reply-source" aria-label={'Reply to ' + sender}>
      <div className="sky-chat-reply-byline">
        <ServiceLogo service={source.source} />
        <strong>{sender}</strong>
        {topic && <span>{topic}</span>}
      </div>
      {request && <p>{request.body}</p>}
      {(conversation.prior || conversation.messages.length > 1) && (
        <details>
          <summary>Original conversation</summary>
          {conversation.prior && <p>{conversation.prior}</p>}
          {conversation.messages.map(({ from, time, body }, i) => (
            <p key={i}>
              <strong>
                {from} · {time}
              </strong>
              {'\n'}
              {body}
            </p>
          ))}
        </details>
      )}
      {recommendation && (
        <>
          <div className="sky-chat-reply-byline">
            <img src="/favicon.png" alt="" />
            <strong>Sky’s Take</strong>
          </div>
          <p>{recommendation.take}</p>
          <details>
            <summary>What Sky checked</summary>
            <p>{recommendation.reason}</p>
          </details>
        </>
      )}
      {picked && (
        <p>
          <strong>Your answer</strong>
          {'\n'}
          {picked}
        </p>
      )}
      <details open={!recommendation}>
        <summary>
          Draft to {sender} · Version {draft.version}
        </summary>
        <p>{draft.text}</p>
      </details>
    </section>
  )
}
