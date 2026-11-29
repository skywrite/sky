import { ActionIcon, Button, Menu, Modal, TextInput } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import { hasSkyQuestions, isSkyReflection } from '#lib/journal/suggestions.ts'
import type { JournalAction, ReflectionQuestion } from '#lib/journal/types.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { MarkdownEditor, type MarkdownWriter } from '../editor/markdownEditor.tsx'
import { fileHref } from '../explorer/explorer.tsx'
import type { JournalRoute } from './journalRoutes.ts'
import { ReflectionTodo } from './ReflectionTodo.tsx'
import { SkyQuestions } from './SkyQuestions.tsx'
import { journalRequest as api, useJournal } from './useJournal.ts'
import { useJournalCursor } from './useJournalCursor.ts'
import './journal.css'

export function JournalMain({
  route,
  search,
  navigate,
}: {
  route: JournalRoute
  search: string
  navigate(to: string, replace?: boolean): void
}) {
  const { view, error: readError, reload } = useJournal(route.day)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [customTitle, setCustomTitle] = useState('')
  const [todo, setTodo] = useState<{ key: string; answer: string } | null>(null)
  const [addedTodo, setAddedTodo] = useState('')
  const [dismissed, setDismissed] = useState<{ topic: string; question: string } | null>(null)
  const [draft, setDraft] = useState<{ key: string; written: boolean } | null>(null)
  const writer = useRef<MarkdownWriter | null>(null)
  const started = useRef(false)
  const requestedPreparation = useRef(false)
  const focus = useRef<HTMLHeadingElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const session = view?.session
  const { topic, question, previous, next, nextTopic, firstSky, waitingForSky, select, remember } = useJournalCursor(
    session,
    route,
    search,
    navigate,
    setError,
  )
  const key = `${session?.id}/${topic?.id}/${question?.id}`
  const needsSky = Boolean(session && !hasSkyQuestions(session))
  const skyDestination = firstSky
    ? { topic: firstSky.id, question: firstSky.questions.find((q) => !q.dismissed)?.id }
    : topic && { topic: topic.id, question: question?.id, waitForSky: true }
  const following = (step: typeof next | undefined) =>
    needsSky && (!step || (topic?.staple && !step.staple)) ? skyDestination : step
  const upNext = following(next)
  const skyIsNext = Boolean(topic?.staple && upNext && (upNext === skyDestination || upNext.topic === firstSky?.id))
  const written =
    draft?.key === key ? draft.written : Boolean(topic && question && view?.answers[topic.id]?.[question.id]?.trim())
  const dismissedQuestions = topic?.questions.filter((item) => item.dismissed) ?? []
  const operation = session?.operation
  const running = operation?.status === 'running'
  const relevant = operation?.action === 'prepare' || operation?.topic === topic?.id
  const latest = topic?.questions.findLast((item) => !item.dismissed)
  const openFollowup =
    topic &&
    latest?.origin === 'followup' &&
    latest.id !== question?.id &&
    !view?.answers[topic.id]?.[latest.id]?.trim()
      ? latest
      : null
  const problem = topic && view?.problems[topic.id]
  let dateLabel = route.day
  try {
    const date = new PlainDate(route.day)
    dateLabel = `${date.dayLong}, ${date.ymd}`
  } catch {
    /* The API explains invalid dates. */
  }
  useEffect(() => {
    document.title = [
      'sky',
      ...(waitingForSky ? ['Sky’s questions'] : [question?.text, topic?.summary ?? topic?.title]),
      'Journal',
      route.day,
    ]
      .filter(Boolean)
      .join(' · ')
  }, [route.day, topic?.title, topic?.summary, question?.text, waitingForSky])
  useEffect(() => {
    focus.current?.focus({ preventScroll: true })
    scroller.current?.scrollTo(0, 0)
    setSourcesOpen(false)
  }, [key, waitingForSky])
  const perform = async (work: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not complete this journal action.')
    } finally {
      setBusy(false)
    }
  }
  const flush = async () => {
    if (writer.current && !(await writer.current.flush()))
      throw new Error('Your answer hasn’t saved yet. Retry the save below before moving on.')
  }
  const operationRequest = async (action: JournalAction, topicId?: string) => {
    await api(`${route.day}/operation`, { id: crypto.randomUUID(), action, topic: topicId })
    await reload()
  }
  const start = () =>
    perform(async () => {
      await api(`${route.day}/start`, {})
      await reload()
      await operationRequest('prepare')
    })
  useEffect(() => {
    if (!view || started.current || !new URLSearchParams(search).has('start')) return
    started.current = true
    if (!session) void start()
    else if (needsSky && !session.operation) void perform(() => operationRequest('prepare'))
  }, [view, session, search])
  useEffect(() => {
    if (!waitingForSky) {
      requestedPreparation.current = false
      return
    }
    if (!needsSky || running || requestedPreparation.current) return
    if (operation?.action === 'prepare' && operation.status === 'failed') return
    // A follow-up may hold the day's worker when the owner reaches this step.
    requestedPreparation.current = true
    void perform(() => operationRequest('prepare'))
  }, [waitingForSky, needsSky, running, operation?.action, operation?.status])
  const finishTopic = async () => {
    if (topic && view?.namingAvailable)
      await api(`${route.day}/topics/${topic.id}`, { action: 'finish', background: true })
  }
  const go = (destination?: { topic: string; question?: string; waitForSky?: boolean }, passTopic = false) =>
    perform(async () => {
      await flush()
      if (!waitingForSky && (destination?.waitForSky || destination?.topic !== topic?.id)) await finishTopic()
      if (passTopic && topic) {
        await api(`${route.day}/topics/${topic.id}`, { action: 'skip' })
        await reload()
      }
      setPickerOpen(false)
      if (destination) {
        await select(destination.topic, destination.question, destination.waitForSky)
      } else {
        if (topic) await remember(topic.id, question?.id, waitingForSky)
        navigate(`/${route.day}`)
      }
    })
  const changeQuestion = (item: ReflectionQuestion, action: 'dismiss' | 'restore') =>
    perform(async () => {
      if (!topic) return
      await flush()
      await api(`${route.day}/topics/${topic.id}/questions/${item.id}`, { action })
      setDismissed(action === 'dismiss' ? { topic: topic.id, question: item.id } : null)
      await reload()
      if (action === 'restore') {
        await select(topic.id, item.id)
        setPickerOpen(false)
      }
    })
  const deeper = (action: 'deeper' | 'reframe') =>
    perform(async () => {
      await flush()
      if (topic) await operationRequest(action, topic.id)
    })
  const undoQuestion =
    dismissed?.topic === topic?.id && dismissedQuestions.find((item) => item.id === dismissed?.question)
  return (
    <div ref={scroller} className="sky-main sky-journal">
      <header className="sky-journal-header">
        <div className="sky-journal-bar">
          <div className="sky-journal-day">
            {session ? (
              <Button
                size="compact-md"
                aria-label="Your reflections"
                title="Your reflections"
                onClick={() => setPickerOpen(true)}
              >
                Journal <span aria-hidden="true">⌄</span>
              </Button>
            ) : (
              <strong>Journal</strong>
            )}
            <span aria-hidden="true">/</span>
            <time dateTime={route.day}>{dateLabel}</time>
          </div>
          {session && topic && (
            <nav className="sky-journal-steps" aria-label="Journal steps">
              {session.topics
                .filter((item) => item.staple)
                .map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    disabled={busy}
                    aria-current={!waitingForSky && item.id === topic.id ? 'step' : undefined}
                    onClick={() =>
                      void go({
                        topic: item.id,
                        question:
                          item.id === topic.id && !waitingForSky
                            ? question?.id
                            : item.questions.find((q) => !q.dismissed)?.id,
                      })
                    }
                  >
                    {item.title}
                  </button>
                ))}
              <button
                type="button"
                disabled={busy}
                aria-current={waitingForSky || isSkyReflection(topic) ? 'step' : undefined}
                onClick={() => void go(skyDestination)}
              >
                Sky’s questions
              </button>
            </nav>
          )}
          <Button disabled={busy} onClick={() => void go()}>
            Done
          </Button>
        </div>
      </header>
      <div className="sky-journal-focus">
        {(error || readError) && (
          <div role="alert" className="sky-journal-error">
            <p>{error || readError}</p>
            {readError && <Button onClick={() => void reload()}>Retry loading</Button>}
          </div>
        )}
        {!view && !readError && (
          <p className="sky-journal-note" role="status">
            Opening your journal…
          </p>
        )}
        {view && !session && (
          <section className="sky-journal-welcome">
            <h1>
              {new URLSearchParams(search).has('start') && !error
                ? 'Opening your journal…'
                : 'Take a moment to reflect'}
            </h1>
            <p>Start with how you’re feeling, then Health and questions Sky picks from your recent writing.</p>
            <Button variant="primary" loading={busy} onClick={() => void start()}>
              Start journaling
            </Button>
          </section>
        )}
        {session && !topic && (
          <section className="sky-journal-welcome">
            <h1>Choose a reflection</h1>
            <p>This reflection is no longer in the session.</p>
            <Button onClick={() => setPickerOpen(true)}>Your reflections</Button>
          </section>
        )}
        {session && topic && waitingForSky && (
          <SkyQuestions
            operation={operation}
            reviewed={!needsSky}
            busy={busy}
            onRetry={() => void perform(() => operationRequest('prepare'))}
            onBack={() => void go({ topic: topic.id, question: question?.id })}
            onReview={() => setPickerOpen(true)}
          />
        )}
        {session && topic && !waitingForSky && (
          <article className="sky-journal-reflection">
            <div className="sky-journal-subject">
              <span>{topic.title}</span>
              <Menu position="bottom-end">
                <Menu.Target>
                  <ActionIcon size="md" aria-label="Question options" title="Question options">
                    <span aria-hidden="true">⋯</span>
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  {question && written && (
                    <Menu.Item
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          await flush()
                          const answer = await api<{ content: string }>(
                            `${route.day}/topics/${topic.id}/answers/${question.id}`,
                          )
                          setTodo({ key, answer: answer.content })
                        })
                      }
                    >
                      Add a personal to-do
                    </Menu.Item>
                  )}
                  {question && (
                    <Menu.Item disabled={busy} onClick={() => void changeQuestion(question, 'dismiss')}>
                      Dismiss question
                    </Menu.Item>
                  )}
                  {question && !topic.staple && !topic.file && (
                    <Menu.Item disabled={busy || running} onClick={() => void deeper('reframe')}>
                      Try another angle
                    </Menu.Item>
                  )}
                  {!topic.skipped && (
                    <Menu.Item disabled={busy} onClick={() => void go(following(nextTopic), true)}>
                      Pass on this reflection
                    </Menu.Item>
                  )}
                  {topic.file && view.namingAvailable && (
                    <Menu.Item
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          await flush()
                          await api(`${route.day}/topics/${topic.id}`, { action: 'rename' })
                          await reload()
                        })
                      }
                    >
                      {topic.summary ? 'Rename summary' : 'Name from my writing'}
                    </Menu.Item>
                  )}
                  <Menu.Item onClick={() => setPickerOpen(true)}>Your reflections</Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </div>
            {(topic.skipped || topic.coveredBy) && (
              <div className="sky-journal-note">
                {topic.coveredBy
                  ? 'Sky marked this as covered by another reflection.'
                  : 'You passed on this reflection.'}
                <Button
                  size="compact-sm"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await api(`${route.day}/topics/${topic.id}`, { action: 'restore' })
                      await reload()
                    })
                  }
                >
                  Bring it back
                </Button>
              </div>
            )}
            {problem && (
              <div className="sky-journal-error" role="alert">
                <p>{problem}</p>
                {topic.file && (
                  <a href={fileHref(topic.file)} target="_blank" rel="noreferrer">
                    Review the saved file
                  </a>
                )}
              </div>
            )}
            {question ? (
              <section className="sky-journal-question" data-written={written}>
                <h1 ref={focus} tabIndex={-1}>
                  {question.text}
                </h1>
                {(topic.observation || topic.sources.length > 0) && (
                  <Button className="sky-journal-source-link" size="compact-sm" onClick={() => setSourcesOpen(true)}>
                    Why Sky asked
                  </Button>
                )}
                <MarkdownEditor
                  key={`${key}/${question.text}`}
                  apiPath={`/journal/_api/${route.day}/topics/${topic.id}/answers/${question.id}`}
                  draftKey={key}
                  label={`Your answer to ${question.text}`}
                  onReady={(handle) => {
                    writer.current = handle
                  }}
                  onWritingChange={(hasWriting) => setDraft({ key, written: hasWriting })}
                />
              </section>
            ) : (
              <section className="sky-journal-welcome">
                <h1 ref={focus} tabIndex={-1}>
                  All questions dismissed
                </h1>
                <Button onClick={() => setPickerOpen(true)}>Review dismissed questions</Button>
              </section>
            )}
            <footer className="sky-journal-footer">
              <div>
                {previous && (
                  <Button disabled={busy} onClick={() => void go(previous)}>
                    ← Back
                  </Button>
                )}
                {openFollowup ? (
                  <Button disabled={busy} onClick={() => void go({ topic: topic.id, question: openFollowup.id })}>
                    Open follow-up
                  </Button>
                ) : (
                  question &&
                  written && (
                    <Button disabled={busy || running || Boolean(problem)} onClick={() => void deeper('deeper')}>
                      Go deeper
                    </Button>
                  )
                )}
              </div>
              <Button
                variant={written || skyIsNext ? 'primary' : 'primary-quiet'}
                disabled={busy}
                onClick={() => void go(upNext)}
              >
                {skyIsNext
                  ? 'Continue to Sky’s questions'
                  : question && !written
                    ? 'Skip question'
                    : upNext
                      ? 'Continue'
                      : 'Finish'}{' '}
                <span aria-hidden="true">→</span>
              </Button>
            </footer>
            {undoQuestion && (
              <div className="sky-journal-notice" role="status">
                Question dismissed.
                <Button size="compact-sm" disabled={busy} onClick={() => void changeQuestion(undoQuestion, 'restore')}>
                  Undo
                </Button>
              </div>
            )}
            {addedTodo === key && (
              <p className="sky-journal-notice" role="status">
                Added to this day’s personal to-dos.
              </p>
            )}
            {operation && relevant && (
              <div className="sky-journal-notice">
                {running && (
                  <span role="status">
                    {operation.action === 'prepare' ? 'Sky is preparing the questions after Health…' : operation.stage}
                  </span>
                )}
                {operation.status === 'failed' && (
                  <>
                    <p role="status">
                      {operation.action === 'prepare'
                        ? 'Sky couldn’t prepare the questions after Health.'
                        : 'Sky couldn’t prepare this follow-up.'}{' '}
                      {operation.error}
                    </p>
                    <Button
                      size="compact-sm"
                      disabled={busy}
                      onClick={() =>
                        void (operation.action === 'prepare'
                          ? perform(() => operationRequest('prepare'))
                          : deeper(operation.action))
                      }
                    >
                      Retry {operation.action === 'prepare' ? 'questions' : 'follow-up'}
                    </Button>
                    <Button size="compact-sm" component="a" href="/settings/ai">
                      AI settings
                    </Button>
                  </>
                )}
                {operation.status === 'complete' &&
                  operation.topic === topic.id &&
                  !topic.questions.some((item) => item.basedOn === operation.id) && (
                    <span role="status">{operation.stage}</span>
                  )}
              </div>
            )}
            {needsSky && !running && operation?.action !== 'prepare' && (
              <Button size="compact-sm" disabled={busy} onClick={() => void perform(() => operationRequest('prepare'))}>
                Find Sky’s questions
              </Button>
            )}
          </article>
        )}
      </div>
      {todo?.key === key && (
        <ReflectionTodo
          day={route.day}
          answer={todo.answer}
          onClose={() => setTodo(null)}
          onAdded={() => {
            setTodo(null)
            setAddedTodo(key)
          }}
        />
      )}
      <Modal opened={sourcesOpen} onClose={() => setSourcesOpen(false)} title="Why Sky asked" size="lg">
        {topic?.observation && <p>{topic.observation}</p>}
        {topic?.sources.map((source, index) => (
          <section key={`${source.path}:${index}`} className="sky-journal-source">
            <a href={fileHref(source.path)} target="_blank" rel="noreferrer">
              {source.title} ↗
            </a>
            <blockquote>{source.quote}</blockquote>
          </section>
        ))}
      </Modal>
      <Modal opened={pickerOpen} onClose={() => setPickerOpen(false)} title="Your reflections" size="lg">
        <div className="sky-journal-topics">
          {session?.topics.map((item) => (
            <button
              key={item.id}
              disabled={busy}
              onClick={() =>
                void go({
                  topic: item.id,
                  question: item.id === topic?.id ? question?.id : item.questions.find((q) => !q.dismissed)?.id,
                })
              }
              aria-current={item.id === topic?.id ? 'step' : undefined}
            >
              <span>{item.title}</span>
              <small>
                {item.questions.every((q) => q.dismissed)
                  ? 'Questions dismissed'
                  : Object.values(view?.answers[item.id] ?? {}).some((answer) => answer.trim())
                    ? 'Written'
                    : item.coveredBy
                      ? 'May already be covered'
                      : item.skipped
                        ? 'Passed for now'
                        : item.staple
                          ? 'Regular check-in'
                          : 'Ready'}
              </small>
            </button>
          ))}
        </div>
        {dismissedQuestions.length > 0 && (
          <details className="sky-journal-dismissed">
            <summary>
              Dismissed questions in {topic?.title} ({dismissedQuestions.length})
            </summary>
            {dismissedQuestions.map((item) => (
              <div key={item.id}>
                <span>{item.text}</span>
                <Button
                  size="compact-sm"
                  disabled={busy}
                  aria-label={`Restore question: ${item.text}`}
                  onClick={() => void changeQuestion(item, 'restore')}
                >
                  Restore
                </Button>
              </div>
            ))}
          </details>
        )}
        <form
          className="sky-journal-custom"
          onSubmit={(event) => {
            event.preventDefault()
            void perform(async () => {
              await flush()
              await finishTopic()
              const result = await api<{ id: string }>(`${route.day}/topics`, { title: customTitle })
              setCustomTitle('')
              await reload()
              setPickerOpen(false)
              await select(result.id, 'q1')
            })
          }}
        >
          <TextInput
            label="Something else on your mind?"
            placeholder="Name your own reflection"
            value={customTitle}
            onChange={(event) => setCustomTitle(event.currentTarget.value)}
            maxLength={80}
          />
          <Button type="submit" disabled={!customTitle.trim() || busy}>
            Write about this
          </Button>
        </form>
      </Modal>
    </div>
  )
}
