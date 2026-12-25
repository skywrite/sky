import { ActionIcon, Button, Loader, Menu } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useEffect, useRef, useState } from 'react'
import { MAX_PROJECT_REPLIES } from '#lib/workstreams/captureTypes.ts'
import { onChatLinkClick } from '../chat/chatLinks.ts'
import { renderChatMarkdown } from '../chat/chatMarkdown.ts'
import { chatHref } from '../chat/routes.ts'
import { BuilderInterview } from '../conversation/BuilderInterview.tsx'
import { useEntryDictation } from '../day/useEntryDictation.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { useKeyboardFrame } from '../shell/useKeyboardFrame.ts'
import { CaptureReview } from './CaptureReview.tsx'
import { changeRequest, combinedReply, documentQuestion } from './captureWizard.ts'
import { DiscardDraftDialog } from './DiscardDraftDialog.tsx'
import { ProjectComposer } from './ProjectComposer.tsx'
import { ProjectDocumentsPicker } from './ProjectDocumentsPicker.tsx'
import { ProjectProgress } from './ProjectProgress.tsx'
import { useCaptureFlow, type CaptureFlow } from './useCaptureFlow.ts'
import '../agents/NewAgent.css'
import '../agents/AgentsMain.css'
import '../collections/CollectionsMain.css'
import './WorkstreamCapture.css'

const examples = [
  ['Launch a pilot', 'Get our first ten customers using the product and learn what would make them stay.'],
  [
    'Renegotiate an agreement',
    'Understand our options, agree on terms and keep a good relationship with our supplier.',
  ],
  ['Move to a new home', 'Get the keys, finish the repairs and move in before our current lease ends.'],
]
type DiscardTarget = Parameters<CaptureFlow['discard']>[0]
type ResumeDraft = (id: string, parentId?: string) => void

function Intro({
  flow,
  resume,
  onDiscard,
  composer,
}: {
  flow: CaptureFlow
  resume: ResumeDraft
  onDiscard: (target: DiscardTarget) => void
  composer: React.ReactNode
}) {
  const { data, update, recent, disabled, content } = flow
  return (
    <>
      <h1>What would you like to accomplish?</h1>
      {composer}
      {!content && !!recent.length && (
        <details className="project-drafts" open>
          <summary>Continue a draft</summary>
          {recent.map((row) => (
            <div className="project-draft-row" key={row.id}>
              <button className="builder-link" disabled={disabled} onClick={() => resume(row.id, row.parentId)}>
                {row.title}
              </button>
              <Button
                size="sm"
                variant="danger-quiet"
                aria-label={`Discard draft “${row.title}”`}
                disabled={disabled}
                onClick={() => onDiscard(row)}
              >
                Discard…
              </Button>
            </div>
          ))}
        </details>
      )}
      {!content && (
        <details className="builder-inspiration" open={!recent.length}>
          <summary>Examples</summary>
          {examples.map(([title, outcome]) => (
            <section className="builder-idea" key={title}>
              <button disabled={disabled} onClick={() => update(changeRequest(data, outcome), [])}>
                <span>
                  <strong>{title}</strong>
                  {outcome}
                </span>
                <span aria-hidden="true">→</span>
              </button>
            </section>
          ))}
        </details>
      )}
    </>
  )
}

function Evidence({ flow, expanded = false }: { flow: CaptureFlow; expanded?: boolean }) {
  const { data: d } = flow
  if (d.documentsChanged)
    return <p className="project-attachments-changed">I’ll check your updated selection before you review the brief.</p>
  const sources = d.response?.sources.filter((s) => !d.documents.exclude.includes(s.path)) ?? []
  if (!sources.length) return null
  return (
    <details className="project-evidence" open={expanded && sources.length <= 3}>
      <summary>
        {sources.length} {sources.length === 1 ? 'source' : 'sources'}{' '}
        {d.response?.contextLimited ? '· excerpts reviewed' : ''}
      </summary>
      {sources.map((s) => (
        <div key={s.id}>
          <a href={chatHref(s.path) ?? fileHref(s.path)} target="_blank" rel="noreferrer">
            {s.label} ↗
          </a>
          {s.date && <time>{s.date}</time>}
          {s.reason && <p>{s.reason}</p>}
          {s.quote && <q>{s.quote}</q>}
        </div>
      ))}
    </details>
  )
}

