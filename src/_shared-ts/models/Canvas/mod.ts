import { z } from 'zod'

// A ref uses notebook link spelling. An unresolved name is still a valid point on the diagram.
export const CanvasRefSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(
    (value) => !/^(?:people(?:-old)?\/|.*\.md$)|[\r\n]/i.test(value),
    'Use a name or notebook link instead of a filename.',
  )
const coordinate = z.number().finite().min(-1_000_000).max(1_000_000)
export const ConnectionSchema = z.strictObject({
  from: CanvasRefSchema,
  to: CanvasRefSchema,
  type: z.enum(['association', 'hierarchy', 'directional']).default('association'),
  label: z.string().trim().min(1).max(300).optional(),
})
export type Connection = z.infer<typeof ConnectionSchema>
export const CanvasSchema = z.strictObject({
  connections: z.array(ConnectionSchema).max(5000).default([]),
  positions: z
    .array(z.strictObject({ node: CanvasRefSchema, x: coordinate, y: coordinate }))
    .max(2000)
    .default([]),
})
export type Canvas = z.infer<typeof CanvasSchema>
export const emptyCanvas = (): Canvas => ({ connections: [], positions: [] })
export const refKey = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()

/** A host can supply additional cards (e.g. a group's roster). No second list to keep in sync. */
export function canvasRefs(canvas: Canvas): string[] {
  const refs = new Map<string, string>()
  for (const name of [...canvas.connections.flatMap((c) => [c.from, c.to]), ...canvas.positions.map((p) => p.node)]) {
    const key = refKey(name)
    if (!refs.has(key)) refs.set(key, name)
  }
  return [...refs.values()]
}

/** Read links from any Markdown document independently of its rel field. */
export function canvasLinks(raw: unknown): string[] {
  if (!raw) return []
  const parsed = CanvasSchema.safeParse(raw)
  return parsed.success ? canvasRefs(parsed.data) : []
}

export function mapCanvas(canvas: Canvas, resolve: (name: string) => string): Canvas {
  return {
    connections: canvas.connections.map((c) => ({ ...c, from: resolve(c.from), to: resolve(c.to) })),
    positions: canvas.positions.map((p) => ({ ...p, node: resolve(p.node) })),
  }
}

/** A card belongs below its deepest parent. Visit a shared descendant once,
 * after every incoming hierarchy edge. Unvisited cards imply a cycle. */
export function hierarchyLevels(connections: Connection[]) {
  const incoming = new Map<string, number>()
  const children = new Map<string, string[]>()
  for (const { from, to, type } of connections) {
    if (type !== 'hierarchy') continue
    if (!incoming.has(from)) incoming.set(from, 0)
    incoming.set(to, (incoming.get(to) ?? 0) + 1)
    const list = children.get(from) ?? []
    list.push(to)
    children.set(from, list)
  }
  const ready = [...incoming.keys()].filter((id) => !incoming.get(id))
  const levels = new Map(ready.map((id) => [id, 0]))
  for (const parent of ready) {
    for (const child of children.get(parent) ?? []) {
      levels.set(child, Math.max(levels.get(child) ?? 0, levels.get(parent)! + 1))
      incoming.set(child, incoming.get(child)! - 1)
      if (!incoming.get(child)) ready.push(child)
    }
  }
  return ready.length === incoming.size ? levels : undefined
}

/** Only hierarchy edges (parent → child) constrain layout. Labels are free text. */
export function canvasIssue(canvas: Canvas): string | undefined {
  const seen = new Set<string>()
  const normalized = mapCanvas(canvas, refKey)
  for (const { from, to, type } of normalized.connections) {
    if (from === to) return 'Choose two different cards for a connection.'
    const key = JSON.stringify(type === 'association' && from > to ? [to, type, from] : [from, type, to])
    if (seen.has(key)) return 'This connection already exists.'
    seen.add(key)
  }
  if (!hierarchyLevels(normalized.connections)) return 'This hierarchy would create a loop. Choose a different parent.'
  if (new Set(normalized.positions.map((p) => p.node)).size !== canvas.positions.length)
    return 'A card cannot have two positions on this canvas.'
}
