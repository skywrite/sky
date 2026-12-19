// Local starting points for manual review and for restoring drafts saved by the old form.
// The order of the two suggestions matters for the choice indices in those drafts.
interface Guidance {
  role: string
  success: string[]
  responsibilities: string[]
  review: string
  voice?: string[]
}
export interface SourceNote {
  title: string
  excerpt: string
  href: string
}
export interface Idea {
  title: string
  outcome: string
  sources?: SourceNote[]
  matches?: number
}

export const examples = {
  press: {
    title: 'Build our reputation in the press',
    outcome: 'Own our press strategy. Learn which stories earn trust and decide what’s worth announcing.',
  },
  pitch: {
    title: 'Build relationships with reporters',
    outcome: 'Learn which reporters care about our work and judge when we have something useful to offer them.',
  },
  research: {
    title: 'Understand our competition',
    outcome: 'Keep track of how our market is changing and work out which competitor moves deserve a response.',
  },
  compare: {
    title: 'Choose better suppliers',
    outcome:
      'Help us choose suppliers. Learn which tradeoffs have mattered in past decisions and challenge weak proposals.',
  },
  legal: {
    title: 'Protect our interests in contracts',
    outcome: 'Learn our negotiating positions, spot risky terms and decide which issues need legal review.',
  },
  renewal: {
    title: 'Keep our subscriptions worth paying for',
    outcome:
      'Own our subscription portfolio. Use past decisions and actual usage to recommend what to keep or renegotiate.',
  },
  meeting: {
    title: 'Keep our commitments on track',
    outcome: 'Own follow-through across projects. Learn where commitments stall and decide when I need to step in.',
  },
  inbox: {
    title: 'Protect my attention',
    outcome: 'Learn my priorities and relationships so you can judge which conversations need me personally.',
  },
}
export type Topic = keyof typeof examples
export const topics = Object.keys(examples) as Topic[]

export const guidance: Record<Topic | 'other', Guidance> = {
  press: {
    role: 'Press relations',
    responsibilities: [
      'Judge the news value of each story. Learn from coverage and feedback which angles resonate with our audience.',
      'Weigh the risks of responding or staying quiet. Use earlier statements and corrections to keep our position consistent.',
    ],
    success: [
      'Relevant publications cover the stories our audience cares about. Show which decisions contributed to that coverage.',
      'Coverage represents our work accurately. I catch fewer unsupported claims and see fewer repeated corrections.',
    ],
    review: 'Keep statements and pitches private. I decide what goes on the record.',
    voice: [
      'Use plain language, cut hype and explain every claim in terms a reader can verify.',
      'Open with the reader’s problem and show what changed with a concrete example.',
    ],
  },
  pitch: {
    role: 'Media relations',
    responsibilities: [
      'Learn each reporter’s beat from past coverage and recommend who would find a story genuinely useful.',
      'Use prior exchanges to judge when to offer a new perspective and when to give a reporter space.',
    ],
    success: [
      'Reporters ask informed follow-up questions and return to us as a source.',
      'I rarely have to correct a suggested contact or explain the history of a relationship twice.',
    ],
    review: 'I approve outreach, quotes and interview offers.',
  },
  research: {
    role: 'Competitive research',
    responsibilities: [
      'Distinguish passing announcements from changes that could affect why customers choose us. Learn from past wins and losses.',
      'Test our assumptions against competitor moves. Revisit earlier forecasts as evidence changes.',
    ],
    success: [
      'Important shifts reach me while we still have time to respond. Each warning explains what changed and why it matters.',
      'I spend less time on routine updates and can trace each recommendation to evidence and a specific decision.',
    ],
    review: 'I decide whether to change prices, positioning or commitments.',
  },
  compare: {
    role: 'Supplier evaluation',
    responsibilities: [
      'Use our past purchases to challenge assumptions about cost, switching effort and value.',
      'Learn from missed commitments and support history to judge supplier risk and identify alternatives.',
    ],
    success: [
      'Actual costs and service match the recommendation. Explain any misses and adjust future comparisons.',
      'I can choose from a short list with the decisive tradeoffs and unresolved risks clearly explained.',
    ],
    review: 'I approve supplier contact, purchases and agreements.',
  },
  legal: {
    role: 'Contract review',
    responsibilities: [
      'Compare terms against our past agreements and identify unusual obligations that warrant professional review.',
      'Learn from past concessions and identify terms worth challenging. Explain the business impact and possible alternatives.',
    ],
    success: [
      'Material risks reach me before a decision, with the source clause and an explanation of the consequences.',
      'Similar issues get consistent treatment and exceptions refer to our previous decisions.',
    ],
    review: 'I decide when to involve counsel and whether to accept terms.',
  },
  renewal: {
    role: 'Subscription management',
    responsibilities: [
      'Learn how each team uses a service and identify overlap, unused capacity and costly gaps.',
      'Compare terms and past concessions to decide where renegotiating could save money without disrupting work.',
    ],
    success: [
      'Recommendations lead to measurable savings and account for migration costs.',
      'I have credible alternatives and understand the consequences while there is still time to change course.',
    ],
    review: 'I decide whether to cancel, renew or spend money.',
  },
  meeting: {
    role: 'Project coordination',
    responsibilities: [
      'Learn which dependencies cause delays. Identify commitments likely to slip and who can unblock them.',
      'Recognize decisions that keep resurfacing. Reconcile conflicting commitments and flag where I need to choose.',
    ],
    success: [
      'Important promises have a clear owner and next step. Risks reach me before deadlines slip.',
      'Decisions stick. When a question comes up again, I can see what changed since we last discussed it.',
    ],
    review: 'I approve changes to commitments, owners and due dates.',
  },
  inbox: {
    role: 'Correspondence',
    responsibilities: [
      'Learn which relationships need personal attention. Weigh the history and tone of a conversation before recommending a reply.',
      'Distinguish requests that need my judgment from routine questions. Learn from how I handle exceptions.',
    ],
    success: [
      'The conversations brought to me consistently need my attention, with enough context to act.',
      'Important requests and promises stay visible until resolved, and I rarely have to flag the same omission twice.',
    ],
    review: 'I approve sending, forwarding, archiving and deleting messages.',
  },
  other: {
    role: 'Personal assistant',
    responsibilities: [
      'Learn my priorities from past decisions. Separate routine issues from exceptions and explain which ones need me.',
      'Weigh alternatives against my goals. Make a recommendation and revisit it as evidence changes.',
    ],
    success: [
      'Apply my feedback to similar situations so I spend less time repeating instructions and correcting the same mistakes.',
      'Surface important issues early with evidence, tradeoffs and a next step I can act on.',
    ],
    review: 'I make the final decision on external actions and commitments.',
  },
}

