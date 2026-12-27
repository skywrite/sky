import * as path from 'node:path'
import { z } from 'zod'
import { missing, readJson, writeJson } from '#lib/jobs/files.ts'
import { hash, withLock } from '#lib/outbox/files.ts'
import { instantNow } from '#universal/dates/nbdt/mod.ts'

const LEDGER_VERSION = 1
const MAX_DELIVERED_ITEMS = 200

export const DeliveredItemSchema = z
  .object({
    /** Stable normalized key for avoiding repeat deliveries across runs. */
    key: z.string().trim().min(1).max(200),
    title: z.string().trim().min(1).max(240),
    summary: z.string().trim().max(1000).default(''),
    sources: z.array(z.string().trim().min(1).max(300)).max(50).default([]),
    outputPath: z.string().trim().max(400).optional(),
    deliveredAt: z.string().trim().min(1).max(80),
    target: z.string().trim().max(200).optional(),
  })
  .strict()

export type DeliveredItem = z.infer<typeof DeliveredItemSchema>

const LedgerFileSchema = z
  .object({
    version: z.literal(LEDGER_VERSION),
    automation: z.string().min(1),
    items: z.array(DeliveredItemSchema),
  })
  .strict()

export interface AutomationDeliveryLedger {
  /** Read previously delivered items, newest first. Safe during trials (read-only). */
  list: (automationName: string) => Promise<DeliveredItem[]>
  /** Check whether a key was already delivered for this automation. */
  hasKey: (automationName: string, key: string) => Promise<boolean>
  /** Append newly delivered items atomically under a per-automation lock. Never called during trials. */
  record: (
    automationName: string,
    items: readonly (Omit<DeliveredItem, 'deliveredAt'> & { deliveredAt?: string })[],
  ) => Promise<DeliveredItem[]>
}

export function normalizeDeliveryKey(key: string): string {
  return key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

/**
 * Durable record of previously delivered results per automation, stored outside
 * the notebook under `stateDir/automation-deliveries/`.
 * Trials may read this ledger to match live dedup behavior, but must never write to it.
 */
export function createAutomationDeliveryLedger(stateDir: string): AutomationDeliveryLedger {
  const root = path.join(stateDir, 'automation-deliveries')
  const fileId = (name: string) =>
    /^[a-z0-9][a-z0-9-]*$/.test(name) ? name : `auto-${hash(`delivery:${name}`).slice(0, 16)}`
  const fileFor = (name: string) => path.join(root, `${fileId(name)}.json`)
  const locked = <T>(name: string, run: () => Promise<T>) =>
    withLock(path.join(stateDir, `automation-delivery-${hash(`delivery:${name}`)}.lock`), run)

  const readItems = async (name: string): Promise<DeliveredItem[]> => {
    try {
      const raw = await readJson(fileFor(name))
      if (raw === null) return []
      return LedgerFileSchema.parse(raw).items
    } catch (err) {
      if (missing(err)) return []
      throw err
    }
  }

  return {
    list: readItems,

    hasKey: async (name, key) => {
      const target = normalizeDeliveryKey(key)
      if (!target) return false
      const items = await readItems(name)
      return items.some((entry) => normalizeDeliveryKey(entry.key) === target)
    },

    record: async (name, incoming) => {
      if (!incoming.length) return readItems(name)
      return locked(name, async () => {
        const existing = await readItems(name)
        const now = instantNow()
        const seen = new Set(existing.map((entry) => normalizeDeliveryKey(entry.key)))
        const added: DeliveredItem[] = []
        for (const item of incoming) {
          const normalized = normalizeDeliveryKey(item.key)
          if (!normalized || seen.has(normalized)) continue
          seen.add(normalized)
          added.push(
            DeliveredItemSchema.parse({
              ...item,
              key: normalized,
              deliveredAt: item.deliveredAt ?? now,
            }),
          )
        }
        const next = [...added, ...existing].slice(0, MAX_DELIVERED_ITEMS)
        if (added.length > 0) {
          await writeJson(fileFor(name), {
            version: LEDGER_VERSION,
            automation: name,
            items: next,
          })
        }
        return next
      })
    },
  }
}
