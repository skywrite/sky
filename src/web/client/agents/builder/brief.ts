import type { InterviewReply, InterviewRequest, Proposal } from '#lib/agents/interview.ts'
import { guidance, topicFor } from '#lib/agents/outcomes.ts'
import {
  agentKey,
  agentName,
  checkApproach,
  waitForGoAhead,
  waitForRequest,
  type AgentBrief,
  type AgentSetup,
  type AgentsReport,
} from '#lib/agents/types.ts'
import type { Selection } from '../../../../service/handler/collections/types.ts'

export type Step = 'outcome' | 'interview' | 'review' | number
export const revisionQuestion = 'What would you like to change?'
export interface Turn {
  reply: InterviewReply
  selected: string[]
  text: string
}
export interface Draft {
  outcome: string
  turns: Turn[]
  edits: Partial<Proposal>
  portrait: boolean
  selection: Selection
  requests: string
  images: string
  shared: boolean
  suggest: boolean
  checkFirst: boolean
}

export function blank(ids: string[] = []): Draft {
  return {
    outcome: '',
    turns: [],
    edits: {},
    selection: { ids, mode: 'review', recordings: false },
    requests: '100',
    images: '4',
    shared: true,
    portrait: true,
    suggest: true,
    checkFirst: false,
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

const names = [
  'Rowan',
  'Avery',
  'Morgan',
  'Quinn',
  'Robin',
  'Sage',
  'Ellis',
  'Cameron',
  'Reese',
  'Jordan',
  'Devin',
  'Ari',
  'Kai',
  'Harper',
  'Riley',
  'Adrian',
  'Alex',
  'Taylor',
  'Casey',
  'Sam',
  'Drew',
  'Blair',
  'Kit',
  'Marin',
]

function available(name: string, report: AgentsReport) {
  const key = agentKey(name)
  return key !== 'new' && !report.agents.some((a) => a.key === key)
}

export function suggestName(current: string, report: AgentsReport) {
  const start = names.findIndex((n) => agentKey(n) === agentKey(current)) + 1
  const next = [...names.slice(start), ...names.slice(0, start)].find(
    (n) => agentKey(n) !== agentKey(current) && available(n, report),
  )
  if (next) return next
  for (let i = 1; ; i++) {
    const candidate = 'Assistant ' + i
    if (agentKey(candidate) !== agentKey(current) && available(candidate, report)) return candidate
  }
}

// A manual review is always possible, even without a configured model.
// Keep the owner's exact words and any answers that couldn't be incorporated by the model.
export function manualBrief(d: Draft): Proposal {
  const guide = guidance[topicFor(d.outcome)]
  const last = d.turns.at(-1)
  const brief = last?.reply.brief ?? {
    name: names[0]!,
    role: guide.role,
    outcome: d.outcome.length <= 1000 ? d.outcome.trim() : 'Take responsibility for ' + guide.role + '.',
    responsibilities:
      d.outcome.length > 1000 ? d.outcome : guide.responsibilities.map((text) => '- ' + text).join('\n'),
    success: guide.success.map((text) => '- ' + text).join('\n'),
    approach: guide.review,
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
  const suggested =
    agentName.test(proposal.name) && available(proposal.name, report) ? proposal.name : suggestName('', report)
  const fields = { ...proposal, name: suggested, ...d.edits }
  const name = fields.name.trim()
  const role = fields.role.trim()
  const initiative = d.suggest ? 'Suggest new work within this role. ' + waitForGoAhead : waitForRequest
  const review = d.checkFirst ? checkApproach : 'Bring me the result for final review.'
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
    ...(d.portrait && { portrait: true }),
    ...(d.shared && { models: { dailyRequests: Number(d.requests), dailyImages: Number(d.images) } }),
  }
  const access = d.selection.ids.length ? d.selection : undefined
  const issue = () => {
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
      const { dailyRequests: r, dailyImages: i } = setup.models
      if (!/^\d+$/.test(d.requests) || !/^\d+$/.test(d.images) || r < 1 || r > 10000 || i > Math.min(r, 100))
        return 'Check model limits in Settings & access. Allow 1–10,000 requests and 0–100 images a day. Images count toward the request limit.'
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
