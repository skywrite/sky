import {
  canvasIssue,
  canvasRefs,
  emptyCanvas,
  mapCanvas,
  type Canvas,
  type Connection,
} from '#shared/models/Canvas/mod.ts'
import { profileRefs } from '#shared/models/Group/canvas.ts'
import { groupKey } from '#shared/models/Group/names.ts'
import type { Change } from '../../../../service/handler/people/groupAssistant.ts'
import type { GroupDetail, ProfileSummary } from '../../../../service/handler/people/types.ts'
import { layout } from './layout.ts'

export type Card = {
  id: string
  name: string
  aliases: string[]
  role: string
  create?: boolean
  reference?: boolean
}
export type Draft = Canvas & {
  name: string
  cards: Card[]
  recent: string[]
  /** Editor state only. Manual corrections take precedence over future suggestions. */
  connectionMode?: 'manual' | 'suggested' | 'arrange'
}
export type Timeline = { past: Draft[]; current: Draft; future: Draft[] }
export type EditLink = Connection & { original?: Connection }
export const relationship = { association: 'Line', hierarchy: 'Hierarchy', directional: 'Arrow' }
export const count = (n: number) => n + (n === 1 ? ' person' : ' people')
export const firstName = (p: Card) => p.name.split(' ')[0]
export const card = (person: ProfileSummary): Card => ({
  id: person.id,
  name: person.name,
  aliases: person.aliases,
  role: person.title || person.current[0]?.name || '',
})
export const membersOf = (draft: Draft) => draft.cards.filter((p) => !p.reference)
export const referenceCard = (name: string): Card => ({
  name: name.trim(),
  id: 'node:' + groupKey(name),
  aliases: [],
  role: '',
  reference: true,
})

/** The editor uses stable card IDs while a name changes. Only readable refs leave the editor. */
export function createDraft(group?: GroupDetail | null, people = group?.members ?? []): Draft {
  const cards = group?.members.map(card) ?? []
  const canvas = group?.canvas ?? emptyCanvas()
  const profiles = profileRefs(people)
  const ids = new Set(cards.map((p) => p.id))
  const directory = new Map(people.map((p) => [p.id, p]))
  const local = new Map<string, string>()
  for (const name of canvasRefs(canvas)) {
    const id = profiles.resolve(name)
    const profile = id && directory.get(id)
    const p = profile ? { ...card(profile), reference: true } : referenceCard(name)
    if (!ids.has(p.id)) {
      cards.push(p)
      ids.add(p.id)
    }
    local.set(groupKey(name), p.id)
  }
  return { name: group?.name ?? '', cards, recent: [], ...mapCanvas(canvas, (name) => local.get(groupKey(name))!) }
}

export function serializeCanvas(draft: Draft, people: Pick<ProfileSummary, 'id' | 'name' | 'aliases'>[]): Canvas {
  const profiles = profileRefs(people)
  const cards = new Map(draft.cards.map((p) => [p.id, p]))
  const positions = [...draft.positions]
  const placed = new Set(canvasRefs(draft))
  const standalone = draft.cards.filter((p) => p.reference && !placed.has(p.id))
  if (standalone.length) {
    const auto = layout(draft, false).positions
    for (const p of standalone) positions.push({ node: p.id, ...auto[p.id] })
  }
  return mapCanvas({ connections: draft.connections, positions }, (id) => {
    const p = cards.get(id)!
    if (p.create || p.id.startsWith('node:')) return p.name
    const ref = profiles.nameFor(p)
    if (!ref)
      throw new Error('Give “' + p.name + '” a unique name or alias in People to save its connections or position.')
    return ref
  })
}

export function replaceCard(draft: Draft, id: string, card: Card) {
  if (id !== card.id && draft.cards.some((p) => p.id === card.id))
    return '“' + card.name + '” is already on this canvas.'
  const change = (key: string) => (key === id ? card.id : key)
  const canvas = mapCanvas(draft, change)
  const issue = canvasIssue(canvas)
  if (issue) return issue
  Object.assign(draft, canvas)
  draft.cards = draft.cards.map((p) => (p.id === id ? card : p))
  draft.recent = draft.recent.map(change)
}
export const timeline = (current: Draft): Timeline => ({ current, past: [], future: [] })
export function sameCanvas(a: Draft, b: Draft) {
  return (
    a.name === b.name &&
    JSON.stringify(a.cards) === JSON.stringify(b.cards) &&
    JSON.stringify(a.positions) === JSON.stringify(b.positions) &&
    JSON.stringify(a.connections) === JSON.stringify(b.connections)
  )
}
export function changedBy(state: Timeline, current: Draft): Timeline {
  if (sameCanvas(current, state.current)) return { ...state, current }
  return { current, past: [...state.past.slice(-59), state.current], future: [] }
}
export function step(state: Timeline, action: 'undo' | 'redo'): Timeline {
  const { past, current, future } = state
  if (action === 'undo')
    return past.length ? { past: past.slice(0, -1), current: past.at(-1)!, future: [current, ...future] } : state
  return future.length ? { past: [...past, current], current: future[0], future: future.slice(1) } : state
}
export function removeCard(draft: Draft, id: string) {
  draft.cards = draft.cards.filter((p) => p.id !== id)
  draft.connections = draft.connections.filter((c) => c.from !== id && c.to !== id)
  draft.positions = draft.positions.filter((p) => p.node !== id)
  draft.recent = draft.recent.filter((person) => person !== id)
}
export function connect(draft: Draft, { from, to, type, label }: Connection) {
  const others = draft.connections.filter(
    (c) =>
      !(
        c.type === type &&
        ((c.to === to && c.from === from) || (type === 'association' && c.to === from && c.from === to))
      ),
  )
  const connections = [...others, { from, to, type, ...(label?.trim() && { label: label.trim() }) }]
  const issue = canvasIssue({ connections, positions: draft.positions })
  if (!issue) {
    draft.connections = connections
    draft.connectionMode = 'manual'
  }
  return issue
}

