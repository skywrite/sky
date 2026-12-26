import type { Draft, Turn } from '#lib/agents/builderSession.ts'
import type { InterviewRequest, Proposal } from '#lib/agents/interview.ts'
import { guidance, topicFor } from '#lib/agents/outcomes.ts'
import { planSchema } from '#lib/agents/resources.ts'
import {
  agentName,
  automaticPurchases,
  checkApproach,
  delegatedWork,
  finalReview,
  verifiedCompletion,
  waitForRequest,
  type AgentBrief,
  type AgentSetup,
  type AgentsReport,
} from '#lib/agents/types.ts'
import { available } from './identity.ts'

export type { Draft, Step, Turn } from '#lib/agents/builderSession.ts'
export const revisionQuestion = 'What would you like to change?'

export function blank(ids: string[] = []): Draft {
  return {
    outcome: '',
    turns: [],
    edits: {},
    selection: { ids, mode: 'review', recordings: false },
    requests: '',
    images: '',
    shared: true,
    portrait: true,
    suggest: true,
    checkFirst: false,
    finalReview: false,
  }
}

export function answer(turn: Turn) {
  return [...turn.selected, turn.text.trim()].filter(Boolean).join('\n')
}

export function interviewInput(d: Draft, count: number, finish: boolean): InterviewRequest {
  return {
    description: d.outcome.trim(),
    exchanges: d.turns.slice(0, count).map((turn) => ({
      question: turn.reply.question || revisionQuestion,
      answer: answer(turn),
    })),
    finish,
  }
}

export function choose(turn: Turn, choice: string): string[] {
  return turn.selected.includes(choice)
    ? turn.selected.filter((value) => value !== choice)
    : turn.reply.multiple
      ? [...turn.selected, choice]
      : [choice]
}

// A manual review is always possible, even without a configured model.
// Keep the owner's exact words and any answers that couldn't be incorporated by the model.
export function manualBrief(d: Draft): Proposal {
  const guide = guidance[topicFor(d.outcome)]
  const last = d.turns.at(-1)
  const brief = last?.reply.brief ?? {
    name: d.identity?.name ?? '',
    role: guide.role,
    outcome: d.outcome.length <= 1000 ? d.outcome.trim() : 'Take responsibility for ' + guide.role + '.',
    responsibilities:
      d.outcome.length > 1000 ? d.outcome : guide.responsibilities.map((text) => '- ' + text).join('\n'),
    success: guide.success.map((text) => '- ' + text).join('\n'),
    approach:
      d.finalReview === undefined
        ? guide.review
        : 'Use granted access within the brief. Ask for decisions only when needed and continue independent work.',
    personality: guide.voice?.[0] ?? 'Be direct and concise. Explain decisions in plain language and flag uncertainty.',
  }
  if (!last || !answer(last)) return brief
  return { ...brief, responsibilities: [brief.responsibilities, last.reply.question, answer(last)].join('\n\n') }
}

export const sections = {
  outcome: 'Responsibility',
  responsibilities: 'Work and deliverables',
  approach: 'Review and approval',
  success: 'What success looks like',
  personality: 'Personality',
}
export type Section = keyof typeof sections

