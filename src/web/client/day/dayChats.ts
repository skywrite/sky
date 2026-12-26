import { lastActive, newestFirst, type Recency, wallClock } from '../chat/lastActive.ts'
import type { DayData, ThreadSummary } from './day.tsx'

export interface DayChatRow {
  key: string
  title: string
  time: string
  /** Complete exchanges added by this chat, excluding inherited messages. */
  turns: number
  state: ThreadSummary['state'] | null
  /** The notebook document, also retained while its conversation is live. */
  path: string | null
  /** Where to continue the conversation; independent of opening its document. */
  target: { kind: 'saved'; path: string } | { kind: 'live'; id: string }
  parent: { title: string; turn: number } | null
  depth: number
  started: string | null
}

interface ChatNode extends Omit<DayChatRow, 'parent' | 'depth'> {
  parent: { chat: string; turn: number; id?: string | null; title?: string | null } | null
  /** A saved chat has its time on this day; a live one its last message on any day. */
  recency: Recency
}

function fileTitle(file: string): string {
  return (file.split('/').at(-1) ?? file)
    .replace(/\.md$/, '')
    .replace(/^\d{2}-\d{2}_/, '')
    .replace(/[-_]/g, ' ')
}

/** One tree for the day column and the rail, with a live continuation replacing its saved row. */
export function dayChatRows(
  ymd: string,
  chats: DayData['chats'],
  threads: ThreadSummary[],
  today = false,
): DayChatRow[] {
  const savedPaths = new Set(chats.map((chat) => chat.path))
  const live = threads.filter(
    (thread) =>
      !thread.id.startsWith('day-') &&
      (today || thread.day === ymd || thread.activity?.[ymd] || (thread.saved && savedPaths.has(thread.saved))),
  )
  const continued = new Set(live.map((thread) => thread.saved))
  const nodes: ChatNode[] = [
    ...chats
      .filter((chat) => !continued.has(chat.path))
      .map(
        (chat): ChatNode => ({
          key: `saved:${chat.path}`,
          title: chat.summary || fileTitle(chat.path),
          time: chat.time,
          turns: chat.exchanges,
          state: null,
          target: { kind: 'saved', path: chat.path },
          path: chat.path,
          parent: chat.parent,
          started: chat.started ?? null,
          recency: { active: wallClock(ymd, chat.time), rank: live.length },
        }),
      ),
    ...live.map(
      (thread, rank): ChatNode => ({
        key: `live:${thread.id}`,
        title: thread.title ?? (thread.parent ? 'New branch' : 'New chat'),
        time: thread.activity?.[ymd]?.when ?? (thread.day === ymd ? thread.when : '') ?? '',
        turns:
          thread.activity?.[ymd]?.turns ??
          (thread.activity ? 0 : Math.floor(Math.max(0, thread.turns - thread.inherited) / 2)),
        state: thread.state,
        target: { kind: 'live', id: thread.id },
        path: thread.saved,
        parent: thread.parent,
        started: thread.day,
        recency: { active: lastActive(thread), rank },
      }),
    ),
  ]
  const byPath = new Map(nodes.filter((node) => node.path).map((node) => [node.path!, node]))
  const byId = new Map(
    nodes.filter((node) => node.target.kind === 'live').map((node) => [node.key.slice('live:'.length), node]),
  )
  const parentOf = (node: ChatNode) =>
    node.parent ? (byId.get(node.parent.id ?? '') ?? byPath.get(node.parent.chat)) : undefined
  const children = new Map<string, ChatNode[]>()
  for (const node of nodes) {
    const parent = parentOf(node)
    if (!parent) continue
    const siblings = children.get(parent.key) ?? []
    siblings.push(node)
    children.set(parent.key, siblings)
  }
  // The most recently used chat first. Today carries chats last used on other days, so the date counts too.
  const newest = newestFirst<ChatNode>(
    (node) => node.recency,
    (node) => children.get(node.key) ?? [],
  )
  const byRecency = (a: ChatNode, b: ChatNode) => newest(a, b) || a.key.localeCompare(b.key)
  for (const siblings of children.values()) {
    siblings.sort((a, b) => (a.parent?.turn ?? 0) - (b.parent?.turn ?? 0) || byRecency(a, b))
  }

  const rows: DayChatRow[] = []
  const seen = new Set<string>()
  const visit = (node: ChatNode, depth: number) => {
    if (seen.has(node.key)) return
    seen.add(node.key)
    rows.push({
      key: node.key,
      title: node.title,
      time: node.time,
      turns: node.turns,
      state: node.state,
      path: node.path,
      target: node.target,
      parent: node.parent
        ? {
            title: parentOf(node)?.title ?? node.parent.title ?? fileTitle(node.parent.chat),
            turn: node.parent.turn,
          }
        : null,
      depth,
      started: node.started,
    })
    for (const child of children.get(node.key) ?? []) visit(child, depth + 1)
  }
  const ordered = [...nodes].sort(byRecency)
  for (const node of ordered.filter((node) => !parentOf(node))) visit(node, 0)
  // Hand-edited parent keys can form a cycle; still show each chat once.
  for (const node of ordered) visit(node, 0)
  return rows
}

export function chatTurnCount(row: DayChatRow): string {
  return `${row.turns}${row.parent ? ' new' : ''} turn${row.turns === 1 ? '' : 's'}`
}

export function chatState(row: DayChatRow): string | null {
  if (row.state === null) return null
  return row.state === 'new' || row.state === 'done' ? 'live' : row.state
}
