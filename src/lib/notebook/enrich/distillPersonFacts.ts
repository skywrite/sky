import { generateText, Output } from 'ai'
import { z } from 'zod'
import { fetchPeopleIndex, readServiceDocument } from '#lib/service/documents.ts'
import { logAIError } from '#shared/ai/errorLog.ts'
import { aiModelFor, type ModelChoice, OPUS } from '#shared/ai/models.ts'
import { MAX_OVERVIEW_LINES, MAX_WORDS_PER_LINE } from '#shared/models/Person/format.ts'
import { withoutPriorities } from '#shared/models/Person/priorities.ts'
import {
  findPersonSubjects,
  type PersonIndexEntry,
  type PersonSubject,
  screenUnlisted,
} from '#shared/models/Person/subjects.ts'
import {
  APPEND_SECTIONS,
  FILL_FIELDS,
  type PersonFacts,
  type PersonPriorities,
  type UnlistedPerson,
} from '#shared/models/Person/write.ts'
import { distillPersonPriorities } from './distillPersonPriorities.ts'
import { normalizeEntityName } from './resolve.ts'
import { fetchEntityScores } from './scores.ts'

// The save-time person-facts distiller: reads the finished conversation
// against the current profiles of the people it mentions and decides what
// the CRM should learn. The calibration lives in the prompt's bar — most
// conversations teach NOTHING about a person, and profiles hold who someone
// IS, never what merely happened (the meeting/chat/message docs already
// record that). Applying the ops, the caps, the format law, and the
// never-delete-unquoted guarantees all live in models/Person/write.ts and
// format.ts (design: models/Person/docs/README.md); this module only asks
// the model.

// Bounds the call: an unbounded one can hang forever.
const AI_TIMEOUT_MS = 180_000

const LINE_RULE = `one fact, at most ${MAX_WORDS_PER_LINE} words, no semicolons`

// A plain union: strict structured output (OpenAI's) refuses the oneOf a discriminated union becomes.
const opSchema = z.union([
  z.object({
    op: z.literal('overview'),
    lines: z
      .array(z.string().describe(LINE_RULE))
      .describe(
        `the full replacement ## Overview, ${MAX_OVERVIEW_LINES} lines at most, every still-true fact carried over`,
      ),
  }),
  z.object({
    op: z.literal('note'),
    section: z.enum(APPEND_SECTIONS),
    text: z.string().describe(`${LINE_RULE}; a fact that stays true, appended forever`),
  }),
  z.object({
    op: z.literal('replace'),
    section: z.enum(APPEND_SECTIONS),
    old: z.string().describe('the existing line, quoted exactly as the profile has it, without its list marker'),
    text: z.string().describe(`the corrected line: ${LINE_RULE}`),
  }),
  z.object({ op: z.literal('field'), field: z.enum(FILL_FIELDS), value: z.string() }),
  z.object({ op: z.literal('site'), url: z.string().describe('a URL that clearly belongs to this person') }),
  z.object({
    op: z.literal('preferred-name'),
    preferred: z.string().describe('only on explicit evidence: "goes by", "call me", a stated correction'),
  }),
])

export type PersonDistillInput = {
  /** The complete conversation or corrected meeting transcript */
  transcript: string
  /** The discovered people and their current profiles */
  subjects: PersonSubject[]
  /** YYYY-MM-DD, anchoring any "currently"/"as of" phrasing */
  today: string
  /** The user's speaker label — never a subject or an unlisted entry */
  userLabel: string
  /** What is being distilled, in the model's words — e.g. 'AI chat conversation' */
  kind?: string
}

export interface PersonDistillResult {
  facts: PersonFacts[]
  unlisted: UnlistedPerson[]
}

/** A distillation plus the subjects it saw — what an applier needs, whole. */
export interface PersonFactsDistillation extends PersonDistillResult {
  subjects: PersonSubject[]
  priorities: Promise<PersonPriorities[]>
}

/**
 * The full front half of person curation over any finished text — chat
 * transcript: service-backed subject discovery (the whole
 * people index, ranked by the service's interaction scores so a bare first
 * name surfaces the likely namesakes), then the distill call. A host that
 * already confirmed the text's people passes them as anchors, and a bare
 * name then resolves to nobody (models/Person/subjects.ts); a saved chat
 * passes the people on the records it read, and a bare name settles among
 * them before the scores do. Service
 * trouble degrades to no subjects and the distiller still runs for its
 * unlisted lane; the caller applies the result via applyPersonFacts. The
 * user is never their own subject.
 */
