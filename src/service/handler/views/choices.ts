import { join } from 'node:path'
import { z } from 'zod'
import type { AgentsHost } from '#lib/agents/host.ts'
import { atomicWrite, hash, readOptional, withLock } from '#lib/outbox/files.ts'
import { AppDecision, decisionText } from '#lib/views/decisions.ts'
import { chatRequest } from '../agents/bridge.ts'

const journal = z.strictObject({ events: z.array(AppDecision), delivered: z.number().int().nonnegative() })
type Journal = z.infer<typeof journal>
type Target = { key: string; registration: string; slug: string; workId: string }
// Drain previously accepted offline receipts on upgrade. There is deliberately no writer for new choices.
export function drainLegacyChoices(dir: string, host: AgentsHost) {
  const flights = new Map<string, Promise<void>>()
  function forApp(target: Target) {
    const { key, registration, slug, workId } = target
    const file = join(dir, hash(JSON.stringify([key, registration, slug, workId])) + '.json')
    async function read(): Promise<Journal> {
      const raw = await readOptional(file)
      return raw ? journal.parse(JSON.parse(raw)) : { events: [], delivered: 0 }
    }
    const write = (data: Journal) => atomicWrite(file, JSON.stringify(data), { sync: true })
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
    const flight = flights.get(file) ?? send().finally(() => flights.delete(file))
    flights.set(file, flight)
    return flight
  }
  return forApp
}
