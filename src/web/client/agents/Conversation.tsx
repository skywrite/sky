import { ActionIcon, Button, Loader, Modal } from '@mantine/core'
import { Fragment, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentChat, AgentMessage } from '#lib/agents/assignments.ts'
import type { ChatObserver, ChatProgress } from '#lib/agents/chatStream.ts'
import { documentExtensions } from '#lib/agents/document.ts'
import { Paperclip } from '../chat/chatFiles.tsx'
import { ComposerEditor, type ComposerEditorHandle } from '../chat/composerEditor.tsx'
import { useComposerRoom } from '../chat/useComposerRoom.ts'
import { DictationInput } from '../day/DictationInput.tsx'
import { EntryMicrophone } from '../day/EntryMicrophone.tsx'
import { useEntryDictation } from '../day/useEntryDictation.ts'
import { lexInline, plainText } from '../editor/wysiwyg/lexer.ts'
import { inPlace } from '../shell/inPlace.ts'
import { InlineViewCard } from '../views/InlineViewCard.tsx'
import { SplitViewCanvas } from '../views/SplitViewCanvas.tsx'
import { AgentMarkdown } from './AgentMarkdown.tsx'
import { chatPicture } from './pictures.ts'
import { agentAppHref } from './routes.ts'
import { useDocument } from './useDocument.ts'
import './Conversation.css'

type Activity = Extract<ChatProgress, { type: 'activity' }>['activity']
const status: Record<Activity, string> = {
  reading: 'Reading current work…',
  work: 'Checking saved work…',
  folders: 'Checking linked folders…',
  history: 'Checking earlier messages…',
  workspace: 'Checking saved files…',
  day: 'Checking notebook plans…',
  document: 'Reading the shared document…',
  checking: 'Double-checking with the coding harness…',
  preparing: 'Preparing the request…',
  replying: 'Replying…',
  retrying: 'Reconnecting…',
}

interface Props {
  name: string
  role: string
  notebook?: string
  share: () => void
  chat: AgentChat
  visible: boolean
  disabled: boolean
  send: (message: AgentMessage, observe: ChatObserver) => Promise<boolean>
  earlier: (before: string) => Promise<void>
  workHref: (id: string) => string
  open: (id: string) => void
  onNavigate?: (to: string) => void
  children: ReactNode
}

function ChatPicture({ agent, turn, onLoad }: { agent: string; turn: AgentChat['turns'][number]; onLoad: () => void }) {
  const [failed, setFailed] = useState(false)
  const image = turn.image
  if (!image) return null
  if (image.status === 'creating')
    return (
      <p role="status">
        <Loader size={14} /> Creating {image.title}…
      </p>
    )
  if (image.status === 'failed')
    return (
      <p role="alert">
        Couldn’t create “{image.title}”. Check the OpenAI connection and daily limits in Profile, then request a new
        image.
      </p>
    )
  const { src, download } = chatPicture(agent, turn.requestId, image.title)
  if (failed)
    return (
      <p role="alert">
        Couldn’t load “{image.title}”. Check that the agent is running.{' '}
        <Button onClick={() => setFailed(false)}>Try again</Button>
      </p>
    )
  return (
    <figure className="sky-agent-picture">
      <a href={src} target="_blank" rel="noopener noreferrer" aria-label={'Open ' + image.title}>
        <img src={src} alt={image.title} onError={() => setFailed(true)} onLoad={onLoad} />
      </a>
      <figcaption>
        <span>{image.title}</span>
        <a href={src} download={download}>
          Download PNG
        </a>
      </figcaption>
    </figure>
  )
}

function Question({ text, file }: { text: string; file?: string }) {
  return (
    <div className="sky-turn sky-turn-user">
      <div className="sky-question">
        <div className="sky-bubble">
          {file && (
            <div className="sky-agent-file">
              <Paperclip />
              {file}
            </div>
          )}
          <div className="sky-bubble-text">{text}</div>
        </div>
      </div>
    </div>
  )
}

