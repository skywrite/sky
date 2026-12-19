import { Button, Loader, Menu, Modal } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { maxExchanges, type InterviewReply } from '#lib/agents/interview.ts'
import type { AgentsReport } from '#lib/agents/types.ts'
import { CollectionSelection } from '../collections/CollectionSelection.tsx'
import { useEntryDictation } from '../day/useEntryDictation.ts'
import { settingsHref } from '../settings/settingsRoutes.ts'
import { AnswerStep } from './builder/AnswerStep.tsx'
import { answer, blank, build, interviewInput, manualBrief, type Draft, type Step, type Turn } from './builder/brief.ts'
import { clearDraft, currentStep, readDraft, stepUrl, storeDraft } from './builder/draft.ts'
import { InterviewComposer } from './builder/InterviewComposer.tsx'
import { OutcomeStep } from './builder/OutcomeStep.tsx'
import { ReviewStep, type Submit } from './builder/ReviewStep.tsx'
import { SetupProgress } from './builder/SetupProgress.tsx'
import { suggestedPath, type Handoff } from './builder/work.ts'
import { request } from './request.ts'
import './NewAgent.css'

interface Props {
  handoff: Handoff
  report: AgentsReport
  save: Submit
  busy: boolean
  error: string
  navigate: (path: string, replace?: boolean) => void
}

export function NewAgent(props: Props) {
  const [initial] = useState(readDraft)
  const [folded, fold] = useState(false)
  const [draft, update] = useState(initial.data)
  const step = currentStep(draft, initial.step)
  const requested = new URLSearchParams(location.search).get('step')
  const { navigate } = props
  useEffect(() => {
    // Prepare only public software while the owner writes. Creation retries a failed download.
    if (props.report.available) void request('/prepare', { method: 'POST' }).catch(() => {})
  }, [props.report.available])
  useEffect(() => {
    if (requested !== String(step)) navigate(stepUrl(step), true)
  }, [step, requested, navigate])
  useEffect(() => {
    storeDraft(draft, step)
  }, [draft, step])
  // A page owns its microphone and pending request. Back and Forward never initiate model calls.
  return <Page key={step} {...props} folded={folded} fold={fold} step={step} draft={draft} update={update} />
}

