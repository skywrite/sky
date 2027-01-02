import { Button, Loader, Menu, Modal } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { sessionId, type BuilderSession, type SessionRef, type Snapshot } from '#lib/agents/builderSession.ts'
import { maxExchanges, suggestedAnswers, type InterviewReply } from '#lib/agents/interview.ts'
import type { AgentsReport } from '#lib/agents/types.ts'
import { CollectionSelection } from '../collections/CollectionSelection.tsx'
import { handoffText } from '../conversation/handoff.ts'
import { useEntryDictation } from '../day/useEntryDictation.ts'
import { taskHref } from '../settings/models/routes.ts'
import { inPlace } from '../shell/inPlace.ts'
import { useKeyboardFrame } from '../shell/useKeyboardFrame.ts'
import { AnswerStep } from './builder/AnswerStep.tsx'
import {
  answer,
  build,
  downloadBrief,
  draftAt,
  interviewInput,
  manualBrief,
  restoreProposal,
  type Draft,
  type Step,
  type Turn,
} from './builder/brief.ts'
import { clearDraft, currentStep, readDraft, sessionUrl, stepUrl, storeDraft } from './builder/draft.ts'
import { suggestIdentity, withIdentity } from './builder/identity.ts'
import { InterviewComposer } from './builder/InterviewComposer.tsx'
import { OutcomeStep } from './builder/OutcomeStep.tsx'
import { resourceNeeds } from './builder/resources.ts'
import { ReviewStep, type ReviewPhoto, type Submit } from './builder/ReviewStep.tsx'
import { SessionTranscript } from './builder/SessionTranscript.tsx'
import { SetupProgress } from './builder/SetupProgress.tsx'
import { suggestedPath, type Handoff } from './builder/work.ts'
import { CodexLogin } from './CodexLogin.tsx'
import { LinkedFolders } from './LinkedFolders.tsx'
import { cropPhoto } from './pictures.ts'
import { request } from './request.ts'
import { AGENTS_HREF, newAgentHref } from './routes.ts'
import { useCodexLogin } from './useCodexLogin.ts'
import './NewAgent.css'

interface Props {
  sessionId: string | null
  search: string
  handoff: Handoff
  report: AgentsReport
  save: Submit
  busy: boolean
  error: string
  navigate: (path: string, replace?: boolean) => void
}

const sessions = '/builder/sessions'
type Opened = { route: string; key: string; session?: BuilderSession; error?: string }
type Persist = (snapshot: Snapshot) => Promise<SessionRef>

export function NewAgent(props: Props) {
  const query = new URLSearchParams(props.search)
  const id = props.sessionId
  const revision = query.get('revision')
  const route =
    id === null
      ? ''
      : sessions + '/' + encodeURIComponent(id) + (revision === null ? '' : '?revision=' + encodeURIComponent(revision))
  const [opened, setOpened] = useState<Opened>({ route: '', key: '' })
  const ready = route === opened.route
  useEffect(() => {
    if (ready) return
    document.title = 'sky · Agent Setup'
    if (!route) {
      setOpened({ route: '', key: '' })
      return
    }
    if (!sessionId.safeParse(id).success || (revision !== null && !/^[1-9]\d*$/.test(revision))) {
      setOpened({
        route,
        key: route,
        error: 'This agent setup link is incomplete. Open Agents to choose a saved setup.',
      })
      return
    }
    const controller = new AbortController()
    void request<BuilderSession>(route, { signal: controller.signal })
      .then((session) => {
        if (!controller.signal.aborted) setOpened({ route, key: route, session })
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setOpened({
            route,
            key: route,
            error: error instanceof Error ? error.message : 'Couldn’t open this agent setup.',
          })
      })
    return () => controller.abort()
  }, [route, ready, id, revision])
  if (!ready) return <p role="status">Opening agent setup…</p>
  if (opened.error)
    return (
      <div>
        <p role="alert">{opened.error}</p>
        <button className="builder-link" onClick={() => props.navigate(AGENTS_HREF)}>
          Back to agents
        </button>
        <button className="builder-link" onClick={() => setOpened({ route: '', key: '' })}>
          Retry
        </button>
      </div>
    )
  if (opened.session && (opened.session.created || revision !== null))
    return <SessionTranscript session={opened.session} navigate={props.navigate} />
  // Assigning an ID to this tab's first submission must preserve its in-flight request.
  return (
    <Interview
      key={opened.key}
      {...props}
      session={opened.session}
      adopt={(ref, step) => {
        setOpened({ ...opened, route: sessions + '/' + ref.id })
        props.navigate(sessionUrl(ref.id, step), true)
      }}
    />
  )
}

