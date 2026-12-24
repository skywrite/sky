import { hierarchyLevels, type Connection } from '#shared/models/Canvas/mod.ts'
import type { Point } from '../../lib/canvas/camera.ts'
import type { Draft } from './draft.ts'

export const W = 224
export const H = 88
const gap = 26
const row = 158
export type Positions = Record<string, Point>

function incoming(connections: Connection[]) {
  const parents = new Map<string, Connection[]>()
  for (const link of connections) {
    if (link.type !== 'hierarchy') continue
    const list = parents.get(link.to) ?? []
    list.push(link)
    parents.set(link.to, list)
  }
  return parents
}

// The ordinary tree layout reserves space recursively. With shared children
// that would reserve and place an entire subtree once per incoming edge.
function layered(draft: Draft, compact: boolean, positions: Positions, colors: Record<string, string>) {
  const levels = hierarchyLevels(draft.connections)!
  const rows = new Map<number, string[]>()
  const parents = incoming(draft.connections)
  for (const p of draft.cards.toSorted((a, b) => a.name.localeCompare(b.name))) {
    const level = levels.get(p.id) ?? Infinity
    const list = rows.get(level) ?? []
    list.push(p.id)
    rows.set(level, list)
  }
  const center = (id: string) => {
    const above = parents.get(id) ?? []
    return above.reduce((sum, p) => sum + positions[p.from].x, 0) / (above.length || 1)
  }
  let y = 0
  for (const [level, ids] of [...rows].sort(([a], [b]) => a - b)) {
    ids.sort((a, b) => center(a) - center(b))
    const columns = compact ? 2 : Math.max(4, Math.ceil(Math.sqrt(ids.length)))
    for (let start = 0; start < ids.length; start += columns) {
      const line = ids.slice(start, start + columns)
      const stride = W + (level === 0 ? 48 : gap)
      line.forEach((id, i) => {
        positions[id] = { x: (i - (line.length - 1) / 2) * stride - W / 2, y }
        colors[id] = level === 0 ? 'violet' : ['blue', 'mint', 'orange', 'violet'][(start + i) % 4]
      })
      y += row
    }
  }
}

/** Join adjacent parents at their facing edges. Children in the same row
 * share a rail. On phones the stem continues between the two columns. */
export function sharedBranches(connections: Connection[], positions: Positions) {
  const paths = new Map<Connection, string>()
  const parents = incoming(connections)
  const joined = new Set<string>()
  for (const [child, links] of parents) {
    if (links.length !== 2 || links.some((link) => link.label)) continue
    const [a, b] = links.map((link) => positions[link.from]).sort((p, q) => p.x - q.x)
    const point = positions[child]
    if (a.y !== b.y || b.x - a.x < W + 12 || b.x - a.x > W + 100 || point.y < a.y + H + 30) continue
    const x = (a.x + W + b.x) / 2
    const y = a.y + H / 2
    const bar = point.y - Math.min((row - H) / 2, (point.y - a.y - H) / 2)
    const end = point.x + W / 2
    const radius = Math.min(12, Math.abs(x - end) / 2) * Math.sign(end - x)
    for (const link of links) {
      joined.add(link.from)
      const start = positions[link.from] === a ? a.x + W : b.x
      paths.set(
        link,
        `M${start} ${y} H${x} V${bar} H${end - radius} Q${end} ${bar} ${end} ${bar + Math.abs(radius)} V${point.y}`,
      )
    }
  }
  // A link to just one parent must not land on the rail shared by both.
  const separate = (link: Connection) =>
    !paths.has(link) && (joined.has(link.from) || (parents.get(link.to)?.length ?? 0) > 1)
  return { paths, separate }
}

