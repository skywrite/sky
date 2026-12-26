import { policy } from '#lib/agents/broker/state.ts'
import type { AgentsHost } from '#lib/agents/host.ts'
import type { Binding } from '#lib/agents/software/connection.ts'
import { collectReview, contextRounds, reviewMessage } from './discussion.ts'
import { proposalStore } from './owner.ts'

/** Only the broker for the original VM can collect the one outstanding message.
 * Registration and the store location come from the owner, never from the request. */
export async function collectMessage(host: AgentsHost, binding: Binding, input: unknown) {
  const parsed = collectReview.safeParse(input)
  if (!parsed.success) return null
  const { version, id } = parsed.data
  const {
    key,
    registration,
    roots: { DIR_SKY_LOCAL: local },
  } = binding
  return host
    .withAgent(key, async (agent) => {
      if (agent.registration !== registration || (await policy(local, registration)).settings.paused) return null
      const entry = (await proposalStore(local, registration).entries()).find((item) => item.version === version)
      const thread = entry?.discussion
      const pending = thread?.rounds.at(-1)
      if (
        !entry?.launch ||
        !thread ||
        entry.decision ||
        thread.final ||
        !pending ||
        pending.answer ||
        pending.id !== id
      )
        return null
      const history = thread.rounds
        .slice(-contextRounds - 1, -1)
        .flatMap((r) => (r.answer ? [{ reviewer: r.message, agent: r.answer.text }] : []))
      return reviewMessage.parse({
        version,
        id,
        against: pending.against,
        kind: pending.kind,
        message: pending.message,
        history,
      })
    })
    .catch(() => null)
}
