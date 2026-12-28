import * as path from 'node:path'
import { eligible } from '#lib/decisionWizard/guidance.ts'
import type { DecisionDocument } from '#shared/models/Decision/mod.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { FutureRoutesOptions } from '../future/mod.ts'
import type { FutureWeighing } from '../future/types.ts'
import { dueFields, type LinkOf, pressing, sentence } from './rows.ts'
import type { Need, NeedOption } from './types.ts'
import { requestTime } from './when.ts'

const hrefOf = (name: string): string => `/future/decisions/${encodeURIComponent(name)}`

/** What the decision wizard laid out. Its pick shows only once the person has seen its assessment there. */
function optionsOf(weighing: FutureWeighing | null): NeedOption[] {
  if (!weighing?.run) return []
  const { plan, answers } = weighing
  const seen = plan.guide?.assessment
  return eligible(plan, answers).map((at) => {
    const { title, short, why } = plan.options[at]!
    return { title, short, why, ...(seen?.pick === at ? { suggested: seen.why } : {}) }
  })
}

/** Open decisions, and made ones whose first step is still waiting. */
export async function decisionRows(
  { store, wizard, review }: FutureRoutesOptions,
  { now, linkOf }: { now: ZonedDateTime; linkOf: LinkOf },
): Promise<Need[]> {
  const { decisions, today } = await store.report()
  const all = store.notebook()?.decisions.getAll().getAllItems() ?? []
  const docs = new Map(all.map(({ doc, path: file }) => [path.basename(file, '.md'), doc]))
  const open = decisions.filter(({ state }) => state === 'open')
  const noticed = new Set((await review?.view())?.suggestions.map(({ name }) => name))
  const rows = await Promise.all(
    open.map(async ({ name, title, target, revision = '', since }): Promise<Need> => {
      const doc = docs.get(name)
      const day = since ?? doc?.yaml.created
      const row = {
        id: `decision:${name}`,
        time:
          requestTime('Identified', doc?.identified?.epochMilliseconds, now) ??
          (typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day)
            ? { label: since ? 'Identified' : 'Created', at: day }
            : undefined),
        version: revision,
        kind: 'decision' as const,
        via: 'decisions',
        ...dueFields(target, now),
        urgent: pressing(target, now),
        href: hrefOf(name),
      }
      if (noticed.has(name))
        return {
          ...row,
          line: sentence(`It looks like you already decided on “${title}”.`, { linkOf }),
          type: 'page',
        }
      const weighing = (await wizard?.weighing(name)) ?? null
      const question = weighing && weighing.plan.frames[weighing.answers.frame ?? weighing.plan.frame]?.title
      return {
        ...row,
        line: question ? sentence(question, { linkOf }) : { text: title, names: [] },
        type: 'decision',
        name,
        revision,
        options: optionsOf(weighing),
        day: today,
      }
    }),
  )
  return [...rows, ...waitingSteps(docs, now, linkOf)]
}

/** Until then the first step of a made call sits on a day like any other to-do. */
const STARTED_WITHIN_DAYS = 3

function waitingSteps(docs: Map<string, DecisionDocument>, now: ZonedDateTime, linkOf: LinkOf): Need[] {
  const today = now.plainDateTime.plainDate
  return [...docs].flatMap(([name, doc]): Need[] => {
    const decided = doc.decided?.plainDateTime.plainDate.ymd
    if (!doc.awaitingFirstStep || !decided || decided > today.addDays(-STARTED_WITHIN_DAYS).ymd) return []
    return [
      {
        id: `step:${name}`,
        time: requestTime('Decided', doc.decided?.epochMilliseconds, now),
        version: doc.firstStep!,
        kind: 'followthrough',
        via: 'decisions',
        line: sentence(`You decided “${doc.summary || name}”. The first step is still open.`, { linkOf }),
        urgent: false,
        type: 'page',
        href: hrefOf(name),
      },
    ]
  })
}