export function Conversation({
  name,
  role,
  notebook,
  share,
  chat,
  visible,
  disabled,
  send,
  earlier,
  workHref,
  open,
  onNavigate,
  children,
}: Props) {
  const { turns, selected, before } = chat
  const zone = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<ComposerEditorHandle>(null)
  const attempt = useRef<AgentMessage | null>(null)
  const [draft, setDraft] = useState('')
  const [partial, setPartial] = useState('')
  const [activity, setActivity] = useState<Activity>('replying')
  const [sending, setSending] = useState(false)
  const [loading, setLoading] = useState(false)
  const [expandedTurnId, setExpandedTurnId] = useState<string | null>(null)
  const file = useDocument(!!chat.acceptsDocuments)
  const dictation = useEntryDictation({ endpoint: '/agents/_api/dictation' }, visible)
  const [feedback, setFeedback] = useState(false)
  const voice = { name: 'message', text: draft, setText: change, limit: feedback ? 4000 : 12000 }
  const contract = /\b(contracts?|legal|lawyer|counsel)\b/i.test(role)
  const blockSend = sending || disabled || file.reading || !!file.preview || dictation.active
  const suggestedRequest = contract
    ? 'Prepare a private contract review. Flag risks, propose redlines and explain the impact of each change.'
    : 'Review this document and summarize what needs my attention.'
  const suggested = useRef(false)
  const attachButton = (
    <Button variant="secondary" leftSection={<Paperclip />} disabled={blockSend || !!file.attached} onClick={file.pick}>
      {contract ? 'Attach a contract' : 'Attach a document'}
    </Button>
  )
  const [target, setTarget] = useState<AgentMessage['replyTo']>()
  const active =
    selected && (selected.steeringRevision || ['review', 'waiting'].includes(selected.status))
      ? { id: selected.id, revision: selected.steeringRevision ?? selected.revision }
      : undefined
  const stale = !!target && (target.id !== active?.id || target.revision !== active.revision)
  const last = turns.at(-1)?.requestId
  const latestViewTurnId = turns.findLast((turn) => Boolean(turn.view))?.requestId ?? null
  const prevLatestViewRef = useRef<string | null>(latestViewTurnId)
  useEffect(() => {
    if (latestViewTurnId && latestViewTurnId !== prevLatestViewRef.current && expandedTurnId !== null) {
      setExpandedTurnId(latestViewTurnId)
    }
    prevLatestViewRef.current = latestViewTurnId
  }, [latestViewTurnId, expandedTurnId])
  const expandedTurn = expandedTurnId ? turns.find((turn) => turn.requestId === expandedTurnId && turn.view) : undefined
  const lastForProject = new Map(turns.filter((turn) => turn.workId).map((turn) => [turn.workId, turn]))
  const latestWork = selected && lastForProject.get(selected.id)
  const tooLong = draft.trim().length > voice.limit
  const nearEnd = useRef(true)
  const anchor = useRef<{ id: string; height: number; top: number } | undefined>(undefined)
  useComposerRoom(zone)

  useLayoutEffect(() => {
    const el = list.current
    if (!visible || !el) return
    if (anchor.current && anchor.current.id !== turns[0]?.requestId) {
      el.scrollTop = anchor.current.top + el.scrollHeight - anchor.current.height
      anchor.current = undefined
    }
  }, [turns, visible])
  useLayoutEffect(() => {
    const el = list.current
    if (!visible || !el) return
    el.scrollTop = el.scrollHeight
    nearEnd.current = true
  }, [last, visible, sending])
  useLayoutEffect(() => {
    const el = list.current
    if (visible && sending && el && nearEnd.current) el.scrollTop = el.scrollHeight
  }, [visible, sending, partial, activity])
  useLayoutEffect(() => {
    const el = list.current
    if (visible && el && nearEnd.current) {
      const card = el.querySelector<HTMLElement>('.sky-assignment-review')
      // Start a long draft at its heading, even when the previous progress note was one line.
      if (card && card.offsetHeight > el.clientHeight) card.scrollIntoView({ block: 'start' })
      else el.scrollTop = el.scrollHeight
    }
  }, [visible, selected?.revision, selected?.preview?.summary, selected?.preview?.question])

  function change(text: string) {
    suggested.current = false
    setDraft(text)
  }

  async function submit() {
    const text = (input.current?.content() ?? draft).trim()
    if (!text || blockSend || text.length > voice.limit || stale || (feedback && (!target || file.attached))) return
    const previous = attempt.current
    if (
      !previous ||
      previous.text !== text ||
      !!previous.asFeedback !== feedback ||
      previous.document !== file.attached ||
      previous.replyTo?.id !== target?.id ||
      previous.replyTo?.revision !== target?.revision
    )
      attempt.current = {
        requestId: crypto.randomUUID(),
        text,
        replyTo: target,
        document: file.attached,
        asFeedback: feedback || undefined,
      }
    setSending(true)
    setPartial('')
    setActivity('replying')
    const sent = await send(attempt.current!, (event) => {
      if (event.type === 'activity') setActivity(event.activity)
      else {
        setActivity('replying')
        setPartial((current) => (event.type === 'text-reset' ? event.text : current + event.text))
      }
    })
    if (sent) {
      file.clear()
      setDraft('')
      setFeedback(false)
      setTarget(undefined)
      attempt.current = null
    }
    setSending(false)
  }

  async function sendDirect(text: string) {
    const trimmed = text.trim()
    if (!trimmed || blockSend || trimmed.length > voice.limit) return
    attempt.current = { requestId: crypto.randomUUID(), text: trimmed }
    setSending(true)
    setPartial('')
    setActivity('replying')
    const sent = await send(attempt.current, (event) => {
      if (event.type === 'activity') setActivity(event.activity)
      else {
        setActivity('replying')
        setPartial((current) => (event.type === 'text-reset' ? event.text : current + event.text))
      }
    })
    if (sent) attempt.current = null
    setSending(false)
  }

  return (
    <div className="sky-agent-chat-stage" data-split={expandedTurn ? 'true' : undefined} hidden={!visible}>
      <div className="sky-agent-chat">
        <div className="sky-chat-viewport">
          <div
            className="sky-scroll sky-agent-messages"
            ref={list}
            onScroll={(event) => {
              const el = event.currentTarget
              nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
            }}
          >
            {before && (
              <Button
                variant="subtle"
                loading={loading}
                onClick={async () => {
                  const el = list.current!
                  anchor.current = { id: before, height: el.scrollHeight, top: el.scrollTop }
                  setLoading(true)
                  await earlier(before)
                  setLoading(false)
                }}
              >
                Earlier messages
              </Button>
            )}
            {!turns.length && !selected && !sending && (
              <div className="sky-agent-chat-start">
                <h2>Hi, I’m {name}.</h2>
                <p>
                  {contract
                    ? 'Have a contract in mind? I’ll flag the terms I’d push back on and explain why.'
                    : role + ' · What would you like to work on first?'}
                </p>
                <div className="sky-agent-welcome-actions">
                  {attachButton}
                  <button className="sky-agent-back" onClick={share}>
                    Share a collection
                  </button>
                </div>
              </div>
            )}
            {turns.map((turn) => {
              const work = turn.workId && chat.items.find((item) => item.id === turn.workId)
              return (
                <Fragment key={turn.requestId}>
                  {turn.question && <AgentMarkdown className="sky-turn sky-body" text={turn.question} />}
                  <Question text={turn.text} file={turn.documentName} />
                  <AgentMarkdown className="sky-turn sky-body" text={turn.reply} />
                  {turn.view && (
                    <InlineViewCard
                      title={turn.view.title ?? 'Interactive View'}
                      endpoint={`/agents/_api/${encodeURIComponent(chat.agent)}/chat/${encodeURIComponent(turn.requestId)}/view`}
                      savePayload={{
                        title: turn.view.title ?? `${name} View`,
                        ownerKey: chat.agent,
                        ownerName: name,
                        code: turn.view.code,
                        data: turn.view.data,
                        photos: turn.view.photos,
                      }}
                      expanded={expandedTurn?.requestId === turn.requestId}
                      onExpand={() => setExpandedTurnId((cur) => (cur === turn.requestId ? null : turn.requestId))}
                      onOpenApp={onNavigate}
                      onSubmitAnswer={(answer) => void sendDirect(answer.text)}
                    />
                  )}
                  {turn.savedApp && (
                    <a
                      className="sky-agent-app-link"
                      href={agentAppHref(chat.agent, turn.savedApp.slug)}
                      onClick={(event) => {
                        if (onNavigate) inPlace(event, () => onNavigate(agentAppHref(chat.agent, turn.savedApp!.slug)))
                      }}
                    >
                      <span>Open App · {turn.savedApp.title}</span>
                      <span aria-hidden="true">→</span>
                    </a>
                  )}
                  {turns.length === 1 &&
                    contract &&
                    !selected &&
                    !turn.image &&
                    !turn.documentName &&
                    !file.attached &&
                    !sending &&
                    !before && <div className="sky-agent-welcome-actions">{attachButton}</div>}
                  {turn.image && (
                    <ChatPicture
                      agent={chat.agent}
                      turn={turn}
                      onLoad={() => {
                        const el = list.current
                        if (el && nearEnd.current) el.scrollTop = el.scrollHeight
                      }}
                    />
                  )}
                  {turn === latestWork && !selected?.steeringRevision
                    ? children
                    : work &&
                      work.id !== selected?.id &&
                      lastForProject.get(work.id) === turn && (
                        <a
                          className="sky-agent-work-link"
                          href={workHref(work.id)}
                          onClick={(event) => inPlace(event, () => open(work.id))}
                        >
                          {work.title} · {plainText(lexInline(work.summary))}
                        </a>
                      )}
                </Fragment>
              )
            })}
            {selected && (!latestWork || selected.steeringRevision) && children}
            {sending && (
              <>
                <Question text={attempt.current!.text} file={attempt.current?.document?.name} />
                {partial && <AgentMarkdown className="sky-turn sky-body" text={partial} />}
                <p role="status">
                  <Loader size={14} /> {activity === 'replying' ? name + ' is replying…' : status[activity]}
                </p>
              </>
            )}
          </div>
        </div>
        <div className="sky-composer-zone" ref={zone}>
          {stale ? (
            <div role="alert">
              The work changed while you were writing. Check it before sending.{' '}
              <Button
                onClick={() => {
                  setFeedback(feedback && !!selected?.steeringRevision)
                  setTarget(active)
                }}
              >
                {active ? 'Use latest version' : 'Continue in chat'}
              </Button>
            </div>
          ) : (
            active &&
            !sending && (
              <div className="sky-chat-draft-status">
                {feedback ? 'Feedback for ' : target ? 'Reply about ' : 'Latest work · '}
                {selected?.title}
                <Button
                  variant="subtle"
                  size="compact-sm"
                  disabled={blockSend || (!!file.attached && !!selected?.steeringRevision && !target)}
                  onClick={() => {
                    setFeedback(!target && !!selected?.steeringRevision)
                    setTarget(target ? undefined : active)
                    input.current?.focusEnd()
                  }}
                >
                  {target ? 'Back to chat' : selected?.steeringRevision ? 'Give feedback' : 'Reply about this'}
                </Button>
              </div>
            )
          )}
          <input
            hidden
            type="file"
            ref={file.picker}
            accept={documentExtensions.join(',')}
            aria-label="Choose a document"
            onChange={(event) => {
              void file.select(Array.from(event.currentTarget.files ?? []))
              event.currentTarget.value = ''
            }}
          />
          {file.reading && <div role="status">Reading document…</div>}
          {file.error && <div role="alert">{file.error}</div>}
          {file.needsUpdate && (
            <div role="alert">
              {name} needs a Sky update to read attachments. You can paste an excerpt in the meantime.{' '}
              {notebook && (
                <a href={notebook + 'settings/about'} target="_blank" rel="noopener noreferrer">
                  Check for updates
                </a>
              )}
            </div>
          )}
          {file.attached && !sending && (
            <div className="sky-agent-file">
              <button className="sky-agent-back" onClick={() => file.show(file.attached)}>
                <Paperclip />
                {file.attached.name}
              </button>
              <button
                className="sky-agent-back"
                onClick={() => {
                  if (suggested.current && draft === suggestedRequest) change('')
                  file.clear()
                }}
              >
                Remove
              </button>
            </div>
          )}
          {file.preview && visible && (
            <Modal opened title={file.preview.name} size="lg" onClose={() => file.show(undefined)}>
              <p>
                When you send your message, {name} will receive this text and the filename. Check for missing tables or
                formatting.
              </p>
              <pre className="sky-agent-file-preview">{file.preview.text}</pre>
              <div className="sky-agent-welcome-actions">
                {!file.attached && (
                  <Button variant="subtle" onClick={() => file.show(undefined)}>
                    Cancel
                  </Button>
                )}
                <Button
                  variant="primary"
                  onClick={() => {
                    if (!file.attached) {
                      file.setAttached(file.preview)
                      if (!draft.trim()) {
                        change(suggestedRequest)
                        suggested.current = true
                      }
                    }
                    file.show(undefined)
                  }}
                >
                  {file.attached ? 'Done' : 'Attach text'}
                </Button>
              </div>
            </Modal>
          )}
          {!dictation.active && dictation.error && <div role="alert">{dictation.error}</div>}
          {tooLong && <div role="alert">Shorten your message to {feedback ? '4,000' : '12,000'} characters.</div>}
          <div className="sky-composer-shell">
            <div className="sky-composer-row">
              <ActionIcon
                variant="secondary"
                aria-label="Attach document"
                title="Attach document"
                onClick={file.pick}
                disabled={blockSend || !!file.attached || feedback}
              >
                <Paperclip />
              </ActionIcon>
              {dictation.active ? (
                <DictationInput dictation={dictation} field={voice} />
              ) : (
                <>
                  <div className="sky-input">
                    <ComposerEditor
                      ref={input}
                      text={sending ? '' : draft}
                      placeholder={'Message ' + name}
                      disabled={sending}
                      onText={change}
                      onFiles={(files) => {
                        if (!blockSend && !feedback) void file.select(files)
                      }}
                      onSubmit={() => void submit()}
                    />
                  </div>
                  <EntryMicrophone
                    phase="idle"
                    subject="message"
                    hasText={!!draft.trim()}
                    disabled={blockSend || draft.length >= voice.limit}
                    onClick={() => dictation.toggle(voice)}
                  />
                </>
              )}
              <ActionIcon
                variant="primary"
                aria-label={feedback ? 'Send feedback' : 'Send'}
                loading={sending}
                disabled={blockSend || !draft.trim() || tooLong || stale}
                onClick={() => void submit()}
              >
                ↑
              </ActionIcon>
            </div>
          </div>
        </div>
      </div>
      {expandedTurn?.view && (
        <SplitViewCanvas
          key={expandedTurn.requestId}
          title={expandedTurn.view.title ?? 'Interactive View'}
          endpoint={`/agents/_api/${encodeURIComponent(chat.agent)}/chat/${encodeURIComponent(expandedTurn.requestId)}/view`}
          savePayload={{
            title: expandedTurn.view.title ?? `${name} View`,
            ownerKey: chat.agent,
            ownerName: name,
            code: expandedTurn.view.code,
            data: expandedTurn.view.data,
            photos: expandedTurn.view.photos,
          }}
          onClose={() => setExpandedTurnId(null)}
          onOpenApp={onNavigate}
          onSubmitAnswer={(answer) => void sendDirect(answer.text)}
        />
      )}
    </div>
  )
}
