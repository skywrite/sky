import { useEffect, useRef, useState } from 'react'
import { renderPlanBody } from '#lib/weekPlan/document.ts'
import type { ComposedPlan, PlanProgress, ProposeResult } from '#lib/weekPlan/types.ts'
import { frames } from '../chat/turnStream.ts'
import {
  choicesKey,
  composeInput,
  emptyFlow,
  type PlanFlowState,
  type PlanStep,
  restoreFlow,
  withProposal,
} from './planFlow.ts'
import type { WeekData } from './week.tsx'

/** What Sky is in the middle of, for the person waiting on it. */
export type PlanAction = 'propose' | 'rethink' | 'compose' | 'revise' | 'save'
export interface PlanWork {
  action: PlanAction
  started: number
  progress: PlanProgress | null
}

export interface PlanFlow {
  state: PlanFlowState
  busy: PlanWork | null
  /** Why the last step did not finish; the draft is untouched by it. */
  error: string
  /** The step to try again. */
  failed: PlanAction | null
  /** The week's plan file, when the step failed because one is already written. */
  existing: string | null
  /** Counts every plan Sky wrote into the review, so the document is shown fresh each time. */
  written: number
  change: (update: (state: PlanFlowState) => PlanFlowState) => void
  /** Called as the dialog opens: Sky starts reading unless a draft is already there. */
  open: () => void
  propose: () => void
  rethink: () => void
  /** Stop waiting for Sky and plan by hand. */
  withoutSky: () => void
  /** To the review: the plan is written from the choices, unless it already was. */
  review: () => void
  /** The review with the chosen lines as they are, when Sky cannot write the summary. */
  writeWithoutSky: () => void
  setBody: (body: string) => void
  /** `body` is the document as it stands in the editor, which reports typing a moment late. */
  revise: (feedback: string, body?: string) => Promise<boolean>
  save: (body?: string) => void
  go: (step: PlanStep) => void
  retry: () => void
  /** Stop whatever Sky is doing; nothing chosen is lost. */
  cancel: () => void
  /** Throw the draft away and start from Sky's read. */
  startOver: () => void
}

const storageKey = (week: string) => `sky-week-plan:${week}`

/** Whether the browser is keeping a draft for the week. */
export function hasPlanDraft(week: string): boolean {
  try {
    return restoreFlow(sessionStorage.getItem(storageKey(week))).ready
  } catch {
    return false
  }
}

function restore(week: string): PlanFlowState {
  try {
    return restoreFlow(sessionStorage.getItem(storageKey(week)))
  } catch {
    return emptyFlow()
  }
}

class StepFailure extends Error {
  constructor(
    message: string,
    readonly path?: string,
  ) {
    super(message)
  }
}

