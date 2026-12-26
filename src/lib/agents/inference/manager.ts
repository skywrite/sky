import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { AGENTS_FOLDER } from '#shared/config/roots.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { AgentsHost } from '../host.ts'
import { findSmolvm, type Roots } from '../runtime.ts'
import type { connect } from './channel.ts'
import type { Reserve } from './policy.ts'

export const Access = z.strictObject({
  enabled: z.boolean(),
  openRouterMaxPrice: z.number().min(0).max(1000).optional(),
  dailyRequests: z.number().int().min(1).max(10000).optional(),
  dailyImages: z.number().int().min(0).max(100).optional(),
})
const defaults: z.infer<typeof Access> = { enabled: false }
const usage = z.strictObject({
  day: z.string(),
  requests: z.number().int().nonnegative(),
  images: z.number().int().nonnegative(),
  models: z.record(z.string(), z.number().int().nonnegative()),
})

/** Charge before dispatch. Concurrent calls, retries and service restarts all see the same limits. */
export function ledger(dir: string, today = () => PlainDate.today().ymd) {
  const file = join(dir, 'inference.json')
  const totals = join(dir, 'inference-usage.json')
  const access = async () => Access.parse((await readJson(file)) ?? defaults)
  async function counts() {
    const current = await readJson(totals)
    const day = today()
    const saved = current ? usage.parse(current) : null
    return saved?.day === day ? saved : usage.parse({ day, requests: 0, images: 0, models: {} })
  }
  const reserve: Reserve = (provider, model, image, tokenCheck = false) =>
    withProcessLock(file + '.lock', async () => {
      const settings = await access()
      if (!settings.enabled) return { denied: 'off' }
      if (tokenCheck !== true) {
        const entry = await counts()
        if (settings.dailyRequests !== undefined && entry.requests >= settings.dailyRequests) {
          return { denied: 'daily-requests', limit: settings.dailyRequests }
        }
        if (image && settings.dailyImages !== undefined && entry.images >= settings.dailyImages) {
          return { denied: 'daily-images', limit: settings.dailyImages }
        }
        if (tokenCheck === 'probe') return true
        entry.requests++
        if (image) entry.images++
        const name = provider + '/' + model
        entry.models[name] = (entry.models[name] ?? 0) + 1
        await writeJson(totals, entry)
      }
      return provider === 'openrouter' && settings.openRouterMaxPrice !== undefined
        ? { maxPrice: settings.openRouterMaxPrice }
        : true
    })
  const save = (settings: z.infer<typeof Access>) =>
    withProcessLock(file + '.lock', () => writeJson(file, Access.parse(settings)))
  return { reserve, access, counts, save }
}

type Config = { DIR_SKY_LOCAL: string; agentRoots: (key: string) => Roots }
export function createAgentInference(host: AgentsHost, config: Config, hold: () => () => void) {
  const directory = join(config.DIR_SKY_LOCAL, AGENTS_FOLDER)
  const channels = new Map<string, Awaited<ReturnType<typeof connect>>>()
  const connecting = new Map<string, Promise<void>>()
  let stopped = false
  async function open(key: string) {
    try {
      const { registration, usage } = await host.withAgent(key, async ({ registration }) => ({
        registration,
        usage: ledger(config.agentRoots(key).DIR_SKY_LOCAL),
      }))
      if (!(await usage.access()).enabled) {
        channels.get(key)?.stop()
        return
      }
      if (channels.has(key)) return
      // Recheck the registered SmolVM, including the two permitted folders, on every connection.
      await host.assignmentPort(key)
      const binary = await findSmolvm()
      if (!binary || stopped) return
      const { connect } = await import('./channel.ts')
      await host.withAgent(key, async (record) => {
        if (record.registration !== registration || stopped || !(await usage.access()).enabled) return
        const reserve: Reserve = (...args) =>
          host.withAgent(key, async (current) =>
            current.registration === registration ? usage.reserve(...args) : false,
          )
        const channel = await connect(binary, config.agentRoots(key), reserve, () => channels.delete(key), hold)
        channels.set(key, channel)
        if (stopped) channel.stop()
      })
    } catch {
      // The VM may be stopped, starting or mid-upgrade. Retry when it is ready.
      channels.get(key)?.stop()
    }
  }
  function reconcile(key: string) {
    if (stopped) return
    const pending = connecting.get(key)
    if (pending) return pending
    const connection = open(key).finally(() => connecting.delete(key))
    connecting.set(key, connection)
    return connection
  }
  async function scan() {
    if (stopped) return
    if (host.identity()) {
      for (const channel of channels.values()) channel.stop()
      return
    }
    const registered = (await readdir(directory, { withFileTypes: true }).catch(() => [])).filter(
      (entry) => entry.isDirectory() && !entry.name.startsWith('.'),
    )
    for (const [key, channel] of channels) if (!registered.some((e) => e.name === key)) channel.stop()
    for (const entry of registered) void reconcile(entry.name)
  }
  return {
    disconnect(key: string) {
      channels.get(key)?.stop()
    },
    // The first chat may open before the next scan. Start connecting on read and
    // wait briefly for the guest socket on send, only for an authorized channel.
    async prepareChat(key: string, sending: boolean) {
      if (channels.get(key)?.ready()) return
      const pending = reconcile(key)
      if (!sending) return
      await pending
      for (let i = 0; i < 100 && channels.has(key) && !channels.get(key)?.ready(); i++) await delay(25)
    },
    async settings(key: string, update?: z.infer<typeof Access>) {
      const usage = await host.withAgent(key, async () => {
        const usage = ledger(config.agentRoots(key).DIR_SKY_LOCAL)
        if (update) await usage.save(update)
        if (update && !update.enabled) channels.get(key)?.stop()
        return usage
      })
      if (update?.enabled) await reconcile(key)
      return { ...(await usage.access()), usage: await usage.counts(), connected: channels.get(key)?.ready() ?? false }
    },
    start() {
      void scan()
      const interval = setInterval(() => void scan(), 10000)
      interval.unref()
      return () => {
        stopped = true
        clearInterval(interval)
        for (const channel of channels.values()) channel.stop()
      }
    },
  }
}
export type AgentInference = ReturnType<typeof createAgentInference>
export type InferenceSettings = Awaited<ReturnType<AgentInference['settings']>>
