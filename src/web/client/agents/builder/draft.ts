import type { BuilderSession, SessionRef, Snapshot } from '#lib/agents/builderSession.ts'
import { guidance, topicFor } from '#lib/agents/outcomes.ts'
import { agentRouteOf, newAgentHref } from '../routes.ts'
import { blank, type Draft, type Step } from './brief.ts'

const prefix = 'sky:new-agent:v1'
const link = (search = location.search) => new URLSearchParams(search).getAll('collection')
const key = (ids = link()) => prefix + ':' + JSON.stringify(ids)
const newDraftKey = (ids: string[], fresh = false) => 'sky:agent-setup:new:' + JSON.stringify([fresh, ...ids])
function tabKey(ref?: SessionRef) {
  if (ref) return 'sky:agent-setup:' + ref.id
  // Keep an unsent handoff separate from this tab's ordinary New Agent draft.
  if (history.state?.handoffId) return 'sky:agent-setup:handoff:' + history.state.handoffId
  return newDraftKey(link(), new URLSearchParams(location.search).has('fresh'))
}

function clearBrowserDraft(ids: string[]) {
  sessionStorage.removeItem(key(ids))
  localStorage.removeItem(key(ids))
  if (localStorage.getItem(prefix) === JSON.stringify(ids)) localStorage.removeItem(prefix)
}

// Save & exit may have started from Collections. Keep the shortcut scoped to that draft.
export function savedBrowserDraft() {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(prefix) ?? 'null')
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) return
    const saved = localStorage.getItem(key(ids))
    if (!saved) return
    return {
      title: 'Draft saved in this browser',
      href: newAgentHref({ collections: ids }),
      remove() {
        if (localStorage.getItem(key(ids)) !== saved)
          throw new Error('This draft changed in another tab. Refresh Agents and review it before deleting.')
        sessionStorage.removeItem(newDraftKey(ids))
        clearBrowserDraft(ids)
      },
    }
  } catch {
    return
  }
}
export function sessionUrl(id: string, step?: Step, revision?: number) {
  return newAgentHref({ session: id, step, revision })
}

type PreviousChoice = [label: string, text: string]
interface PreviousDraft {
  outcome: string
  answers: Record<string, { choice: 0 | 1 | 'own'; text: string }>
  role?: string
  selection: Draft['selection']
  requests: string
  images: string
  portrait: boolean
  additional?: string
  tailored?: {
    role: string
    review: string
    success: { choices: PreviousChoice[] }
    responsibilities: { choices: PreviousChoice[] }
    voice?: PreviousChoice[]
  }
}

// The old four-step form stored choice indices. Preserve explicit edits and grants without
// treating a suggested choice the owner never touched as an instruction.
export function migrate(previous: PreviousDraft): Draft {
  const d = blank()
  const { answers, outcome, tailored } = previous
  const guide = guidance[topicFor(outcome)]
  d.outcome = outcome
  d.portrait = previous.portrait === true
  d.shared = answers.models?.choice === 1
  if (answers.collections?.choice === 1) d.selection = previous.selection
  d.requests = previous.requests ?? d.requests
  d.images = previous.images ?? d.images
  d.suggest = answers.initiative?.choice !== 0
  d.checkFirst = answers.approvals?.choice === 1
  const role = previous.role ?? tailored?.role
  if (role) d.edits.role = role
  if (answers.name?.choice === 'own') d.edits.name = answers.name.text
  for (const field of ['success', 'responsibilities', 'personality'] as const) {
    const a = answers[field]
    if (a?.choice === 'own') d.edits[field] = a.text
    else if (a || tailored) {
      const index = a?.choice ?? 0
      const choices = field === 'personality' ? tailored?.voice : tailored?.[field].choices
      const value = choices?.[index]?.[1] ?? guide[field === 'personality' ? 'voice' : field]?.[index]
      if (value) d.edits[field] = value
    }
  }
  const extra = ['initiative', 'approvals', 'accounts', 'updates', 'collections', 'models'].map((k) =>
    answers[k]?.choice === 'own' ? answers[k]!.text : '',
  )
  const approach = [tailored?.review ?? guide.review, ...extra, previous.additional].filter(Boolean).join('\n\n')
  if (approach !== guide.review) d.edits.approach = approach
  return d
}

// Unsent text stays in this tab. Never overlay a newer server revision with an old local edit.
export function readDraft(session?: BuilderSession): Snapshot {
  const ids = link()
  try {
    const local = JSON.parse(sessionStorage.getItem(tabKey(session)) ?? 'null')
    if (local?.data && local.revision === session?.revision) return { ...session, data: local.data, step: local.step }
    if (!session && !new URLSearchParams(location.search).has('fresh')) {
      const stored = JSON.parse(sessionStorage.getItem(key()) ?? localStorage.getItem(key()) ?? 'null')
      const data = stored?.data
      if (typeof data?.outcome === 'string' && Array.isArray(data?.selection?.ids)) {
        if (data.answers) return { data: migrate(data), step: stored.step === 'outcome' ? 'outcome' : 'review' }
        if (Array.isArray(data.turns) && data.edits) return stored
      }
    }
  } catch {
    // Browsers that disable storage can still finish in one visit.
  }
  const outcome = typeof history.state?.agentRequest === 'string' ? history.state.agentRequest : ''
  return session ?? { data: { ...blank(ids), outcome }, step: 'outcome' }
}
export function storeDraft(data: Draft, step: Step, ref?: SessionRef) {
  try {
    sessionStorage.setItem(tabKey(ref), JSON.stringify({ data, step, revision: ref?.revision }))
  } catch {
    /* Submitted turns still live on the owner’s Sky. */
  }
}
export function clearDraft(ref?: SessionRef) {
  try {
    sessionStorage.removeItem(tabKey(ref))
    if (ref || new URLSearchParams(location.search).has('fresh')) return
    clearBrowserDraft(link())
  } catch {
    /* Private browsing. */
  }
}

export function currentStep(d: Draft, saved: Step, search = location.search): Step {
  const requested = new URLSearchParams(search).get('step')
  const step = requested ?? String(saved)
  if (!d.outcome.trim()) return 'outcome'
  if (step === 'review') return 'review'
  if (step === 'folder' && d.turns.length) return 'folder'
  if (step === 'interview' && d.turns.length) return 'interview'
  // Browser history can point past the end after restoring a previous proposal.
  if (/^\d+$/.test(step) && d.turns.length) return Math.min(Number(step), d.turns.length - 1)
  return 'outcome'
}

export function stepUrl(step: Step, session?: string | null, search = location.search) {
  const params = new URLSearchParams(search)
  params.set('step', String(step))
  params.delete('edit')
  params.delete('session')
  const route = session === undefined ? agentRouteOf(location.pathname) : null
  const id = session ?? (route?.kind === 'new' ? route.session : null)
  if (id) params.delete('fresh')
  const base = id ? newAgentHref({ session: id }) : newAgentHref()
  return base + '?' + params
}