/** Dictation often attaches conversational words to a name. Keep complete directory
 * matches intact, even when the last word also has a common use in speech. */
export function spokenPerson(name: string, index: NameIndex) {
  if (!index.voice || index.has(groupKey(name))) return name
  const base = name.replace(
    /(?:\s+(?:um|uh|well|still|next|too|then|also|here|there|again|please|okay|actually|so))+$/i,
    '',
  )
  return index.has(groupKey(base)) ? base : name
}

export class NameIndex extends Map<string, Card[]> {
  constructor(
    readonly scores: ReadonlyMap<string, number>,
    readonly voice = false,
  ) {
    super()
  }
  score(p: Card) {
    return this.scores.get(p.id) ?? 0
  }
  ranked(people: Card[]) {
    return people.toSorted((a, b) => this.score(b) - this.score(a) || a.name.localeCompare(b.name))
  }
}
const selfNames = ['me', 'myself', 'i']
export const isSelf = (name: string) => selfNames.includes(groupKey(name))
export const missingSelf =
  'I couldn’t match you to one People profile. Check your full name in About Me or add yourself by name.'

/** Keep interaction scores and pronouns outside the undo history and serialized canvas. */
export function nameIndex(people: Card[], profiles: Pick<ProfileSummary, 'id' | 'score'>[] = [], ownerId?: string) {
  const names = new NameIndex(new Map(profiles.map((p) => [p.id, p.score])))
  for (const person of people) {
    for (const key of new Set([person.name, firstName(person), ...person.aliases].filter(Boolean).map(groupKey))) {
      const list = names.get(key) ?? []
      list.push(person)
      names.set(key, list)
    }
  }
  const owner = people.find((p) => p.id === ownerId)
  for (const key of selfNames) {
    if (owner) names.set(key, [owner])
    else names.delete(key)
  }
  return names
}

export const capitalize = (value: string) => value.trim().replace(/(^|\s)\p{Ll}/gu, (c) => c.toUpperCase())
export const newPerson = (name: string, roster: Card[] = []): Card => {
  const base = 'new:' + groupKey(name)
  let id = base
  // A corrected card keeps its temporary ID so all links to it survive.
  for (let n = 2; roster.some((p) => p.id === id); n++) id = base + '-' + n
  return {
    name: capitalize(name),
    id,
    aliases: [],
    role: 'New profile',
    create: true,
  }
}

interface Options {
  fixedName?: string
  partial?: boolean
  /** Retain provisional cards until the final transcript can disambiguate them. */
  live?: boolean
  choices?: Map<string, string>
}
export interface Plan {
  state: Timeline
  question?: { key: string; people: Card[] }
  /** Includes provisional winners so a group-specific decision can outweigh global rank. */
  candidates: Map<string, Card[]>
  warning?: string
  issue?: string
  highlight: string[]
}