export async function distillPersonFactsFromText(
  input: {
    text: string
    priorityEvidence?: string[]
    today: string
    userLabel: string
    kind: string
    anchors?: string[]
    contextNames?: string[]
  },
  model: ModelChoice = OPUS,
): Promise<PersonFactsDistillation | undefined> {
  let index: PersonIndexEntry[] = []
  let subjects: PersonSubject[] = []
  try {
    const [people, scores] = await Promise.all([fetchPeopleIndex(), fetchEntityScores()])
    index = people
    subjects = await findPersonSubjects({
      transcript: input.text,
      index,
      readDocument: readServiceDocument,
      excludeNames: [input.userLabel],
      scoreFor: (name) => scores?.get(normalizeEntityName(name)) ?? 0,
      anchors: input.anchors,
      contextNames: input.contextNames,
    })
  } catch {
    subjects = []
  }
  const source = { transcript: input.text, subjects, today: input.today, userLabel: input.userLabel, kind: input.kind }
  // Start together, but let the hosts apply ordinary facts as soon as those are ready.
  const facts = distillPersonFacts(source, model)
  const priorities = distillPersonPriorities(source, input.priorityEvidence ?? [], model)
  const result = await facts
  // Screen against the same index discovery ran over. Empty when the service
  // was unreachable — then nothing can be reported as existing and the lane
  // falls back to person:new hints, which is all it could ever say blind.
  if (!result && !subjects.length) return undefined
  return { subjects, facts: result?.facts ?? [], unlisted: screenUnlisted(result?.unlisted ?? [], index), priorities }
}

function profileBlock(subject: PersonSubject): string {
  return `<profile name="${subject.name}">\n${withoutPriorities(subject.markdown).trim()}\n</profile>`
}

/**
 * The prompt, in the model's words. Format numbers come from format.ts, so
 * tweaking a cap there changes what the model is asked for and what the
 * applier accepts in one move.
 */
export function personFactsPrompt(input: { kind: string; userLabel: string; today: string; profiles: string }): string {
  const user = input.userLabel
  return [
    `You curate the person profiles — the CRM — of a personal markdown notebook. Below are a finished ${input.kind} and the current profiles of the people it may mention. Decide what those profiles should learn and return the operations.`,
    '',
    'EVIDENCE — keep the source and its certainty intact:',
    '- In an AI chat, learn only from the User turns: what the user stated, corrected, or explicitly confirmed. AI turns help interpret the user but are never evidence. Do not promote assistant suggestions, summaries, or assessments into facts, even when the user did not object.',
    '- In a meeting transcript, learn from what the speakers actually said. Confirmed attendee names and the meeting date frame the transcript. Attribute opinions and secondhand reports to their speaker; do not turn them into established facts.',
    '- A question, possibility, proposed role, suggested task, or unconfirmed handoff is not a fact. Preserve uncertainty and qualifications. A later explicit correction overrides an earlier claim.',
    '- Date historical facts from the source, not from the day this profile is saved. A past meeting cannot establish that its temporary situation is still current. Never write floating dates such as "today", "Thursday", or "in two weeks".',
    '- Existing profiles are the baseline to preserve. Their presence is not a reason to rewrite them. If the new source teaches nothing, return no operations.',
    '',
    'THE BAR — most conversations teach nothing about a person:',
    '- Return ZERO ops for a person unless the conversation materially discussed them or revealed durable facts about them. A passing mention teaches nothing.',
    '- The profiles are candidates matched by name, not conclusions: a bare first name in the conversation lists the likeliest profile answering to it — two when their standing with the user is close — and the person meant may be none of them. Attribute a mention to a profile only when its org, role, or history fits the conversation; when it is unclear which person is meant, write nothing about them — no ops and no unlisted entry.',
    "- Profiles hold who a person IS: identity, role, history, family, preferences — what makes them legible in future conversations. The notebook's meetings, messages, and chats already record what HAPPENED; never copy event minutiae into a profile.",
    '- Never invent. Every new or corrected fact needs explicit source evidence under the rules above. Preserve existing facts unless that evidence corrects them.',
    '- Compare meaning across the whole profile, including prose and subsections. Do not append a fact already present in different words, or turn existing prose into additional bullets.',
    '',
    'FORMAT — a reader with no patience takes each line in at a glance:',
    `- One fact per line. At most ${MAX_WORDS_PER_LINE} words. No semicolons. No dashes joining clauses. No lists inside a line.`,
    '- Plain words. Present tense for what is true now, past tense for history.',
    '- A line that breaks these rules is refused, so split a long thought into two lines.',
    '',
    'Operations (name each person exactly as their profile is listed):',
    `- overview: the full replacement ## Overview, ${MAX_OVERVIEW_LINES} lines at most. It answers "who is this and how do they relate to ${user}": role and org, how they connect, and established changes in the relationship or engagement. It REPLACES the current Overview, so preserve every still-true fact. Meeting agendas, progress reports, metrics, deadlines, plans, and one-off tasks do not belong here. Omit this op if nothing material changed or preserving the existing facts would exceed the cap.`,
    `- note: one fact that will stay true, appended to a section forever. Background: origin story, how they met ${user}, career history. Family: spouse, children, birthdays, anniversaries. Info: lasting miscellany — how a name is pronounced, quirks, standing preferences. Never a temporary status, plan, deadline, or one-off event; the source record already holds those.`,
    '- replace: correct a line in Background, Family, or Info only when explicit source evidence shows it is wrong or stale. Quote the old line exactly as the supplied profile has it, without its list marker, and preserve its other still-true facts. Do not replace a line just to shorten or reword it. At most one replacement per existing line; never target text produced by another operation.',
    '- field: fill an empty frontmatter field (location, title, org) the conversation establishes. When the overview states a role, org, or location and that field is empty, send this too.',
    '- site: a URL that clearly belongs to the person (their site, their LinkedIn).',
    '- preferred-name: ONLY on explicit evidence — "goes by", "call me", a stated correction. Never infer from usage alone.',
    '',
    `unlisted: a person the conversation materially discussed who has NO profile below — someone ${user} personally knows or dealt with (met, emailed, works with), with a one-line gist. People only: a company, product, protocol, team, or place is never a person and never belongs here. Never ${user} themself, never the AI assistant, never public figures merely referenced. Give the name alone, with no role or qualifier in parentheses.`,
    '',
    `Today is ${input.today}.`,
    '',
    '<profiles>',
    input.profiles,
    '</profiles>',
  ].join('\n')
}