/** One week's planning draft and the steps that move it. The draft outlives the dialog and a reload. */
export function usePlanFlow(week: string, onSaved: (view: WeekData) => void): PlanFlow {
  const [state, setState] = useState(() => restore(week))
  const [busy, setBusy] = useState<PlanWork | null>(null)
  const [error, setError] = useState('')
  const [failed, setFailed] = useState<PlanAction | null>(null)
  const [existing, setExisting] = useState<string | null>(null)
  const [written, setWritten] = useState(0)
  const sequence = useRef(0)
  const snapshot = useRef(state)
  snapshot.current = state
  const saved = useRef(onSaved)
  saved.current = onSaved

  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey(week), JSON.stringify(state))
    } catch {
      /* The open draft remains usable. */
    }
  }, [state, week])
  useEffect(
    () => () => {
      sequence.current += 1
    },
    [],
  )

  async function request<T>(action: string, data: unknown, current: () => boolean): Promise<T> {
    const response = await fetch(`/week/_api/${week}/plan/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(data),
    })
    if (!response.ok || !response.headers.get('Content-Type')?.includes('text/event-stream')) {
      const result = (await response.json().catch(() => ({}))) as T & { error?: string; path?: string }
      if (!response.ok)
        throw new StepFailure(
          result.error || 'Sky could not finish that step. Your choices are still here.',
          result.path,
        )
      return result
    }
    for await (const frame of frames(response, 35_000)) {
      if (frame.event === 'error') throw new StepFailure(String(frame.data.error))
      if (frame.event === 'result') return frame.data as T
      if (frame.event === 'progress' && current()) {
        const progress = frame.data as unknown as PlanProgress
        setBusy((work) => (work ? { ...work, progress: { ...work.progress, ...progress } } : null))
      }
    }
    throw new StepFailure('The connection ended before Sky finished. Your choices are kept here; try again.')
  }

  async function run(action: PlanAction, step: (current: () => boolean) => Promise<void>): Promise<boolean> {
    const id = ++sequence.current
    setBusy({ action, started: performance.now(), progress: null })
    setError('')
    setFailed(null)
    setExisting(null)
    try {
      await step(() => sequence.current === id)
      return sequence.current === id
    } catch (failure) {
      if (sequence.current === id) {
        setError(failure instanceof Error ? failure.message : 'Try again.')
        setFailed(action)
        setExisting(failure instanceof StepFailure ? (failure.path ?? null) : null)
      }
      return false
    } finally {
      if (sequence.current === id) setBusy(null)
    }
  }

  const change: PlanFlow['change'] = (update) => setState(update)

  const propose = () =>
    void run('propose', async (current) => {
      const result = await request<ProposeResult>('propose', {}, current)
      if (current()) setState((draft) => withProposal(draft, result, false))
    })

  const rethink = () =>
    void run('rethink', async (current) => {
      const draft = snapshot.current
      const result = await request<ProposeResult>(
        'propose',
        { direction: draft.direction.trim(), priorities: draft.priorities.map((p) => ({ text: p.text, why: p.why })) },
        current,
      )
      if (current()) setState((latest) => withProposal(latest, result, true))
    })

  const show = (plan: ComposedPlan, key: string) => {
    setState((draft) => ({ ...draft, plan, planFor: key, step: 'review' }))
    setWritten((count) => count + 1)
  }

  const review = () => {
    const draft = snapshot.current
    const key = choicesKey(draft)
    if (draft.plan && draft.planFor === key) {
      setState((latest) => ({ ...latest, step: 'review' }))
      return
    }
    void run('compose', async (current) => {
      const result = await request<{ plan: ComposedPlan }>('compose', composeInput(draft), current)
      if (current()) show(result.plan, key)
    })
  }

  const writeWithoutSky = () => {
    const draft = snapshot.current
    const input = composeInput(draft)
    sequence.current += 1
    setBusy(null)
    setError('')
    setFailed(null)
    show({ summaryLine: '', body: renderPlanBody({ summary: '', ...input }) }, choicesKey(draft))
  }

  /** The plan with the editor's own words for its body, when the caller read them. */
  const reviewed = (body?: string): ComposedPlan | null => {
    const plan = snapshot.current.plan
    return plan && body !== undefined ? { ...plan, body } : plan
  }

  const revise: PlanFlow['revise'] = (feedback, body) =>
    run('revise', async (current) => {
      const plan = reviewed(body)
      if (!plan) return
      const result = await request<{ plan: ComposedPlan }>('revise', { plan, feedback }, current)
      if (current()) show(result.plan, snapshot.current.planFor)
    })

  const save = (body?: string) =>
    void run('save', async (current) => {
      const plan = reviewed(body)
      if (!plan) return
      setState((draft) => ({ ...draft, plan }))
      const result = await request<{ view: WeekData }>('save', { plan }, current)
      if (!current()) return
      try {
        sessionStorage.removeItem(storageKey(week))
      } catch {
        /* Nothing was kept. */
      }
      setState(emptyFlow())
      saved.current(result.view)
    })

  const cancel = () => {
    sequence.current += 1
    setBusy(null)
  }

  return {
    state,
    busy,
    error,
    failed,
    existing,
    written,
    change,
    open: () => {
      if (!snapshot.current.ready && !busy) propose()
    },
    propose,
    rethink,
    withoutSky: () => {
      cancel()
      setError('')
      setFailed(null)
      setState((draft) => ({ ...draft, ready: true }))
    },
    review,
    writeWithoutSky,
    setBody: (body) => setState((draft) => (draft.plan ? { ...draft, plan: { ...draft.plan, body } } : draft)),
    revise,
    save,
    go: (step) => {
      if (step === 'review') review()
      else setState((draft) => ({ ...draft, step }))
    },
    retry: () => {
      if (failed === 'propose') propose()
      else if (failed === 'rethink') rethink()
      else if (failed === 'compose') review()
      else if (failed === 'save') save()
      else if (failed === 'revise') setFailed(null)
    },
    cancel,
    startOver: () => {
      cancel()
      setError('')
      setFailed(null)
      setExisting(null)
      setState(emptyFlow())
      propose()
    },
  }
}
