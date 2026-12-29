import { join } from 'node:path'
import { z } from 'zod'
import type { AgentsHost } from '#lib/agents/host.ts'
import { atomicWrite, hash, readOptional, withLock } from '#lib/outbox/files.ts'
import { AppDecision, decisionText, type ChoiceState } from '#lib/views/decisions.ts'
import { chatRequest } from '../agents/bridge.ts'

const journal = z.strictObject({ events: z.array(AppDecision), delivered: z.number().int().nonnegative() })
type Journal = z.infer<typeof journal>
type Target = { key: string; registration: string; slug: string; workId: string }
function snapshot({ events, delivered }: Journal): ChoiceState {
  const active = new Map<string, AppDecision>()
  for (const event of events) {
    active.delete(event.id)
    if (event.value !== null) active.set(event.id, event)
  }
  const last = [...active.values()].at(-1)
  return {
    choices: Object.fromEntries([...active].map(([id, item]) => [id, item.value!])),
    pending: events.length - delivered,
    ...(last && { last: { id: last.id, title: last.title } }),
  }
}

// Save on the owner's machine before contacting a possibly offline VM. Retries keep the same delivery ID.
// New choices can be recorded while an earlier receipt is in flight.
export function appChoices(dir: string, host: AgentsHost) {
  const flights = new Map<string, Promise<void>>()
  function forApp(target: Target) {
    const { key, registration, slug, workId } = target
    const file = join(dir, hash(JSON.stringify([key, registration, slug, workId])) + '.json')
    async function read(): Promise<Journal> {
      const raw = await readOptional(file)
      return raw ? journal.parse(JSON.parse(raw)) : { events: [], delivered: 0 }
    }
    const write = (data: Journal) => atomicWrite(file, JSON.stringify(data), { sync: true })
    async function record(choice: AppDecision) {
      return withLock(file + '.lock', async () => {
        const data = await read()
        const prior = data.events.find((e) => e.requestId === choice.requestId)
        if (prior && (prior.revision !== choice.revision || decisionText(prior) !== decisionText(choice)))
          throw new Error('That request ID already belongs to another choice.')
        if (!prior && (snapshot(data).choices[choice.id] ?? null) !== choice.value) {
          data.events.push(choice)
          await write(data)
        }
        return snapshot(data)
      })
    }
    async function send() {
      for (;;) {
        const data = await read()
        const next = data.events[data.delivered]
        if (!next) return
        const { revision, requestId, id, title, value } = next
        const item = { id, title, value }
        const text = decisionText(item)
        const receipt = await chatRequest(
          host,
          key,
          { requestId, text, app: { slug, revision, item, workId } },
          undefined,
          undefined,
          registration,
        )
        if (!receipt.turns.some((turn) => turn.requestId === requestId && turn.workId === workId && turn.text === text))
          throw new Error('No matching receipt.')
        await withLock(file + '.lock', async () => {
          const current = await read()
          if (current.events[current.delivered]?.requestId === requestId) {
            current.delivered++
            await write(current)
          }
        })
      }
    }
    async function state(deliver = false): Promise<ChoiceState> {
      const data = await read()
      if (!deliver || data.delivered >= data.events.length) return snapshot(data)
      const flight = flights.get(file) ?? send().finally(() => flights.delete(file))
      flights.set(file, flight)
      try {
        await flight
        return snapshot(await read())
      } catch {
        return {
          ...snapshot(await read()),
          error: 'Saved here. Delivery is pending. Check the agent and the current app before retrying.',
        }
      }
    }
    return { record, state }
  }
  return forApp
}