export function build(d: Draft, report: AgentsReport) {
  const proposal = d.turns.at(-1)?.reply.brief ?? manualBrief(d)
  const fields = { ...proposal, name: d.identity?.name ?? proposal.name, ...d.edits }
  const name = fields.name.trim()
  const role = fields.role.trim()
  const initiative = !d.suggest
    ? waitForRequest
    : d.checkFirst
      ? 'Identify useful work within this role and propose the approach for my review.'
      : 'Start and continue useful work within this role and your existing permissions. Ask when blocked or when a specific action needs my approval.'
  const review = [
    ...(d.finalReview === undefined ? [] : [delegatedWork]),
    ...(d.checkFirst ? [checkApproach] : []),
    ...(d.automaticPurchases ? [automaticPurchases] : []),
    d.finalReview === false ? verifiedCompletion : finalReview,
  ].join('\n\n')
  const responsibilities = [
    fields.responsibilities.trim(),
    '### How to work',
    fields.approach.trim(),
    '### Initiative',
    initiative,
    '### Approvals',
    review,
  ].join('\n\n')
  const brief: Required<AgentBrief> = {
    name,
    role,
    outcome: fields.outcome.trim(),
    responsibilities,
    success: fields.success.trim(),
    personality: fields.personality.trim(),
  }
  const setup: AgentSetup = {
    ...(d.finalReview !== undefined && {
      workPolicy: {
        version: 1,
        autonomous: true,
        initiative: !!d.suggest,
        checkFirst: !!d.checkFirst,
        autoComplete: !d.finalReview,
        automaticCheckout: !!d.automaticPurchases,
        monitorFolders: !!d.monitorFolders,
      },
    }),
    ...(d.folders?.length && { folders: d.folders }),
    ...(d.plan && { plan: d.plan }),
    ...(d.codingModel && { codingModel: d.codingModel }),
    ...(d.codingModel && d.useForReasoning && { useForReasoning: true }),
    ...(d.portrait &&
      !d.photoRevision && {
        portrait: true,
        ...(d.identity?.appearance.trim() && { appearance: d.identity.appearance.trim() }),
      }),
    ...(d.shared && {
      models: {
        ...(d.requests.trim() && { dailyRequests: Number(d.requests.trim()) }),
        ...(d.images.trim() && { dailyImages: Number(d.images.trim()) }),
        ...(d.openRouterPrice?.trim() && { openRouterMaxPrice: Number(d.openRouterPrice) }),
      },
    }),
  }
  const access = d.selection.ids.length ? d.selection : undefined
  const issue = () => {
    if (d.plan && !planSchema.safeParse(d.plan).success)
      return 'Check the machine sizes and work limits under Settings & Access.'
    if (!agentName.test(name) || name.length > 40)
      return 'Use up to 40 letters, numbers, spaces or hyphens for the name. Start with a letter or number.'
    if (!available(name, report)) return 'That name is taken or reserved. Choose another.'
    if (!role || role.length > 80 || /[\r\n]/.test(role)) return 'Write the role on one line in 1–80 characters.'
    for (const k of Object.keys(sections) as Section[]) {
      if (!fields[k].trim()) return 'Complete “' + sections[k] + '” before creating the agent.'
    }
    if (brief.outcome.length > 1000) return 'Shorten the responsibility to 1,000 characters.'
    if (responsibilities.length > 5000)
      return (
        'Shorten “Work and deliverables” or “Review and approval” by ' +
        (responsibilities.length - 5000) +
        ' characters.'
      )
    if (brief.success.length > 4000) return 'Shorten the success criteria to 4,000 characters.'
    if (brief.personality.length > 4000) return 'Shorten the personality to 4,000 characters.'
    if (setup.models) {
      const { dailyRequests: r, dailyImages: i, openRouterMaxPrice: price } = setup.models
      const reqText = d.requests.trim()
      const imgText = d.images.trim()
      if (price !== undefined && (!Number.isFinite(price) || price < 0 || price > 1000))
        return 'Choose an OpenRouter price from $0 to $1,000 per million tokens or leave the ceiling blank.'
      if (reqText && (!/^\d+$/.test(reqText) || r === undefined || r < 1 || r > 10000))
        return 'Check model limits in Settings & Access. Allow 1–10,000 requests a day, or leave blank for unlimited.'
      if (imgText && (!/^\d+$/.test(imgText) || i === undefined || i < 0 || i > 100))
        return 'Check model limits in Settings & Access. Allow 0–100 images a day, or leave blank for unlimited.'
      if (r !== undefined && i !== undefined && i > r)
        return 'Check model limits in Settings & Access. Images count toward the request limit.'
    }
    return ''
  }
  return { fields, brief, setup, access, issue: issue() }
}
export type Plan = ReturnType<typeof build>

export function downloadBrief({ brief }: Plan) {
  const body = [
    '# ' + brief.name,
    '## Role',
    brief.role,
    '## Purpose',
    brief.outcome,
    '## Responsibilities',
    brief.responsibilities,
    '## Success criteria',
    brief.success,
    '## Personality',
    brief.personality,
  ].join('\n\n')
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([body + '\n'], { type: 'text/markdown' }))
  link.download = brief.name.replaceAll(' ', '-') + '-brief.md'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
