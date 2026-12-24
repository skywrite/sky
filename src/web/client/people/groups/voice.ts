import { groupKey } from '#shared/models/Group/names.ts'
import type { Change } from '../../../../service/handler/people/groupAssistant.ts'
import { commands } from './commands.ts'
import { isSelf, NameIndex, type Card } from './draft.ts'

// Dictation can switch spellings between a live word and the final name check.
// Pool only known single-word handles. Typed names and full names remain exact.
function sound(name: string) {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ph/g, 'f')
    .replace(/ch(?=[rl])|ck|c(?=[aou])/g, 'k')
    .replace(/(?:ie|ey|y)$/, 'i')
}
export function voiceIndex(directory: NameIndex) {
  const index = new NameIndex(directory.scores, true)
  const pools = new Map<string, Card[]>()
  for (const [name, people] of directory) {
    if (isSelf(name) || name.length < 3 || name.includes(' ')) {
      index.set(name, people)
      continue
    }
    const key = sound(name)
    const pool = pools.get(key) ?? []
    for (const p of people) if (!pool.includes(p)) pool.push(p)
    pools.set(key, pool)
    index.set(name, pool)
  }
  return index
}

/** Keep an earlier known spelling when the checker substitutes a homophone.
 * An explicit full name outranks a guess, even one supplied by the spell checker. */