function Page({
  report,
  save,
  busy,
  error,
  navigate,
  handoff,
  folded,
  fold,
  draft,
  update,
  step,
}: Props & {
  folded: boolean
  fold: (value: boolean) => void
  draft: Draft
  update: (d: Draft) => void
  step: Step
}) {
  const [discard, open] = useState(false)
  const [failure, fail] = useState<{ message: string; finish: boolean }>()
  const compact = useMediaQuery('(max-width: 1179px)')
  const [drawer, toggleDrawer] = useState(false)
  const [storageError, warn] = useState(false)
  const [pending, wait] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const dictation = useEntryDictation({ endpoint: '/agents/_api/dictation' }, step !== 'review')
  const locked = busy || pending || dictation.active
  const query = new URLSearchParams(location.search)
  const plan = build(draft, report)
  const { outcome, turns } = draft
  const count = step === 'interview' ? turns.length : typeof step === 'number' ? step + 1 : 0
  const turn = turns[count - 1]
  const reviewing = step === 'review'
  const progressOpen = compact ? drawer : !folded
  const value = turn ? answer(turn) : outcome.trim()
  const invalid = value.length > (turn ? 2000 : 4000)
  const target = turn?.reply.destination
  const path = target && target !== 'agent' ? target : undefined
  const fallback = failure && !turn ? suggestedPath(outcome) : 'agent'
  const title =
    step === 'review'
      ? 'Meet ' + (plan.brief.name || 'your agent')
      : turn
        ? path === 'automation'
          ? 'Automation'
          : path === 'chat'
            ? 'Single task'
            : 'Clarify ' + turn.reply.brief.role
        : ''
  useEffect(() => {
    document.title = 'sky · ' + (title ? title + ' · ' : '') + 'New agent'
  }, [title])
  useEffect(() => {
    return () => controller.current?.abort()
  }, [])
  useLayoutEffect(() => {
    const scroll = transcript.current
    if (scroll) scroll.scrollTop = scroll.scrollHeight
  }, [pending, failure])
  const move = (to: Step) => navigate(stepUrl(to))
  const back = () => {
    if (reviewing) {
      const last = turns.at(-1)
      if (!last) return move('outcome')
      return move(last.reply.question || last.reply.destination !== 'agent' ? turns.length - 1 : 'interview')
    }
    move(count > 1 ? count - 2 : 'outcome')
  }
  const exit = () => {
    if (!storeDraft(draft, step, true)) return warn(true)
    navigate('/agents')
  }
  const change = (d: Draft) => {
    fail(undefined)
    update(d)
  }
  const cancel = () => {
    controller.current?.abort()
    controller.current = null
    wait(false)
  }
  const showReply = (reply: InterviewReply) => move(reply.question || reply.destination !== 'agent' ? count : 'review')
  // A changed answer invalidates later proposals. A quick reply submits the new value in the
  // same event, before React has re-rendered. Editing and browser navigation alone never send.
  const replaceTurn = (next: Turn): Draft => ({ ...draft, turns: [...turns.slice(0, count - 1), next] })
  const changeText = (text: string) => {
    if (turn) change(replaceTurn({ ...turn, text, selected: turn.reply.multiple ? turn.selected : [] }))
    else if (text !== outcome) change({ ...draft, outcome: text, turns: [] })
  }
  const advance = async (finish = false, choice?: string) => {
    if (locked || controller.current || invalid) return
    if (finish && turn && !value) {
      update({ ...draft, turns: turns.slice(0, count) })
      move('review')
      return
    }
    if (!value && !choice) return
    const current = turn && choice && choice !== value ? replaceTurn({ ...turn, selected: [], text: choice }) : draft
    if (choice) update(current)
    const cached = current.turns[count]
    if (cached && (!finish || (!cached.reply.question && cached.reply.destination === 'agent')))
      return showReply(cached.reply)
    const active = new AbortController()
    controller.current = active
    wait(true)
    fail(undefined)
    try {
      const reply = await request<InterviewReply>('/guidance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: active.signal,
        body: JSON.stringify(interviewInput(current, count, finish)),
      })
      if (active.signal.aborted) return
      const next: Turn = { reply, text: '', selected: [] }
      update({ ...current, turns: [...current.turns.slice(0, count), next] })
      showReply(reply)
    } catch (e) {
      if (!active.signal.aborted)
        fail({
          finish,
          message:
            e instanceof Error && !(e instanceof TypeError)
              ? e.message
              : 'Couldn’t reach Sky. Check your connection and retry.',
        })
    } finally {
      if (controller.current === active) {
        controller.current = null
        wait(false)
      }
    }
  }
  const handOver = (to: 'chat' | 'automation') => {
    const { description, exchanges } = interviewInput(draft, Math.max(0, count - 1), false)
    handoff(to, [description, ...exchanges.map(({ question, answer }) => question + '\n' + answer)].join('\n\n'))
  }
  const manual = () => {
    const current = { ...draft, turns: turns.slice(0, count) }
    const proposed = manualBrief(current)
    update({ ...current, edits: { ...(turn ? { responsibilities: proposed.responsibilities } : {}), ...draft.edits } })
    move('review')
  }
  const reviewNow = (
    <button className="builder-link" disabled={locked || invalid} onClick={() => void advance(true)}>
      Review now
    </button>
  )
  const notice = (
    <>
      {invalid && (
        <p role="alert">
          Shorten your {turn ? 'answer, including selected choices, to 2,000' : 'description to 4,000'} characters.
        </p>
      )}
      {failure && (
        <div className="builder-failure">
          <p role="alert">{failure.message} Your words are still here.</p>
          <div className="builder-links">
            <Button size="sm" disabled={locked} onClick={() => void advance(failure.finish)}>
              Retry
            </Button>
            <button disabled={locked} className="builder-link" onClick={manual}>
              Edit brief myself
            </button>
            <a className="builder-link" href={settingsHref('models')} target="_blank" rel="noopener noreferrer">
              AI settings
            </a>
            {fallback !== 'agent' && (
              <button disabled={locked} className="builder-link" onClick={() => handOver(fallback)}>
                {fallback === 'chat' ? 'Open in Chat' : 'Set up automation'}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  )
  const composer = (
    <InterviewComposer
      first={!turn}
      text={pending ? '' : (turn?.text ?? outcome)}
      selected={!!turn?.selected.length}
      change={changeText}
      dictation={dictation}
      busy={pending || busy}
      disabled={locked || !value || invalid}
      send={() => void advance(failure?.finish)}
    />
  )
  return (
    <div className="sky-builder" data-review={reviewing || undefined}>
      <header className="sky-head sky-chat-head">
        {reviewing ? (
          <Button size="sm" className="sky-chat-back" disabled={locked} onClick={back} aria-label="Back to interview">
            ‹ Back to interview
          </Button>
        ) : (
          <>
            <Button size="sm" className="sky-chat-back" disabled={locked} onClick={() => navigate('/agents')}>
              ‹ Agents
            </Button>
            <div className="sky-title">New agent</div>
          </>
        )}
        {!!outcome.trim() && (
          <div className="sky-tabs">
            <Button size="sm" disabled={locked} onClick={exit}>
              Save &amp; exit
            </Button>
            <Menu position="bottom-end">
              <Menu.Target>
                <Button size="sm" aria-label="More options" disabled={locked}>
                  ···
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item onClick={() => open(true)}>Start over</Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </div>
        )}
      </header>
      {storageError && (
        <p role="alert">
          Couldn’t save this draft. Allow local storage or download the brief from Review before leaving.
        </p>
      )}
      {reviewing ? (
        <div className="sky-scroll builder-page">
          <ReviewStep draft={draft} change={update} plan={plan} report={report} save={save} error={error} busy={busy} />
        </div>
      ) : path && turn ? (
        <div className="sky-scroll builder-page">
          <div className="builder-question">
            <h1>{path === 'automation' ? 'This sounds like a routine' : 'This sounds like a single task'}</h1>
            <p>{turn.reply.reflection}</p>
            <p className="builder-hint">Your request will open as an editable draft. Nothing will run or be sent.</p>
            <footer className="builder-pair">
              <div className="builder-links">
                <button className="builder-link" onClick={back}>
                  Back
                </button>
                <button className="builder-link" onClick={() => move('review')}>
                  Continue with agent
                </button>
              </div>
              <Button variant="primary" onClick={() => handOver(path)}>
                {path === 'automation' ? 'Set up automation' : 'Open in Chat'}
              </Button>
            </footer>
          </div>
        </div>
      ) : !turn && !pending ? (
        <div className="sky-scroll builder-page">
          <div className="builder-question builder-intro">
            <OutcomeStep value={outcome} change={changeText} busy={locked}>
              {composer}
            </OutcomeStep>
            {query.has('collection') && (
              <CollectionSelection value={draft.selection} change={(selection) => update({ ...draft, selection })} />
            )}
            {notice}
            {value && !failure && <div className="builder-shortcut">{reviewNow}</div>}
          </div>
        </div>
      ) : (
        <div className="sky-split">
          <div className="sky-split-main">
            {turn && (compact || folded) && (
              <div className="builder-pair builder-collapsed">
                <button
                  className="builder-link"
                  aria-expanded={progressOpen}
                  onClick={() => (compact ? toggleDrawer(true) : fold(false))}
                >
                  Setup progress ›
                </button>
                {reviewNow}
              </div>
            )}
            <div className="sky-chat-viewport">
              <div className="sky-scroll" ref={transcript}>
                <div className="sky-col">
                  <AnswerStep
                    draft={draft}
                    count={count}
                    busy={locked}
                    pending={pending}
                    change={(next) => change(replaceTurn(next))}
                    send={(choice) => void advance(false, choice)}
                    edit={move}
                  />
                  {pending && (
                    <div className="builder-links">
                      <span role="status">
                        <Loader size={16} /> {turn ? 'Updating the brief…' : 'Thinking about your request…'}
                      </span>
                      <button className="builder-link" onClick={cancel}>
                        Cancel
                      </button>
                    </div>
                  )}
                  {notice}
                </div>
              </div>
            </div>
            {count <= maxExchanges ? (
              composer
            ) : (
              <div className="builder-limit">Review the brief to edit it or change an earlier answer.</div>
            )}
          </div>
          {turn && progressOpen && (
            <SetupProgress
              reply={turn.reply}
              compact={!!compact}
              close={() => (compact ? toggleDrawer(false) : fold(true))}
              review={() => void advance(true)}
              disabled={locked || invalid}
            />
          )}
        </div>
      )}
      <Modal opened={discard} onClose={() => open(false)} centered title="Start over?">
        <p>This clears the description, answers and brief in this browser.</p>
        <div className="sky-agent-buttons">
          <Button onClick={() => open(false)}>Keep editing</Button>
          <Button
            variant="primary"
            onClick={() => {
              clearDraft()
              change(blank(query.getAll('collection')))
              open(false)
              warn(false)
              move('outcome')
            }}
          >
            Clear draft
          </Button>
        </div>
      </Modal>
    </div>
  )
}
