import { gmailThreadUrl } from '#lib/google/gmailLinks.ts'
import type { Talk } from './evidence.ts'
import type { Place, WaitingItem } from './types.ts'

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * The conversation it began in. In Slack a note answers the message itself, so it lands in the right thread.
 * In a mail thread it goes to the one person who owes it, and nowhere when Sky can't tell which address is theirs.
 */
function whereItBegan({ who, steps }: WaitingItem, { place, mail }: Talk): Place | undefined {
  if (mail) {
    const { account, thread, others } = mail
    const person =
      others.find(({ name, address }) => sameName(name ?? '', who) || sameName(address, who)) ??
      (others.length === 1 ? others[0] : undefined)
    const link = gmailThreadUrl(account, thread)
    return (
      person && { via: 'Gmail', oneToOne: true, target: { medium: 'Email', account, thread, link, to: person.address } }
    )
  }
  const link = steps.find((step) => step.link)?.link
  return place?.target.medium === 'Slack' && link ? { ...place, target: { medium: 'Slack', link } } : place
}

/**
 * Finds where a note about each thing can go. Something from a meeting has no conversation of its own,
 * so it takes the latest one the owner had with that person alone.
 */
export function withPlaces(items: WaitingItem[], talks: readonly Talk[]): WaitingItem[] {
  if (items.every(({ place }) => place)) return items
  const byId = new Map(talks.map((talk) => [talk.id, talk]))
  const alone = talks
    .filter(({ person, place }) => person && place)
    .sort((a, b) => b.lines.at(-1)!.at.localeCompare(a.lines.at(-1)!.at))
  return items.map((item) => {
    if (item.place) return item
    const began = byId.get(item.steps[0]!.talk ?? '')
    const place = (began && whereItBegan(item, began)) ?? alone.find(({ person }) => sameName(person!, item.who))?.place
    return place ? { ...item, place } : item
  })
}