/** Only hierarchy connections affect placement. Disconnected cards have equal standing. */
export function layout(draft: Draft, compact: boolean) {
  const positions: Positions = {}
  const colors: Record<string, string> = {}
  const children = new Map<string, string[]>()
  const descendants = new Set<string>()
  let shared = false
  for (const link of draft.connections) {
    if (link.type !== 'hierarchy') continue
    const list = children.get(link.from) ?? []
    list.push(link.to)
    children.set(link.from, list)
    if (descendants.has(link.to)) shared = true
    descendants.add(link.to)
  }
  // The notebook roster is derived from profiles. Use its stable order even before saving.
  const roots = draft.cards
    .filter((p) => !descendants.has(p.id))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((p) => p.id)
  const palette = ['blue', 'mint', 'orange', 'violet']
  function paint(id: string, color: string) {
    colors[id] = color
    children.get(id)?.forEach((child) => paint(child, color))
  }
  if (!shared)
    roots.forEach((id, i) => {
      if (!children.has(id)) colors[id] = palette[i % palette.length]
      else {
        colors[id] = 'violet'
        children.get(id)?.forEach((child, j) => paint(child, palette[j % palette.length]))
      }
    })
  // A wide tree would reduce names on a phone to a few pixels. Stack descendants within two columns.
  if (shared) {
    layered(draft, compact, positions, colors)
  } else if (compact) {
    const single = roots.length === 1
    const heads = single ? (children.get(roots[0]) ?? []) : roots
    if (single) positions[roots[0]] = { x: -W / 2, y: 0 }
    let y = single ? 148 : 0
    for (let i = 0; i < heads.length; i += 2) {
      let end = y
      for (const [j, id] of heads.slice(i, i + 2).entries()) {
        const x = heads.length === 1 ? -W / 2 : j ? gap / 2 : -W - gap / 2
        let top = y
        function stack(person: string, depth: number) {
          positions[person] = { x: x + Math.min(depth, 2) * 10, y: top }
          for (const child of children.get(person) ?? []) {
            top += 116
            stack(child, depth + 1)
          }
        }
        stack(id, 0)
        end = Math.max(end, top)
      }
      y = end + 142
    }
  } else {
    const widths = new Map<string, number>()
    function measure(id: string): number {
      const width = Math.max(
        W,
        (children.get(id) ?? []).reduce((n, child) => n + measure(child) + gap, -gap),
      )
      widths.set(id, width)
      return width
    }
    let bottom = 0
    function place(id: string, x: number, y: number) {
      positions[id] = { x: x + (widths.get(id)! - W) / 2, y }
      bottom = Math.max(y, bottom)
      for (const child of children.get(id) ?? []) {
        place(child, x, y + row)
        x += widths.get(child)! + gap
      }
    }
    let y = 0,
      span = 0
    let line: string[] = []
    function flush() {
      let left = -(span - gap) / 2
      for (const id of line) {
        place(id, left, y)
        left += widths.get(id)! + gap
      }
      line = []
      span = 0
      y = bottom + row
    }
    for (const id of roots) {
      const width = measure(id)
      if (line.length && (span + width > 1030 || line.length === (roots.length <= 6 ? 3 : 4))) flush()
      span += width + gap
      line.push(id)
    }
    flush()
  }
  // A saved standalone card has a position even before anyone drags it. Keep auto-placed cards
  // visible when the roster changes and its old position becomes another card's natural spot.
  if (draft.positions.length) {
    const pinned = new Set(draft.positions.map((p) => p.node))
    const occupied: Point[] = []
    for (const { node, x, y } of draft.positions) {
      positions[node] = { x, y }
      occupied.push(positions[node])
    }
    for (const [id, point] of Object.entries(positions)) {
      if (pinned.has(id)) continue
      while (occupied.some((p) => Math.abs(p.x - point.x) < W && Math.abs(p.y - point.y) < H)) point.y += row
      occupied.push(point)
    }
  }
  return { positions, colors }
}

export function bounds(positions: Positions) {
  const points = Object.values(positions)
  if (!points.length) return null
  const x = Math.min(...points.map((p) => p.x)),
    y = Math.min(...points.map((p) => p.y))
  return {
    x,
    y,
    width: Math.max(...points.map((p) => p.x)) + W - x,
    height: Math.max(...points.map((p) => p.y)) + H - y,
  }
}
