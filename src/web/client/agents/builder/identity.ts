import type { Draft } from '#lib/agents/builderSession.ts'
import type { InterviewReply } from '#lib/agents/interview.ts'
import { agentKey, agentName, type AgentsReport } from '#lib/agents/types.ts'

type Identity = NonNullable<Draft['identity']>
type Subject = Exclude<InterviewReply['portraitSubject'], undefined | 'unspecified'>

// Names and features are sampled separately. Neither the role nor the owner's
// notebook is used to choose a face.
const names: Record<Subject, string[]> = {
  man: [
    'Felix',
    'Malik',
    'Hugo',
    'Rafael',
    'Ibrahim',
    'Theo',
    'Andres',
    'Oscar',
    'Kenji',
    'Vikram',
    'Leo',
    'Dario',
    'Noah',
    'Luca',
    'Emil',
    'Idris',
  ],
  woman: [
    'Nina',
    'Ines',
    'Amara',
    'Naomi',
    'Lucia',
    'Zara',
    'Fatima',
    'Leila',
    'Ada',
    'Elena',
    'Sonia',
    'Priya',
    'Tessa',
    'Iris',
    'Maya',
    'Daphne',
  ],
  androgynous: ['Remy', 'River', 'Finley', 'Skyler', 'Marley', 'Ash', 'Dakota', 'Jamie'],
}
const subjects: Record<Subject, string> = { man: 'Man', woman: 'Woman', androgynous: 'Androgynous adult' }
const ages = ['late 20s', 'mid 30s', 'early 40s', 'late 40s', 'mid 50s', 'early 60s']
const hair = [
  'short black curls',
  'a dark wavy crop',
  'a close buzz cut',
  'soft brown waves',
  'straight black hair',
  'copper curls',
  'a high curly bun',
  'sandy blond hair',
  'braids pulled back',
  'chestnut hair',
  'dark auburn hair',
  'a short natural afro',
]
const accents = ['round glasses', 'a warm smile', 'thin metal frames', 'a relaxed smile', 'a thoughtful expression']

function pick<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)]!
}

export function available(name: string, report: AgentsReport) {
  const key = agentKey(name)
  return key !== 'new' && !report.agents.some((a) => a.key === key || agentKey(a.name) === key)
}

function suggest(report: AgentsReport, previous: string[], preference?: InterviewReply['portraitSubject']) {
  const candidates = (Object.keys(names) as Subject[]).flatMap((subject) =>
    names[subject].filter((name) => available(name, report)).map((name) => ({ name, subject })),
  )
  const pool =
    preference && preference !== 'unspecified'
      ? candidates.filter((candidate) => candidate.subject === preference)
      : candidates
  const fresh = pool.filter(({ name }) => !previous.includes(agentKey(name)))
  const choices = fresh.length ? fresh : pool.filter(({ name }) => agentKey(name) !== previous.at(-1))
  if (choices.length) {
    const last = pool.find(({ name }) => agentKey(name) === previous.at(-1))
    const varied = choices.filter(({ subject }) => subject !== last?.subject)
    return pick(varied.length ? varied : choices)
  }
  for (let i = 1; ; i++) {
    const name = 'Assistant ' + i
    if (available(name, report) && !previous.includes(agentKey(name))) return { name, subject: 'unspecified' as const }
  }
}

export function withIdentity(draft: Draft, report: AgentsReport, replace?: string): Draft {
  const reply = draft.turns.at(-1)?.reply
  const requested = draft.edits.name ?? reply?.brief.name
  const preference = reply?.portraitSubject ?? 'unspecified'
  const explicit = requested && agentName.test(requested) && available(requested, report) ? requested : undefined
  const saved = draft.identity
  // Navigating back to review reuses the saved pair. The owner can still name
  // the agent in a later answer or override that choice in the review editor.
  if (saved && replace === undefined) {
    const name = explicit ?? saved.name
    const newSubject = saved.subject && preference !== 'unspecified' && preference !== saved.subject
    if (!newSubject && (name === saved.name || draft.edits.name !== undefined)) return draft
    if (!saved.subject) return { ...draft, identity: { ...saved, name } }
  }
  const previous = replace === undefined ? [] : [...(draft.identity?.previous ?? []), agentKey(replace)].slice(-64)
  const choice =
    replace === undefined && explicit ? { name: explicit, subject: preference } : suggest(report, previous, preference)
  const subject = preference !== 'unspecified' ? preference : choice.subject
  const look = subject !== 'unspecified' ? subjects[subject] : 'Adult'
  const identity: Identity =
    draft.photoRevision && saved && replace !== undefined
      ? { ...saved, name: choice.name, previous }
      : {
          name: choice.name,
          subject,
          appearance: [look, pick(ages), pick(hair), pick(accents)].join(', '),
          previous,
        }
  if (replace === undefined) return { ...draft, identity }
  return { ...draft, identity, edits: { ...draft.edits, name: identity.name } }
}
