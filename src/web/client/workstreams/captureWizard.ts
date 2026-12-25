import {
  CAPTURE_HORIZON_CHOICES as horizons,
  type CaptureRequest,
  type CaptureResponse,
} from '#lib/workstreams/captureTypes.ts'
import type { ProjectDraft } from '../../../service/handler/workstreams/drafts.ts'
export type { ProjectDraft }

export function startDraft(intent = '', parentId?: string, requestId: string = crypto.randomUUID()): ProjectDraft {
  return {
    requestId,
    intent,
    parentId,
    answers: [],
    answer: '',
    step: 'intro',
    documents: { include: [], exclude: [] },
    assist: true,
    title: '',
    outcome: '',
    understanding: '',
    goals: [],
    actions: [],
    decisions: [],
    missing: [],
    team: [],
    people: '',
    edited: [],
  }
}
// An edited request invalidates generated conclusions. Keep only the owner's corrections and selections.
export function changeRequest(d: ProjectDraft, intent: string): Partial<ProjectDraft> {
  const reset: Partial<ProjectDraft> = {
    title: '',
    outcome: '',
    understanding: '',
    horizon: undefined,
    goals: [],
    actions: [],
    decisions: [],
    missing: [],
  }
  for (const key of Object.keys(reset) as (keyof ProjectDraft)[]) if (d.edited.includes(key)) delete reset[key]
  return {
    ...reset,
    intent,
    answers: [],
    answer: '',
    choices: [],
    response: undefined,
    documentsChanged: undefined,
    documents: {
      ...d.documents,
      findings: undefined,
      purpose: d.edited.includes('purpose') ? d.documents.purpose : undefined,
    },
  }
}
export function documentQuestion(d: ProjectDraft) {
  return d.response?.sources.length || d.documentsChanged
    ? 'Anything else I should read?'
    : 'Are there any documents I should read?'
}

export function combinedReply(d: ProjectDraft) {
  return [...(d.choices ?? []), d.answer.trim()].filter(Boolean).join('\n\n')
}

export function interviewRequest(d: ProjectDraft, finish = false): CaptureRequest {
  const question = d.step === 'conversation' ? d.response?.question : null
  const reply = combinedReply(d)
  const answers =
    d.step === 'conversation' && reply
      ? [
          ...d.answers,
          {
            field: question?.field ?? ('followup' as const),
            question: question?.prompt ?? documentQuestion(d),
            reply: d.response?.reply || d.response?.understanding,
            answer: reply,
          },
        ]
      : d.answers
  const { include, exclude, children, searchFiles, purpose } = d.documents
  const fields = ['title', 'outcome', 'understanding', 'goals', 'actions', 'decisions', 'missing'] as const
  const edits = fields.filter((k) => d.edited.includes(k))
  const previousSources = d.response?.sources.filter((s) => !s.selected && !exclude.includes(s.path)).map((s) => s.path)
  return {
    intent: d.intent.trim(),
    answers,
    currentBrief: d.response && !d.documentsChanged ? Object.fromEntries(fields.map((k) => [k, d[k]])) : undefined,
    corrections: edits.length ? Object.fromEntries(edits.map((k) => [k, d[k]])) : undefined,
    previousSources: previousSources?.length ? previousSources : undefined,
    documents: { include, exclude, children, searchFiles, purpose: d.edited.includes('purpose') ? purpose : undefined },
    horizon: d.edited.includes('horizon') ? d.horizon : undefined,
    ...(finish && { finish: true }),
  }
}
export function applyBrief(d: ProjectDraft, request: CaptureRequest, response: CaptureResponse): ProjectDraft {
  const proposed = {
    title: response.suggestedTitle || response.title,
    outcome: response.suggestedOutcome || response.outcome,
    understanding: response.understanding,
    goals: response.goals ?? [],
    decisions: response.decisions ?? [],
    missing: response.missing ?? [],
    actions: response.actions?.length ? response.actions : response.firstResult ? [response.firstResult] : [],
    horizon: response.horizon ?? undefined,
  }
  const purpose = d.edited.includes('purpose')
    ? d.documents.purpose
    : response.purpose || [proposed.title, proposed.outcome].join('. ').slice(0, 1200)
  const findings = purpose
    ? response.sources.flatMap((s) =>
        s.reason && s.quote && s.revision && !s.selected && !d.documents.exclude.includes(s.path)
          ? [{ id: s.path, reason: s.reason, quote: s.quote, revision: s.revision }]
          : [],
      )
    : []
  const next: ProjectDraft = {
    ...d,
    ...proposed,
    response,
    answers: request.answers,
    answer: '',
    choices: [],
    // A ready brief still gets a conversational opportunity to supply missing evidence.
    step: request.finish ? 'review' : 'conversation',
    documentsChanged: undefined,
    documents: { ...d.documents, purpose, findings },
  }
  for (const field of Object.keys(proposed) as (keyof typeof proposed)[])
    if (d.edited.includes(field)) Object.assign(next, { [field]: d[field] })
  return next
}
export function canReviewDraft(d: ProjectDraft) {
  return d.step === 'conversation' && !!d.response && !combinedReply(d) && !d.documentsChanged
}
export function manualBrief(d: ProjectDraft): ProjectDraft {
  return {
    ...d,
    title: d.title || d.intent.trim().split('\n')[0]!.slice(0, 160),
    outcome: d.outcome || d.intent.trim(),
    step: 'review',
    assist: false,
    actions: d.actions.length ? d.actions : [''],
  }
}
const clean = (rows: string[]) => rows.map((v) => v.trim()).filter(Boolean)
export function projectInput(d: ProjectDraft) {
  const activity = (kind: 'action' | 'decision') => (title: string) => ({
    id: crypto.randomUUID(),
    title,
    kind,
    state: 'ready',
    executor: 'human',
  })
  const timing = horizons.find((h) => h.value === d.horizon)
  // Only a direct selection can pin a source to the runner. Inferred and inherited evidence stays in the collection.
  return {
    requestId: d.requestId,
    parentId: d.parentId,
    intent: d.intent.trim() || d.outcome.trim(),
    title: d.title.trim(),
    outcome: d.outcome.trim(),
    understanding: d.understanding.trim(),
    unknowns: clean(d.missing),
    team: d.team,
    stakeholders: clean(d.people.split('\n')).map((name) => ({ id: crypto.randomUUID(), name })),
    goals: clean(d.goals).map((title) => ({ id: crypto.randomUUID(), title, done: false, evidence: '' })),
    activities: [...clean(d.actions).map(activity('action')), ...clean(d.decisions).map(activity('decision'))],
    documents: d.documents,
    notes: [...(timing ? ['Timing: ' + timing.label] : []), ...d.answers.map((a) => a.question + '\n' + a.answer)].join(
      '\n\n',
    ),
    sources: (d.response?.sources ?? [])
      .filter((s) => !d.documents.exclude.includes(s.path) && d.documents.include.includes(s.path))
      .map(({ id, path, label }) => ({ id, path, label, sensitive: true })),
    sky: { mode: d.assist ? 'assist' : 'off' },
  }
}