function Interview(props: Props & { session?: BuilderSession; adopt: (ref: SessionRef, step: Step) => void }) {
  const [initial] = useState(() => readDraft(props.session))
  const [missingLegacy] = useState(() => {
    const params = new URLSearchParams(props.search)
    const step = params.get('step')
    return !props.session && !!step && step !== 'outcome' && !initial.data.outcome.trim()
  })
  const saved = useRef<SessionRef | undefined>(props.session)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const persist: Persist = async (snapshot) => {
    const ref = saved.current
    const next = await request<SessionRef>(ref ? sessions + '/' + ref.id : sessions, {
      method: ref ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...snapshot, revision: ref?.revision }),
    })
    if (!mounted.current) throw new Error('The agent setup is no longer open.')
    saved.current = next
    if (!ref) {
      clearDraft()
      props.adopt(next, snapshot.step)
    }
    storeDraft(snapshot.data, snapshot.step, next)
    return next
  }
  const [folded, fold] = useState(false)
  useEffect(() => {
    if (missingLegacy) document.title = 'sky · Agent setup unavailable'
  }, [missingLegacy])
  const [draft, update] = useState(() =>
    currentStep(initial.data, initial.step, props.search) === 'review'
      ? withIdentity(initial.data, props.report)
      : initial.data,
  )
  const step = currentStep(draft, initial.step, props.search)
  const requested = new URLSearchParams(props.search).get('step')
  const { navigate, search, sessionId } = props
  const [uploading, setUploading] = useState(false)
  const photo: ReviewPhoto = {
    src:
      draft.photoRevision && sessionId
        ? '/agents/_api' + sessions + '/' + encodeURIComponent(sessionId) + '/photo/' + draft.photoRevision
        : undefined,
    uploading,
    async change(file) {
      setUploading(true)
      try {
        if (!file) {
          const data = { ...draft, photoRevision: undefined }
          await persist({ data, step })
          update(data)
          return
        }
        const canvas = await cropPhoto(file)
        const body = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
        if (!body) throw new Error('Sky couldn’t prepare this photo. Choose another image.')
        if (!mounted.current) return
        const ref = await persist({ data: draft, step })
        const next = await request<SessionRef>(sessions + '/' + ref.id + '/photo?revision=' + ref.revision, {
          method: 'POST',
          body,
        })
        if (!mounted.current) return
        saved.current = next
        update((current) => ({ ...current, photoRevision: next.revision }))
      } finally {
        setUploading(false)
      }
    },
  }
  useEffect(() => {
    // Prepare only public software while the owner writes. Creation retries a failed download.
    if (!missingLegacy && props.report.available) void request('/prepare', { method: 'POST' }).catch(() => {})
  }, [props.report.available, missingLegacy])
  useEffect(() => {
    if (!missingLegacy && requested !== String(step))
      navigate(stepUrl(step, saved.current?.id ?? sessionId, search), true)
  }, [step, requested, navigate, missingLegacy, sessionId, search])
  useEffect(() => {
    if (!missingLegacy) storeDraft(draft, step, saved.current)
  }, [draft, step, missingLegacy])
  if (missingLegacy)
    return (
      <div className="builder-question">
        <h2>Setup unavailable in this tab</h2>
        <p>
          This older link only saved a step number. Try the tab where you started, or check Agents for saved setups.
        </p>
        <Button onClick={() => navigate(AGENTS_HREF)}>Back to agents</Button>
      </div>
    )
  // A page owns its microphone and pending request. Back and Forward never initiate model calls.
  return (
    <Page
      key={step}
      {...props}
      persist={persist}
      photo={photo}
      currentSession={() => saved.current?.id ?? sessionId}
      initialFailure={initial.step === step ? initial.failure : undefined}
      folded={folded}
      fold={fold}
      step={step}
      draft={draft}
      update={update}
    />
  )
}

