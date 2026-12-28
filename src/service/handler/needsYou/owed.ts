import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { OpenPromise } from './promises.ts'
import { dueFields, type LinkOf, pressing, sentence } from './rows.ts'
import type { Need } from './types.ts'

const AHEAD_DAYS = 7
const LATE_DAYS = 14
/** A promise without a date is left alone for its first days. */
const UNDATED_AFTER_DAYS = 2

/** Everyone in a summary's "To" column: "Jane Doe, Tom Okafor (Atlas)" is two people. */
function promisedTo(to: string, linkOf: LinkOf): { to: string; people: string[] } {
  if (linkOf(to)) return { to, people: [] }
  const people = to
    .replace(/\([^)]*\)/g, '')
    .split(/[,;&]| and /)
    .map((name) => name.trim())
    .filter(Boolean)
  // Words Sky doesn't know as names stay as they were written.
  const known = people.length > 0 && people.every((name) => linkOf(name))
  return { to: known ? new Intl.ListFormat('en-US').format(people) : to, people }
}

/** The promises worth bringing back now: due soon or late, or made a while ago without a date. */
export function promiseRows(promises: OpenPromise[], { now, linkOf }: { now: ZonedDateTime; linkOf: LinkOf }): Need[] {
  const { plainDate: today } = now.plainDateTime
  const timely = promises.filter(({ due, commitment }) =>
    due
      ? due.slice(0, 10) <= today.addDays(AHEAD_DAYS).ymd && due.slice(0, 10) >= today.addDays(-LATE_DAYS).ymd
      : commitment.day <= today.addDays(-UNDATED_AFTER_DAYS).ymd,
  )
  return timely
    .sort(
      (a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || b.commitment.day.localeCompare(a.commitment.day),
    )
    .map(({ id, commitment, line, todo, personal, due }) => {
      const { to, people } = promisedTo(commitment.to, linkOf)
      return {
        id: `promise:${id}`,
        version: id,
        kind: 'followthrough',
        via: 'promises',
        time: { label: 'Promised', at: commitment.day },
        line: sentence(line, { fill: { to }, also: people, linkOf }),
        ...dueFields(due, now),
        urgent: pressing(due, now),
        type: 'promise',
        words: commitment.words,
        day: commitment.day,
        file: commitment.file,
        todo,
        list: personal ? 'Personal' : 'Professional',
      }
    })
}
