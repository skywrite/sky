import type { Change } from '../../../../service/handler/people/groupAssistant.ts'
import type { GroupChoice, GroupNamesRequest } from '../../../../service/handler/people/groupNames.ts'
import { peopleApi } from '../peopleApi.ts'
import { membersOf, plan, type NameIndex, type Plan, type Timeline } from './draft.ts'

function context(preview: Plan, voice: boolean): GroupNamesRequest | undefined {
  const roster = membersOf(preview.state.current).filter((p) => !p.create)
  const memberIds = new Set(roster.map((p) => p.id))
  const mentions = [...preview.candidates].slice(0, 10).map(([name, people]) => {
    const ids = people.slice(0, 100).map((p) => p.id)
    // A strong provisional match can help resolve *other* names in the same breath.
    const likely = ids.filter((id) => memberIds.has(id))
    return { name, ids, ...(likely.length === 1 && { likelyId: likely[0] }) }
  })
  if (!mentions.length) return
  // A provisional winner must not count as independent evidence of group membership.
  const uncertain = new Set([...preview.candidates.values()].flatMap((people) => people.map((p) => p.id)))
  const confirmed = roster.filter((p) => !uncertain.has(p.id)).slice(0, 40)
  return {
    group: preview.state.current.name,
    members: confirmed.map((p) => p.name),
    memberIds: confirmed.map((p) => p.id),
    mentions,
    voice,
  }
}

/** One typed command or recording. Reuse decisions across words while the roster and questions stay the same. */
export function nameChoices(state: Timeline, index: NameIndex, fixedName?: string, display?: (draft: Plan) => void) {
  let active:
    | {
        key: string
        group: string
        controller: AbortController
        answer: Promise<Map<string, string>>
        choices?: Map<string, string>
      }
    | undefined
  let latest: Change[] | undefined
  function cancel() {
    active?.controller.abort()
    active = undefined
  }
  function match(changes: Change[]) {
    latest = changes
    const preview = plan(state, changes, index, { fixedName, live: true })
    const input = context(preview, index.voice)
    if (!input) {
      cancel()
      display?.(preview)
      return
    }
    const key = JSON.stringify(input)
    if (active?.key !== key) {
      // Keep a reviewed name stable while later members add context to the same group.
      const previous = active?.group === input.group ? active.choices : undefined
      cancel()
      const controller = new AbortController()
      const answer = peopleApi<GroupChoice[]>(
        '/group/resolve',
        input,
        AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
      )
        .then(
          (result) =>
            new Map(
              result.filter((c) => preview.candidates.get(c.key)?.some((p) => p.id === c.id)).map((c) => [c.key, c.id]),
            ),
        )
        .catch(() => new Map<string, string>())
      const request = (active = { key, group: input.group, controller, answer, choices: previous })
      void answer.then((choices) => {
        if (active !== request) return
        active.choices = choices
        if (latest && (choices.size || previous?.size))
          display?.(plan(state, latest, index, { fixedName, live: true, choices }))
      })
    }
    const choices = active.choices
    display?.(choices?.size ? plan(state, changes, index, { fixedName, live: true, choices }) : preview)
    return active.answer
  }
  return { match, cancel }
}