/** Recompute interim speech against the same starting point each time. A revised word cannot leave a stray edit. */
export function plan(start: Timeline, changes: Change[], index: NameIndex, options: Options = {}): Plan {
  let state = start
  const result: Plan = { state, highlight: [], candidates: new Map() }
  for (let i = 0; i < changes.length; i++) {
    const { action, names, target, label } = changes[i]
    if (action === 'undo' || action === 'redo') {
      state = step(state, action)
      continue
    }
    const draft = structuredClone(state.current)
    const lookup = (token: string, create = true): string | undefined => {
      if (action === 'add' || target) token = spokenPerson(token, index)
      const key = groupKey(token)
      if (!key) return
      if (isSelf(key) && !index.has(key)) {
        result.warning = missingSelf
        return
      }
      const existing = draft.cards.find((p) => p.reference && groupKey(p.name) === key)
      if (existing && action !== 'add') return existing.id
      const matches = [
        ...(index.get(key) ?? []),
        ...draft.cards.filter((p) => p.create && (groupKey(p.name) === key || groupKey(firstName(p)) === key)),
      ]
      let person: Card | undefined = matches.length === 1 ? matches[0] : undefined
      if (!matches.length && index.voice && key.includes(' ')) {
        // A suspected surname may be part of the next phrase. A shared first name
        // alone cannot attach an unknown full name to an existing profile.
        // Later connections may repeat the same mistranscribed name. Reuse the
        // roster decision without treating an arbitrary diagram label as a person.
        const possible = action === 'add' ? index.get(key.split(' ')[0]) : result.candidates.get(key)
        if (possible?.length) {
          result.candidates.set(key, index.ranked(possible))
          person = possible.find((p) => p.id === options.choices?.get(key))
        }
      }
      if (matches.length > 1) {
        const present = matches.filter((p) => draft.cards.some((c) => c.id === p.id && !c.reference))
        const selected = options.choices?.get(key)
        person = selected ? matches.find((p) => p.id === selected) : present.length === 1 ? present[0] : undefined
        if (!person) {
          const ranked = index.ranked(matches)
          const bare = !key.includes(' ')
          const infer = bare && create && !matches.some((p) => p.create) && present.length === 0
          if (infer) {
            result.candidates.set(key, ranked)
            // Follow the same threefold interaction-score lead as person discovery in chat.
            const lead = index.score(ranked[0])
            if (!selected && lead > 0 && lead >= 3 * index.score(ranked[1])) person = ranked[0]
          }
          if (!person) {
            result.question ??= { key, people: ranked }
            if (!options.live) return
          }
        }
      }
      if (!person && options.partial) return
      const pick = person ?? (action === 'add' ? newPerson(token, draft.cards) : referenceCard(token))
      const current =
        draft.cards.find((p) => p.id === pick.id) ??
        draft.cards.find(
          (p) => p.id.startsWith('node:') && [pick.name, ...pick.aliases].some((n) => groupKey(n) === groupKey(p.name)),
        )
      if (current) {
        if (!current.reference || action !== 'add') return current.id
        const issue = replaceCard(draft, current.id, pick)
        if (issue) result.issue = issue
        return pick.id
      }
      if (!create) {
        result.issue ??= '“' + token + '” isn’t on this canvas.'
        return
      }
      // Drawing a line to an existing profile never signs that person up for a group.
      draft.cards.push(action === 'add' ? pick : { ...pick, reference: true })
      result.highlight.push(pick.id)
      return pick.id
    }
    if (action === 'name') {
      const name = names[0]?.trim()
      if (name && options.fixedName && groupKey(options.fixedName) !== groupKey(name)) {
        if (options.live) continue
        result.issue = 'This canvas belongs to “' + options.fixedName + '”. Create another group from Groups.'
        return result
      }
      if (name && !options.fixedName) draft.name = name
    } else if (action === 'arrange') {
      draft.positions = []
      if (!draft.connections.length) draft.connectionMode = 'arrange'
    } else if (action === 'add' || action === 'node') {
      const ids = names.map((n) => lookup(n)).filter((id): id is string => !!id)
      if (ids.length) draft.recent = [...new Set(ids)]
    } else if (action === 'remove') {
      for (const token of names) {
        const id = lookup(token, false)
        if (id) removeCard(draft, id)
      }
    } else {
      if (!target || !names.length) continue
      // Resolve co-leaders together. Expanding “the team” after each link would
      // put the second leader under the first, then give them different teams.
      const targets = [target]
      if (action === 'hierarchy') {
        while (i + 1 < changes.length) {
          const next = changes[i + 1]
          if (
            next.action !== action ||
            next.label !== label ||
            !next.target ||
            next.names.length !== names.length ||
            next.names.some((n, j) => n !== names[j])
          )
            break
          targets.push(next.target)
          i++
        }
      }
      const ends = new Set(targets.map((n) => lookup(n, action !== 'disconnect')).filter((id): id is string => !!id))
      if (!ends.size) continue
      const ids = names.flatMap((n) => {
        if (n === '@recent') return draft.recent.filter((id) => !ends.has(id))
        if (n === '@roots') {
          const children = new Set(draft.connections.filter((c) => c.type === 'hierarchy').map((c) => c.to))
          return membersOf(draft)
            .filter((p) => !ends.has(p.id) && !children.has(p.id))
            .map((p) => p.id)
        }
        if (n === '@all') return draft.cards.map((p) => p.id).filter((id) => !ends.has(id))
        const id = lookup(n, action !== 'disconnect')
        return id ? [id] : []
      })
      if (!ids.length && !result.question && !result.warning && !names.includes('@roots'))
        result.issue ??= 'Name the people you want to connect.'
      const sources = new Set(ids)
      for (const to of ends) {
        for (const from of sources) {
          if (action === 'disconnect') {
            draft.connectionMode = 'manual'
            draft.connections = draft.connections.filter(
              (c) => !((c.from === from && c.to === to) || (c.from === to && c.to === from)),
            )
          } else {
            const error = connect(draft, {
              ...(action === 'hierarchy' ? { from: to, to: from } : { from, to }),
              type: action,
              label: label ?? undefined,
            })
            if (error) {
              if (options.live) continue
              result.issue = error
              return result
            }
            result.highlight.push(from, to)
          }
        }
      }
    }
    state = changedBy(state, draft)
  }
  if (!result.issue || options.partial || options.live) result.state = state
  return result
}
