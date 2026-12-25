import { z } from 'zod'
import type { DecisionWizardTask } from '#universal/ai/tasks.ts'
import { normalizeQuote, type Passage } from './evidence.ts'
import { CHECK_KINDS, nameOptions, type DecisionFacts, type Inquiry, type Question } from './guidance.ts'

const line = z.string().trim().min(1).max(1200)
const key = z.number().int().nonnegative()
const concise = z.string().trim().min(1).max(200)
export const ResearchAnswer = z.object({
  kind: z.enum(CHECK_KINDS),
  relevance: concise.nullable().describe('Ask what would change without a constraint, or null when already clear'),
  belief: concise,
  option: key.nullable(),
  impact: concise,
  probability: z.number().int().min(0).max(100).nullable(),
  basis: z.string().trim().max(240),
  finding: z.string().trim().max(300),
  sources: z.array(z.object({ source: key, quote: z.string().trim().min(8).max(600) })).max(3),
  question: concise,
  nextStep: concise.describe('One concrete check, including who or what could settle the question'),
  suggestions: z.array(concise).max(3),
})
export const FrontierAnswer = z.object({
  pick: key,
  why: line,
  risk: line,
  reconsider: line,
  firstStep: z.string().trim().max(400),
})

/** Decide before requesting a question, without asking another model to score its difficulty. */
export function investigationTask(facts: DecisionFacts, inquiry?: Inquiry): DecisionWizardTask {
  if (inquiry?.recheck) return 'decision-research'
  if (inquiry) return 'decision-framing'
  const last = facts.assumptions.at(-1)
  if (!last || last.relevance === 'none' || last.relevance === 'execution') return 'decision-research'
  if (last.result === 'refuted') return 'decision-framing'
  if (
    last.result === 'open' &&
    (last.relevance === 'decision' ||
      last.relevance === 'unsure' ||
      (last.evidence?.trim() && last.sources.length) ||
      (last.personEstimates?.length ?? 0) > 1)
  )
    return 'decision-framing'
  return 'decision-research'
}

export function checkedQuestion(
  answer: z.infer<typeof ResearchAnswer>,
  evidence: Passage[],
  facts: DecisionFacts,
  inquiry?: Inquiry,
): Question {
  const sources = answer.sources.map(({ source, quote }) => {
    const passage = evidence[source]
    if (!passage || !normalizeQuote(passage.text).includes(normalizeQuote(quote)))
      throw new Error(
        'Sky could not verify a quote against its source. Try checking again or supply your own evidence.',
      )
    return { file: passage.file, day: passage.day, kind: passage.kind, quote: normalizeQuote(quote) }
  })
  const option = inquiry ? inquiry.option : answer.option
  if (option !== null && !facts.options.some((item) => item.id === option && item.eligible))
    throw new Error('The question referred to an option outside the current list. Try another check.')
  const prose = (text: string) =>
    nameOptions(normalizeQuote(text), (id) => facts.options.find((o) => o.id === id)?.title)
  const belief = inquiry?.belief ?? prose(answer.belief)
  if (
    !inquiry?.recheck &&
    facts.assumptions.some((item) => normalizeQuote(item.belief).toLowerCase() === normalizeQuote(belief).toLowerCase())
  )
    throw new Error('That assumption is already recorded. Review it under Assumptions or ask about a different one.')
  const requested = inquiry?.kind ?? answer.kind
  const kind = requested === 'fact' && !sources.length ? 'verification' : requested
  return {
    kind,
    sources,
    option,
    belief,
    mine: !!inquiry && !inquiry.fromPlan,
    impact: inquiry?.impact || prose(answer.impact),
    relevance: answer.relevance ? prose(answer.relevance) : null,
    question: prose(answer.question),
    nextStep: prose(answer.nextStep),
    probability: kind === 'prediction' ? answer.probability : null,
    basis: kind === 'prediction' ? prose(answer.basis) : '',
    suggestions: kind === 'prediction' ? answer.suggestions.map(prose) : [],
    finding: sources.length ? prose(answer.finding) : 'Sky couldn’t confirm this in your notebook.',
  }
}
