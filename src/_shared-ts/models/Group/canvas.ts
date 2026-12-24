import { z } from 'zod'
import { refKey, CanvasSchema, canvasIssue, type Canvas, type Connection } from '#shared/models/Canvas/mod.ts'

// Early group files referenced profile paths. Convert in memory and only write the new form on explicit save.
const legacy = z.strictObject({
  connections: z
    .array(z.strictObject({ from: z.string(), to: z.string(), kind: z.enum(['reports-to', 'works-with', 'mentors']) }))
    .max(5000)
    .default([]),
  positions: z
    .array(z.strictObject({ person: z.string(), x: z.number(), y: z.number() }))
    .max(2000)
    .default([]),
})

export function groupCanvas(
  raw: unknown,
  nameForPath: (path: string) => string | undefined,
): { canvas?: Canvas; legacy?: boolean; issue?: string } {
  let result = CanvasSchema.safeParse(raw ?? {})
  const migrate = !result.success
  if (migrate) {
    const old = legacy.safeParse(raw)
    if (old.success) {
      const connections: Connection[] = []
      for (const edge of old.data.connections) {
        const from = nameForPath(edge.from)
        const to = nameForPath(edge.to)
        if (!from || !to)
          return {
            issue: 'A saved connection refers to a missing or ambiguous profile. Replace its paths with unique names.',
          }
        if (edge.kind === 'reports-to') connections.push({ from: to, to: from, type: 'hierarchy', label: 'Manages' })
        else if (edge.kind === 'mentors') connections.push({ from, to, type: 'directional', label: 'Mentors' })
        else connections.push({ from, to, type: 'association', label: 'Works with' })
      }
      result = CanvasSchema.safeParse({
        connections,
        positions: old.data.positions.map(({ person, x, y }) => ({ node: nameForPath(person), x, y })),
      })
    }
  }
  if (!result.success)
    return { issue: 'Check the canvas fields. Use names or notebook links for connections and positions.' }
  const issue = canvasIssue(result.data)
  return issue ? { issue } : { canvas: result.data, legacy: migrate }
}

// Use a unique alias for namesakes. Never fall back to writing an ID into the notebook.
export function profileRefs(people: ReadonlyArray<{ id: string; name: string; aliases: string[] }>) {
  const owners = new Map<string, string | null>()
  for (const p of people)
    for (const name of [p.name, ...p.aliases]) {
      const key = refKey(name)
      if (key) owners.set(key, owners.has(key) && owners.get(key) !== p.id ? null : p.id)
    }
  return {
    resolve: (name: string) => owners.get(refKey(name)),
    nameFor: (p: { id: string; name: string; aliases: string[] }) =>
      [p.name, ...p.aliases].find((name) => owners.get(refKey(name)) === p.id),
  }
}