function Reply({ text }: { text?: string }) {
  if (!text) return null
  return (
    <div onClick={onChatLinkClick}>
      <RenderedHtml className="sky-rendered" html={renderChatMarkdown(text)} />
    </div>
  )
}

function Documents({ flow, inactive }: { flow: CaptureFlow; inactive: boolean }) {
  const { data: d, submit } = flow
  return (
    <div className="sky-turn project-gather">
      <div className="sky-who">sky</div>
      <div className="sky-body">
        <Reply text={d.response?.reply || d.understanding} />
        <Evidence flow={flow} expanded />
        {!d.documentsChanged && d.missing.length > 0 && (
          <>
            <p>Still missing</p>
            <ul>
              {d.missing.map((m, i) => (
                <li key={i}>{m}</li>
              ))}
            </ul>
          </>
        )}
        <h1>{documentQuestion(d)}</h1>
      </div>
      <div className="builder-links">
        <ProjectDocumentsPicker flow={flow} placement="conversation" inactive={inactive} />
        <Button variant="primary" disabled={inactive} onClick={() => void submit(true)}>
          Review brief
        </Button>
      </div>
    </div>
  )
}

function message(text: string) {
  return <RenderedHtml className="sky-rendered" html={renderChatMarkdown(text)} />
}

export function WorkstreamCapture(props: Parameters<typeof useCaptureFlow>[0] & { resume: ResumeDraft }) {
  const flow = useCaptureFlow(props)
  const { data: d, update, disabled, loading, thinking, saving, submit, manual, exit, error, issue } = flow
  const review = d.step === 'review'
  const first = d.step === 'intro'
  const dictation = useEntryDictation({ endpoint: '/agents/_api/dictation' }, !review && !thinking)
  const question = d.response?.question
  const interview = review && !!d.response
  useKeyboardFrame()
  const compact = !!useMediaQuery('(max-width: 1179px)')
  const [folded, fold] = useState(false)
  const [drawer, openDrawer] = useState(false)
  const [discardTarget, setDiscardTarget] = useState<DiscardTarget | null>(null)
  const canLeave = !saving && !flow.preparing && !dictation.active
  const hasDraft = !first && !review && !!d.response && !!(d.title || d.outcome)
  const progress = hasDraft && (compact ? drawer : !folded)
  const value = combinedReply(d)
  const choices = d.choices ?? []
  const select = (v: string) => {
    const next = choices.includes(v) ? choices.filter((c) => c !== v) : question?.multiple ? [...choices, v] : [v]
    update({ choices: next }, [])
  }
  useEffect(() => {
    if (!hasDraft) openDrawer(false)
  }, [hasDraft])
  const page = useRef<HTMLDivElement>(null)
  const heading = d.parentId ? 'New Sub-project' : 'New Project'
  const draftName = (d.title.trim() || d.intent.trim()).slice(0, 110)
  useEffect(() => {
    document.title = ['sky', draftName, heading].filter(Boolean).join(' · ')
  }, [draftName, heading])
  useEffect(() => {
    const el = page.current
    if (el) el.scrollTop = first ? 0 : el.scrollHeight
  }, [first, d.answers.length, thinking, review])
  const back = () => update({ step: interview ? 'conversation' : 'intro' }, [])
  const inactive = disabled || !!dictation.active || flow.files.length > 0
  const composer = <ProjectComposer flow={flow} dictation={dictation} />
  const alert =
    error || issue ? (
      <div className="builder-failure">
        <p role="alert">{error || issue}</p>
        {error && !loading && (
          <div className="builder-links">
            <Button disabled={inactive} onClick={() => void flow.retry()}>
              Retry
            </Button>
            <button className="builder-link" disabled={inactive} onClick={manual}>
              Edit brief myself
            </button>
          </div>
        )}
      </div>
    ) : null
  return (
    <main className="sky-main" data-conversation="true">
      <div className="sky-builder project-builder" data-review={review || undefined}>
        <header className="sky-head sky-chat-head">
          <Button size="sm" className="sky-chat-back" disabled={!canLeave} onClick={() => void exit()}>
            ‹ Projects
          </Button>
          {!review && <div className="sky-title">{heading}</div>}
          {hasDraft && !progress && (
            <button
              className="builder-link project-show-draft"
              aria-label="Show project draft"
              onClick={() => (compact ? openDrawer(true) : fold(false))}
            >
              Draft ›
            </button>
          )}
          <div className="sky-tabs">
            {review ? (
              <Button size="sm" disabled={inactive} onClick={back}>
                {interview ? '‹ Back to interview' : '‹ Edit request'}
              </Button>
            ) : !first && question && !thinking && !error ? (
              <Button size="sm" disabled={inactive} onClick={() => void submit(true)}>
                Review brief
              </Button>
            ) : null}
            {flow.hasCurrentDraft && (
              <Menu position="bottom-end" shadow="md" width={200}>
                <Menu.Target>
                  <ActionIcon size="lg" aria-label="Draft options" title="Draft options" disabled={!canLeave}>
                    ⋯
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item onClick={() => void exit()}>Save and exit</Menu.Item>
                  <Menu.Item className="sky-menu-danger" onClick={() => setDiscardTarget('current')}>
                    Discard draft…
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            )}
          </div>
        </header>
        {discardTarget && (
          <DiscardDraftDialog
            title={discardTarget === 'current' ? draftName || 'Untitled project' : discardTarget.title}
            busy={saving}
            close={() => setDiscardTarget(null)}
            discard={() => flow.discard(discardTarget)}
          />
        )}
        {loading ? (
          error ? (
            alert
          ) : (
            <p role="status">Opening your draft…</p>
          )
        ) : review ? (
          <CaptureReview flow={flow} />
        ) : first && !thinking ? (
          <div className="sky-scroll builder-page" ref={page}>
            <div className="builder-question builder-intro">
              <Intro flow={flow} resume={props.resume} composer={composer} onDiscard={setDiscardTarget} />
              {alert}
            </div>
          </div>
        ) : (
          <div className="sky-split">
            <div className="sky-split-main">
              <div className="sky-chat-viewport">
                <div className="sky-scroll builder-page" ref={page}>
                  <div className="builder-question project-interview">
                    <BuilderInterview
                      kind="project"
                      disabled={inactive}
                      request={{ text: message(d.intent), label: 'Change request', edit: back }}
                      exchanges={d.answers.map((a, i) => ({
                        prompt: (
                          <>
                            <Reply text={a.reply} />
                            {a.question}
                          </>
                        ),
                        answer: message(a.answer),
                        edit: () => flow.revise(i),
                      }))}
                      question={
                        question
                          ? {
                              prompt: question.prompt,
                              context: (
                                <>
                                  <Reply text={d.response?.reply || d.response?.understanding} />
                                  <Evidence flow={flow} />
                                </>
                              ),
                              choices: thinking ? [] : question.choices,
                              multiple: question.multiple,
                              selected: choices,
                              choose: select,
                            }
                          : undefined
                      }
                    >
                      {!first && !thinking && !question && d.response && <Documents flow={flow} inactive={inactive} />}
                      {thinking && value && (
                        <div className="sky-turn sky-turn-user">
                          <div className="sky-bubble">
                            <div className="sky-bubble-text">{message(value)}</div>
                          </div>
                        </div>
                      )}
                    </BuilderInterview>
                    {thinking && (
                      <div className="builder-links">
                        <span role="status">
                          <Loader size={16} />
                          {first || d.documentsChanged ? 'Looking through relevant documents…' : 'Updating your brief…'}
                        </span>
                        <button className="builder-link" onClick={flow.cancel}>
                          Cancel
                        </button>
                      </div>
                    )}
                    {!thinking && alert}
                  </div>
                </div>
              </div>
              {!first &&
                !thinking &&
                (d.answers.length < MAX_PROJECT_REPLIES ? (
                  composer
                ) : (
                  <p className="builder-limit">Review the brief to continue editing your project.</p>
                ))}
            </div>
            {progress && (
              <ProjectProgress flow={flow} compact={compact} close={() => (compact ? openDrawer(false) : fold(true))} />
            )}
          </div>
        )}
      </div>
    </main>
  )
}