/**
 * Ask the model what the person profiles should learn from this
 * conversation. Returns undefined on model error — the save proceeds
 * without profile ops, mirroring the other enrichers' abstain behavior.
 */
export async function distillPersonFacts(
  input: PersonDistillInput,
  model: ModelChoice = OPUS,
): Promise<PersonDistillResult | undefined> {
  if (!input.transcript.trim()) return undefined
  const kind = input.kind ?? 'conversation'
  const profiles =
    input.subjects.length > 0
      ? input.subjects.map(profileBlock).join('\n\n')
      : '(no existing profiles matched this conversation)'

  try {
    const { output } = await generateText({
      ...aiModelFor(model),
      abortSignal: AbortSignal.timeout(AI_TIMEOUT_MS),
      output: Output.object({
        schema: z.object({
          people: z
            .array(
              z.object({
                name: z.string().describe('exactly as a listed profile names them'),
                ops: z.array(opSchema),
              }),
            )
            .describe('empty when the conversation taught nothing durable about anyone'),
          unlisted: z
            .array(
              z.object({
                name: z.string().describe("the person's name alone — no role, org, or qualifier in parentheses"),
                kind: z
                  .enum(['person', 'organization', 'product', 'other'])
                  .describe(
                    'person only for a human being; a company, team, product, protocol, project, or place is not a person and is dropped',
                  ),
                gist: z.string().describe('one line of what the conversation established about them'),
              }),
            )
            .describe('people materially discussed who have no profile listed'),
        }),
      }),
      prompt: [
        personFactsPrompt({ kind, userLabel: input.userLabel, today: input.today, profiles }),
        '',
        '<transcript>',
        input.transcript,
        '</transcript>',
      ].join('\n'),
    })
    // The kind field is the structural guard behind the prompt's "people
    // only": the model classifies every entry, and only people survive.
    return {
      facts: output.people,
      unlisted: output.unlisted.filter((u) => u.kind === 'person').map(({ name, gist }) => ({ name, gist })),
    }
  } catch (err) {
    // Abstain, but never silently: a chronically failing distiller must be
    // distinguishable from "nothing worth learning" in ai-errors.jsonl.
    await logAIError({ source: 'ai:chat', stage: 'people:distill', message: (err as Error).message })
    return undefined
  }
}