export function keepSpelling(heard: string, checked: string, index: NameIndex) {
  const word = /[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*/gu
  const before = heard.match(word) ?? []
  const after = checked.match(word) ?? []
  if (!before.length) return checked
  // A final transcript may omit the heading. Align the remaining suffix when
  // words were dropped, but never use an unrelated name to rewrite a full name.
  const offset = before.length - after.length
  let i = 0
  return checked.replace(word, (token) => {
    const at = i++
    const original = before[at + offset]
    if (!original || groupKey(original) === groupKey(token)) return token
    const fullName = (words: string[], pos: number) =>
      [pos - 1, pos].some(
        (start) => start >= 0 && start + 1 < words.length && index.has(groupKey(words[start] + ' ' + words[start + 1])),
      )
    if (fullName(before, at + offset)) return offset === 0 ? original : token
    if (fullName(after, at)) return token
    const old = index.get(groupKey(original))
    return old && (old === index.get(groupKey(token)) || sound(groupKey(original)) === sound(groupKey(token)))
      ? original
      : token
  })
}

export type Pass = 'preview' | 'review'
export type ResponsePlan = { changes: Change[]; unavailable?: boolean }
export type Interpret = (text: string, pass: Pass, signal: AbortSignal, title?: string) => Promise<ResponsePlan>
type Answer = { text: string; changes: Change[]; pass: Pass }
type Lane = {
  request?: AbortController
  timer?: number
  busy?: Promise<void>
  last?: string
  next: number
  failures: number
}

const filler =
  /^(?:a|the|we|we'll|will|would|may|can|i|me|my|you|he|she|they|it|then|to|and|or|so|with|in|on|is|are|be|have|as|for|of|this|that|group|team|sky|add|let|let's|create|please|include|okay|ok|now|well|all|our|who|do|go|right|like|just|um|uh)$/i

/** Recognize people inside unfinished prose, independently of the command grammar.
 * Prefer a full name over several matching first names. Never guess between namesakes. */
export function mentions(text: string, index: NameIndex) {
  const names = new Set<string>()
  for (const chunk of text
    .normalize('NFC')
    .replace(/[’‘]/g, "'")
    .split(/[,;.!?\n]+/)) {
    const words = chunk.match(/[\p{L}\p{M}]+(?:['-][\p{L}\p{M}]+)*/gu) ?? []
    for (let i = 0; i < words.length; i++) {
      for (let end = Math.min(i + 5, words.length); end > i; end--) {
        const name = words.slice(i, end).join(' ').replace(/'s$/i, '')
        if ((end === i + 1 && filler.test(name)) || !index.has(groupKey(name))) continue
        names.add(name)
        i = end - 1
        break
      }
    }
  }
  return [...names]
}

export function spokenEdits(text: string, index: NameIndex) {
  const parsed = commands(text, index)
  const changes = [...parsed.changes]
  // A noun in a sentence can be a guest or a manager. Show it without conferring membership.
  if (!parsed.understood || changes.every((c) => c.action === 'name')) {
    const used = new Set(changes.flatMap((c) => [...c.names, c.target ?? '']).map(groupKey))
    const names = mentions(text, index).filter((n) => !used.has(groupKey(n)))
    if (names.length) changes.push({ action: 'node', names })
  }
  const understood = parsed.understood && parsed.changes.length === changes.length
  const exact =
    understood &&
    changes.every(
      (c) =>
        c.action === 'name' ||
        [...c.names, c.target].every((n) => !n || n.startsWith('@') || isSelf(n) || index.has(groupKey(n))),
    )
  return { changes, understood, exact }
}

function prefixOf(text: string, spoken: string) {
  // A transcript can replace an entire item, or finish "Jo" as "Jordan".
  return spoken.startsWith(text) && (spoken.length === text.length || !/[\p{L}\p{M}'-]/u.test(spoken[text.length]))
}

const additions = (changes: Change[]) => changes.flatMap((c) => (c.action === 'add' ? c.names : []))

/** A spell check, transcript replacement or review can omit a whole list item.
 * Restore only known names in gaps anchored by the same surrounding list.
 * Where a new word occupies the gap, keep the replacement. */
function preserveRoster(before: string[], changes: Change[], index: NameIndex) {
  if (before.length < 2) return changes
  const after = additions(changes)
  if (!after.length || before.every((name, i) => name === after[i])) return changes
  const earlier = new Set(before.map(groupKey))
  const later = new Set(after.map(groupKey))
  const shortened = after.length < before.length && [...later].some((name) => earlier.has(name))
  const same = (a: string, b: string) => {
    const left = groupKey(a)
    const right = groupKey(b)
    if (left === right || index.get(left)?.some((p) => index.get(right)?.includes(p))) return true
    // The same check can correct one spelling and drop the adjacent name.
    // Align the corrected word without changing its spelling or resolving an identity.
    if (!shortened || earlier.has(right) || later.has(left) || left.includes(' ')) return false
    return (
      left.length >= 4 &&
      left.length === right.length &&
      left[0] === right[0] &&
      [...left].filter((letter, i) => letter !== right[i]).length === 1
    )
  }
  const insert = new Map<number, string[]>()
  let prev = -1
  let next = -1
  for (let i = 0; i <= before.length; i++) {
    const end = i === before.length
    const j = end ? after.length : after.findIndex((n, pos) => pos > next && same(before[i], n))
    if (j < 0) continue
    if (j === next + 1 && i > prev + 1) {
      const missing = before.slice(prev + 1, i).filter((n) => index.has(groupKey(n)) && !after.some((m) => same(n, m)))
      if (missing.length) insert.set(j, missing)
    }
    prev = i
    next = j
  }
  if (!insert.size) return changes
  let position = 0
  return changes.map((change) => {
    if (change.action !== 'add') return change
    const names = change.names.flatMap((n) => [...(insert.get(position++) ?? []), n])
    if (position === after.length) names.push(...(insert.get(position) ?? []))
    return { ...change, names }
  })
}

/** One recording, two independent bounded queues. Further words replace pending work,
 * never the request already running. All edits are relative to the pre-recording draft. */
export class VoiceCanvas {
  private text = ''
  private answer?: Answer
  private roster: string[] = []
  private title?: string
  private readonly controller = new AbortController()
  private readonly lanes: Record<Pass, Lane> = { preview: { next: 0, failures: 0 }, review: { next: 0, failures: 0 } }
  private finishing = false
  private needsModel = false

  constructor(
    private index: NameIndex,
    private ask: Interpret,
    private display: (changes: Change[]) => void,
    private fixedName?: string,
  ) {}

  update(speech: string, listening: boolean) {
    if (this.controller.signal.aborted || this.finishing) return
    const text = (listening ? speech : keepSpelling(this.text, speech, this.index)).trim()
    if (!listening) this.needsModel = false
    if (text === this.text) return
    const local = spokenEdits(text, this.index)
    // A longer phrase can turn an apparent heading into the first member.
    // Retain a missing title when the provider dropped the original words.
    if (
      !text ||
      (this.title && groupKey(text).includes(groupKey(this.title)) && !local.changes.some((c) => c.action === 'name'))
    )
      this.title = undefined
    this.text = text
    // Once a complete command lands, a reply to an earlier fragment is obsolete
    // even if the next few words are ambiguous again.
    if (local.exact) {
      this.answer = undefined
      for (const lane of Object.values(this.lanes)) lane.request?.abort()
    } else if (this.answer && !prefixOf(this.answer.text, text)) this.answer = undefined
    this.display(this.current(local))
    // Exact commands are already authoritative. Don't send them to either model,
    // even if a previous fragment started a timer or a request is still finishing.
    this.needsModel = listening && !local.exact && !!text && text.length <= 4000 && !filler.test(text)
    if (!this.needsModel) return
    this.schedule('preview')
    this.schedule('review')
  }

  private current(local = spokenEdits(this.text, this.index)) {
    let edits = this.interpretation(local)
    const correcting =
      /\b(?:remove|delete|drop|forget|except|without|instead|actually|no|not|scratch|i meant|take out|undo|redo)\b/i.test(
        this.text,
      ) || edits.some((c) => c.action === 'remove' || c.action === 'undo' || c.action === 'redo')
    if (!correcting) {
      if (edits !== local.changes) {
        const spoken = local.changes.filter((c) => c.action === 'add')
        // A relationship-only review can leave out the entire explicit add command.
        if (spoken.length && !edits.some((c) => c.action === 'add')) edits = [...spoken, ...edits]
        else edits = preserveRoster(additions(spoken), edits, this.index)
      }
      edits = preserveRoster(this.roster, edits, this.index)
    }
    this.roster = correcting ? [] : additions(edits)
    if (this.fixedName || edits.some((c) => c.action === 'undo')) return edits
    // The provider can replace a whole turn. Keep the heading we already drew
    // if the final transcript or a later review only lists members.
    const title = edits.findLast((c) => c.action === 'name')?.names[0]
    if (title) this.title = title
    if (!title && this.title && edits.length) return [{ action: 'name' as const, names: [this.title] }, ...edits]
    return edits
  }

  private interpretation(local: ReturnType<typeof spokenEdits>) {
    const answer = this.answer
    // A partial model answer must never undo an explicit name, an exact list or a clear connection.
    if (!answer || local.exact || (local.understood && answer.pass === 'preview')) return local.changes
    const suffix = this.text.slice(answer.text.length).trim()
    const changes = [...answer.changes, ...(suffix ? spokenEdits(suffix, this.index).changes : [])]
    const title = local.changes.findLast((c) => c.action === 'name')?.names[0]
    const group = this.fixedName ?? title
    // An interpreter can mistake a relationship for a title. Only a naming
    // request may override a draft. The roster has its own naming pass.
    const naming = /\b(?:name|named|rename|title|call|called)\b/i.test(this.text)
    const isGroup = (s: string) =>
      !!group && (groupKey(s) === groupKey(group) || /^(?:the|this|our) (?:team|group)$/i.test(s))
    const edits = changes.filter((c) =>
      c.action === 'name' ? !group && naming : !c.names.some(isGroup) && !(c.target && isGroup(c.target)),
    )
    if (title && !this.fixedName) edits.unshift({ action: 'name', names: [title] })
    if (!edits.some((c) => c.action !== 'name') && local.changes.some((c) => c.action !== 'name')) return local.changes
    // A partial interpretation can omit earlier clauses. Keep completed additions
    // and lines on screen until a review of the whole utterance can correct them.
    if (suffix || answer.pass === 'preview') {
      const size = (plan: Change[], action: Change['action']) =>
        plan.reduce((n, c) => n + (c.action === action ? c.names.length : 0), 0)
      for (const action of ['add', 'hierarchy', 'directional', 'association'] as const) {
        if (size(edits, action) < size(local.changes, action)) return local.changes
      }
    }
    return edits
  }

  private schedule(pass: Pass) {
    const lane = this.lanes[pass]
    if (
      this.finishing ||
      this.controller.signal.aborted ||
      lane.busy ||
      lane.timer !== undefined ||
      !this.needsModel ||
      this.text === lane.last
    )
      return
    const delay = lane.last ? (pass === 'preview' ? 350 : 1200) : pass === 'preview' ? 120 : 1150
    // A sustained stream always reaches this deadline. Limit retries when a provider is offline.
    lane.timer = window.setTimeout(
      () => {
        lane.timer = undefined
        if (this.needsModel && this.text !== lane.last) void this.run(pass)
      },
      Math.max(delay, lane.next - performance.now()),
    )
  }

  private run(pass: Pass) {
    const lane = this.lanes[pass]
    const text = this.text
    lane.last = text
    // Finishing a corrected utterance can supersede an in-flight review.
    lane.request?.abort()
    lane.request = new AbortController()
    const signal = AbortSignal.any([this.controller.signal, lane.request.signal])
    const work = this.ask(text, pass, signal, this.title)
      .then(({ changes, unavailable }) => {
        if (signal.aborted || !prefixOf(text, this.text)) return
        if (unavailable) throw new Error('Model unavailable')
        lane.failures = 0
        if (!changes.length) return
        if (
          this.answer &&
          (this.answer.text.length > text.length || (this.answer.text === text && this.answer.pass === 'review'))
        )
          return
        this.answer = { text, pass, changes }
        this.display(this.current())
      })
      .catch(() => {
        if (!signal.aborted) lane.next = performance.now() + Math.min(30000, 2000 * 2 ** lane.failures++)
      })
      .finally(() => {
        if (lane.busy === work) {
          lane.busy = undefined
          lane.request = undefined
          this.schedule(pass)
        }
      })
    lane.busy = work
    return work
  }

  private stopTimers() {
    for (const lane of Object.values(this.lanes)) {
      if (lane.timer !== undefined) window.clearTimeout(lane.timer)
      lane.timer = undefined
    }
  }

  async finish(speech: string) {
    this.update(speech, false)
    this.finishing = true
    this.stopTimers()
    const local = spokenEdits(this.text, this.index)
    // The dictation service already checked names. Simple commands can settle immediately.
    if (local.exact) return this.current(local)
    if (this.answer?.text === this.text && this.answer.pass === 'review') return this.current(local)
    const review = this.lanes.review
    if (review.last === this.text) await review.busy
    else if (this.text && this.text.length <= 4000) await this.run('review')
    if (this.answer?.text !== this.text && this.lanes.preview.last === this.text) await this.lanes.preview.busy
    return this.current()
  }

  cancel() {
    this.stopTimers()
    this.controller.abort()
  }
}