function Page({
  persist,
  photo,
  currentSession,
  initialFailure,
  report,
  save,
  busy,
  error,
  navigate,
  handoff,
  search,
  folded,
  fold,
  draft,
  update,
  step,
}: Props & {
  persist: Persist
  photo: ReviewPhoto
  currentSession: () => string | null
  initialFailure?: Snapshot['failure']
  folded: boolean
  fold: (value: boolean) => void
  draft: Draft
  update: (d: Draft) => void
  step: Step
}) {
  const [discard, open] = useState(false)
  const [failure, fail] = useState(initialFailure)
  const compact = useMediaQuery('(max-width: 1120px)')
  const [drawer, toggleDrawer] = useState(false)
  const [storageError, warn] = useState('')
  const [identityError, setIdentityError] = useState('')
  const [copyMessage, copied] = useState('')
  const [saving, savingNow] = useState(false)
  const codex = useCodexLogin()
  const [pending, wait] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const dictation = useEntryDictation({ endpoint: '/agents/_api/dictation' }, step !== 'review' && step !== 'folder')
  const locked = busy || pending || saving || photo.uploading || dictation.active
  const query = new URLSearchParams(search)
  const { outcome, turns } = draft
  const count = step === 'interview' ? turns.length : typeof step === 'number' ? step + 1 : 0
  const turn = turns[count - 1]
  const visible = turn ? draftAt(draft, count) : draft
  const plan = build(visible, report)
  const reviewing = step === 'review'
  useKeyboardFrame(!reviewing && step !== 'folder' && !drawer)
  const progressOpen = compact ? drawer : !folded
  const value = turn ? answer(turn) : outcome.trim()
  const invalid = value.length > (turn ? 2000 : 4000)
  const target = turn?.reply.destination
  const path = target && target !== 'agent' ? target : undefined
  const fallback = failure && !turn ? suggestedPath(outcome) : 'agent'
  const title =
    step === 'folder'
      ? 'Link Folder'
      : step === 'review'
        ? 'Meet ' + (plan.brief.name || 'your agent')
        : turn
          ? path === 'automation'
            ? 'Automation'
            : path === 'chat'
              ? 'Single task'
              : plan.fields.role.trim() || 'Agent Brief'
          : ''
  useEffect(() => {
    document.title = 'sky · ' + (title ? title + ' · ' : '') + 'New Agent'
  }, [title])
  useEffect(() => {
    return () => controller.current?.abort()
  }, [])
  useLayoutEffect(() => {
    const scroll = transcript.current
    if (scroll) scroll.scrollTop = scroll.scrollHeight
  }, [pending, failure])
  const move = (to: Step) => navigate(stepUrl(to, currentSession(), search))
  const back = () => {
    if (step === 'folder') return move(turns.length > 1 ? turns.length - 2 : 'outcome')
    if (reviewing) {
      const last = turns.at(-1)
      if (!last) return move('outcome')
      return move(turns.length - 1)
    }
    move(count > 1 ? count - 2 : 'outcome')
  }
  const checkpoint = async (snapshot: Snapshot, then: (ref: SessionRef) => void | Promise<void>) => {
    warn('')
    savingNow(true)
    try {
      const ref = await persist(snapshot)
      await then(ref)
    } catch (error) {
      warn(error instanceof Error ? error.message : 'Couldn’t save the setup. Try again.')
    } finally {
      savingNow(false)
    }
  }
  const exit = () => void checkpoint({ data: draft, step, failure }, () => navigate(AGENTS_HREF))
  const submit: Submit = (brief, access, setup) =>
    checkpoint({ data: draft, step }, async (ref) => {
      if (setup?.harness === 'codex' && !(await codex.connect())) return
      await save(brief, access, setup, ref)
    })
  const share = (copy: boolean) =>
    void checkpoint({ data: draft, step, failure }, async (ref) => {
      const url = sessionUrl(ref.id, step, ref.revision)
      if (!copy) return navigate(url)
      try {
        await navigator.clipboard.writeText(new URL(url, location.origin).href)
        copied('Session link copied')
      } catch {
        navigate(url)
      }
    })
  const change = (d: Draft) => {
    fail(undefined)
    copied('')
    update(d)
  }
  const cancel = () => {
    controller.current?.abort()
    controller.current = null
    wait(false)
  }
  const offerFolder = (input: Draft) =>
    !input.folderDeferred && !input.folders?.length && resourceNeeds(input).has('folder')
  const replyStep = (input: Draft, finish: boolean): Step => {
    const reply = input.turns[count]!.reply
    if (!finish || reply.destination !== 'agent') return count
    if (count === input.turns.length - 1 && offerFolder(input)) return 'folder'
    return 'review'
  }
  const run = async (work: (signal: AbortSignal) => Promise<void>) => {
    if (locked || controller.current) return
    const active = new AbortController()
    controller.current = active
    wait(true)
    fail(undefined)
    warn('')
    try {
      await work(active.signal)
    } catch (error) {
      if (!active.signal.aborted) warn(error instanceof Error ? error.message : 'Couldn’t save the setup. Try again.')
    } finally {
      if (controller.current === active) {
        controller.current = null
        wait(false)
      }
    }
  }
  const proceed = async (input: Draft, to: Step, signal: AbortSignal, manualOnly = false) => {
    let data = input
    if (to === 'review') {
      if (manualOnly) data = withIdentity(input, report)
      else {
        try {
          data = await suggestIdentity(input, build(input, report), report, signal)
        } catch {
          if (signal.aborted) return
          data = withIdentity(input, report)
        }
      }
    }
    if (signal.aborted) return
    // Keep a usable answer in this tab if the save fails. Retrying can reuse it.
    update(data)
    await persist({ data, step: to })
    if (!signal.aborted) move(to)
  }
  const review = (input: Draft, manualOnly = false) =>
    run((signal) => proceed(input, path && offerFolder(input) ? 'folder' : 'review', signal, manualOnly))
  const regenerate = () =>
    run(async (signal) => {
      setIdentityError('')
      try {
        const data = await suggestIdentity(draft, plan, report, signal, plan.brief.name)
        if (!signal.aborted) change(data)
      } catch (cause) {
        if (!signal.aborted)
          setIdentityError(
            cause instanceof Error && !(cause instanceof TypeError)
              ? cause.message
              : 'Couldn’t reach Sky. Your current suggestion is unchanged. Try Regenerate again.',
          )
      }
    })
  const continueAfterFolder = () =>
    run((signal) =>
      proceed(
        { ...draft, folderDeferred: !draft.folders?.length },
        turns.at(-1)?.reply.question ? turns.length - 1 : 'review',
        signal,
      ),
    )
  // A changed answer invalidates later proposals. A quick reply submits the new value in the
  // same event, before React has re-rendered. Editing and browser navigation alone never send.
  const replaceTurn = (next: Turn): Draft => ({ ...draft, turns: [...turns.slice(0, count - 1), next] })
  const replaceOutcome = (outcome: string): Draft => ({
    ...draft,
    outcome,
    turns: [],
    folderDeferred: undefined,
    identity: draft.identity?.subject && !draft.photoRevision ? undefined : draft.identity,
  })
  const changeText = (text: string) => {
    if (turn) change(replaceTurn({ ...turn, text, selected: turn.reply.multiple ? turn.selected : [] }))
    else if (text !== outcome) change(replaceOutcome(text))
  }
  const advance = async (finish = false, choice?: string) => {
    if (locked || controller.current || invalid) return
    if (finish && turn && !value) {
      return review(visible)
    }
    if (!value && !choice) return
    const current =
      !turn && choice
        ? replaceOutcome(choice)
        : turn && choice && choice !== value
          ? replaceTurn({ ...turn, selected: [], text: choice })
          : draft
    if (choice) update(current)
    const cached = current.turns[count]
    if (cached && (!finish || (!cached.reply.question && cached.reply.destination === 'agent'))) {
      const to = replyStep(current, finish)
      if (to === 'review') return review(draftAt(current, count + 1))
      return move(to)
    }
    return run(async (signal) => {
      await persist({ data: current, step })
      if (signal.aborted) return
      let result: InterviewReply & Pick<Turn, 'trace'>
      try {
        result = await request<InterviewReply & Pick<Turn, 'trace'>>('/guidance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify(interviewInput(current, count, finish)),
        })
      } catch (error) {
        if (signal.aborted) return
        const issue = {
          finish,
          message:
            error instanceof Error && !(error instanceof TypeError)
              ? error.message
              : 'Couldn’t reach Sky. Check your connection and retry.',
        }
        fail(issue)
        await persist({ data: current, step, failure: issue })
        return
      }
      if (signal.aborted) return
      const { trace, ...reply } = result
      const next: Turn = { reply, trace, text: '', selected: [] }
      const answered = { ...current, turns: [...current.turns.slice(0, count), next] }
      await proceed(answered, replyStep(answered, finish), signal)
    })
  }
  const handOver = (to: 'chat' | 'automation') => {
    const { description, exchanges } = interviewInput(draft, Math.max(0, count - 1), false)
    handoff(to, handoffText(description, exchanges, turn && answer(turn)))
  }
  const restore = (index: number) => {
    const data = restoreProposal(draft, index)
    void checkpoint({ data, step: index }, () => {
      change(data)
      move(index)
    })
  }
  const manual = () => {
    const current = { ...draft, turns: turns.slice(0, count) }
    const proposed = manualBrief(current)
    void review(
      {
        ...current,
        edits: { ...(turn ? { responsibilities: proposed.responsibilities } : {}), ...draft.edits },
      },
      true,
    )
  }
  const reviewNow =
    turn && !turn.reply.question ? (
      <Button variant="primary" size="sm" disabled={locked || invalid} onClick={() => void advance(true)}>
        Review agent setup
      </Button>
    ) : (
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
            <a className="builder-link" href={taskHref('agent-builder')} target="_blank" rel="noopener noreferrer">
              Agent builder model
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
      hasSuggestions={!!turn && suggestedAnswers(turn.reply.choices).length > 0}
      change={changeText}
      dictation={dictation}
      busy={pending || busy || saving}
      disabled={locked || !value || invalid}
      send={() => void advance(failure?.finish)}
    />
  )
  return (
    <div className="sky-builder agent-builder" data-review={reviewing || undefined}>
      <header className="sky-head sky-chat-head">
        {reviewing ? (
          <Button size="sm" className="sky-chat-back" disabled={locked} onClick={back} aria-label="Back to interview">
            ‹ Back to interview
          </Button>
        ) : (
          <>
            <Button
              component="a"
              size="sm"
              className="sky-chat-back"
              disabled={locked}
              href={AGENTS_HREF}
              onClick={(event) =>
                inPlace(event, () => {
                  if (locked) return
                  if (currentSession() && outcome.trim() && !storageError) exit()
                  else navigate(AGENTS_HREF)
                })
              }
            >
              ‹ Agents
            </Button>
            {turn && <div className="sky-title">{title}</div>}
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
                <Menu.Item onClick={() => share(true)}>Copy session link</Menu.Item>
                <Menu.Item onClick={() => share(false)}>View transcript</Menu.Item>
                {reviewing && (
                  <Menu.Item disabled={!!plan.issue} onClick={() => downloadBrief(plan)}>
                    Download brief
                  </Menu.Item>
                )}
                <Menu.Item onClick={() => open(true)}>Start over</Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </div>
        )}
      </header>
      {storageError && <p role="alert">{storageError} Your changes are still in this tab.</p>}
      {copyMessage && (
        <p className="builder-copy-notice" role="status">
          {copyMessage}
        </p>
      )}
      {step === 'folder' ? (
        <div className="sky-scroll builder-page">
          <div className="builder-question builder-folder">
            <h1>Which folder should your agent use?</h1>
            <LinkedFolders
              name={plan.brief.name || 'your agent'}
              draft={draft.folders ?? []}
              needs={resourceNeeds(draft)}
              change={(folders) => change({ ...draft, folders })}
              disabled={locked}
            />
            <footer className="builder-pair">
              <button className="builder-link" disabled={locked} onClick={back}>
                Back
              </button>
              {pending ? (
                <span role="status">
                  <Loader size={16} /> Preparing setup…
                </span>
              ) : draft.folders?.length ? (
                <Button variant="primary" disabled={locked} onClick={continueAfterFolder}>
                  Continue
                </Button>
              ) : (
                <button className="builder-link" disabled={locked} onClick={continueAfterFolder}>
                  Set up later
                </button>
              )}
            </footer>
          </div>
        </div>
      ) : reviewing ? (
        <div className="sky-scroll builder-page builder-review-page">
          <ReviewStep
            draft={draft}
            change={update}
            photo={photo}
            plan={plan}
            report={report}
            save={submit}
            generating={pending}
            regenerate={regenerate}
            identityError={identityError}
            error={(draft.harness === 'codex' && codex.error) || error}
            busy={busy || saving}
          />
          <CodexLogin step={codex.step} cancel={codex.cancel} />
        </div>
      ) : !turn && !pending ? (
        <div className="sky-scroll">
          <div className="sky-builder-prompt-stage builder-question builder-intro">
            <OutcomeStep
              value={outcome}
              change={changeText}
              start={(choice) => void advance(false, choice)}
              busy={locked}
            >
              {composer}
            </OutcomeStep>
            {(query.has('collection') || draft.selection.ids.length > 0) && (
              <CollectionSelection value={draft.selection} change={(selection) => update({ ...draft, selection })} />
            )}
            {notice}
            {value && !failure && (
              <div className="builder-pair builder-shortcut">
                <button className="builder-link" disabled={locked || invalid} onClick={manual}>
                  Configure manually
                </button>
                {reviewNow}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="sky-split">
          <div className="sky-split-main">
            <div className="sky-chat-viewport">
              <div className="sky-scroll" ref={transcript}>
                <div className="sky-col builder-conversation">
                  <AnswerStep
                    draft={draft}
                    count={count}
                    busy={locked}
                    pending={pending}
                    change={(next) => change(replaceTurn(next))}
                    send={(choice) => void advance(false, choice)}
                    edit={move}
                  />
                  {path && turn && !pending && (
                    <section className="builder-suggestion">
                      <h2>{path === 'automation' ? 'This sounds like a routine' : 'This sounds like a single task'}</h2>
                      <p>Your request will open as an editable draft. Nothing will run or be sent.</p>
                      <div className="builder-links">
                        <Button variant="primary" size="sm" disabled={locked} onClick={() => handOver(path)}>
                          {path === 'automation' ? 'Set up automation' : 'Open in Chat'}
                        </Button>
                        <button className="builder-link" disabled={locked} onClick={() => void advance(true)}>
                          Continue with agent
                        </button>
                        <button className="builder-link" disabled={locked} onClick={back}>
                          Back
                        </button>
                      </div>
                    </section>
                  )}
                  {turn && !path && !pending && offerFolder(visible) && (
                    <div className="builder-folder-offer">
                      <LinkedFolders
                        name={plan.brief.name || 'your agent'}
                        draft={draft.folders ?? []}
                        needs={resourceNeeds(visible)}
                        change={(folders) => change({ ...draft, folders })}
                        disabled={locked}
                      />
                      <button
                        className="builder-link"
                        disabled={locked}
                        onClick={() => change({ ...draft, folderDeferred: true })}
                      >
                        Set up later
                      </button>
                    </div>
                  )}
                  {turn && !pending && ((!path && !failure) || compact || folded) && (
                    <div className="builder-links">
                      {!path && !failure && reviewNow}
                      {(compact || folded) && (
                        <button
                          className="builder-link"
                          aria-expanded={progressOpen}
                          onClick={() => (compact ? toggleDrawer(true) : fold(false))}
                        >
                          Agent Brief · v{count}
                        </button>
                      )}
                    </div>
                  )}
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
            {turn && count <= maxExchanges && composer}
            {count > maxExchanges && (
              <div className="builder-limit">You can edit the brief directly or change an earlier answer.</div>
            )}
          </div>
          {turn && progressOpen && (
            <SetupProgress
              draft={visible}
              plan={plan}
              change={(next) => change({ ...next, turns })}
              restore={restore}
              compact={!!compact}
              close={() => (compact ? toggleDrawer(false) : fold(true))}
              busy={locked}
            />
          )}
        </div>
      )}
      <Modal opened={discard} onClose={() => open(false)} centered title="Start over?">
        <p>Sky will open a blank setup. You can resume this one from Unfinished Setups on the Agents page.</p>
        <div className="sky-agent-buttons">
          <Button onClick={() => open(false)}>Keep editing</Button>
          <Button
            variant="primary"
            loading={saving}
            onClick={() =>
              void checkpoint({ data: draft, step, failure }, () => {
                open(false)
                navigate(newAgentHref({ step: 'outcome', fresh: true }))
              })
            }
          >
            Start new setup
          </Button>
        </div>
      </Modal>
    </div>
  )
}