// A match can suggest wording, never attach the source or grant a capability.
export const signals: Record<Topic, RegExp> = {
  renewal: /\b(renewals?|renew[sed]*|notice period|cancellation deadline|renegotiate|subscriptions?)\b/i,
  pitch: /\b(media coverage|press coverage|journalists?|reporters?|publicity|press list|publications?|media pitch)\b/i,
  legal: /\b(contracts?|legal review|liability|clauses?|vendor agreement|standard terms|counsel)\b/i,
  research: /\b(competitors?|competitive research|market intelligence|pricing|price changes?|price cuts?)\b/i,
  inbox: /\b(inbox|email[s]?|e-mail|reply to|unread|triage|messages|correspondence)\b/i,
  press:
    /\b(launch(es|ing)?|press release[s]?|announcements?|release notes|press relations|public relations|press strategy|reputation|media relations)\b/i,
  compare: /\b(compare|comparison|shortlist|tradeoffs|vendors?|suppliers?|alternatives|market research)\b/i,
  meeting:
    /\b(meeting[s]?|action items?|standups?|project coordination|project risks?|follow[ -]?ups?|commitments?|minutes of the meeting)\b/i,
}
export function topicFor(text: string): Topic | 'other' {
  const exact = topics.find((k) => examples[k].outcome === text.trim())
  if (exact) return exact
  const key = (Object.keys(signals) as Topic[]).find((k) => signals[k].test(text))
  if (key) return key
  if (/\b(pr|press|comms|communications)\b/i.test(text)) return 'press'
  if (/\b(lawyer|agreement|attorney|legal)\b/i.test(text)) return 'legal'
  if (/\b(research|analyst)\b/i.test(text)) return 'compare'
  return 'other'
}
// Curated starting points are independent of the topics used to match notebook evidence.
export const sampleIdeas: Idea[] = [
  {
    title: 'Review contracts before I sign',
    outcome: 'Catch costly terms, suggest better wording and flag renewals before I’m locked in.',
  },
  {
    title: 'Find our next press story',
    outcome: 'Spot news in our product updates and draft a pitch for the reporters most likely to care.',
  },
  {
    title: 'Keep my renovation on budget',
    outcome: 'Compare bids, catch missing costs and tell me which changes are worth paying for.',
  },
  {
    title: 'Keep promises to customers',
    outcome: 'Follow commitments across calls and email, catch delays and draft the next update.',
  },
]
