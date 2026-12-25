import type { ReactNode } from 'react'

export type ObjectRef = {
  kind: 'writing' | 'collection' | 'project' | 'agent' | 'decision' | 'automation'
  id: string
}

/**
 * Scoped to one conversation. Only the owning feature can supply an editor.
 * A reference without an editor can show a snapshot but never take ownership.
 */
export type ObjectVersion = ObjectRef & {
  at: number
  editor?: ReactNode
  snapshot?: ReactNode
}

export type ReplyPart = { html: string } | ObjectRef
export type ReplyObjects = {
  items: Map<string, ReactNode>
  parts?: ReplyPart[]
}

export const objectKey = ({ kind, id }: ObjectRef) => JSON.stringify([kind, id])

/** Resolve ownership before rendering. Truncating a conversation restores the previous editor. */
export function objectTimeline(versions: ObjectVersion[], inline?: Map<number, ReplyPart[]>) {
  const owners = new Map<string, number>()
  const replies = new Map<number, ReplyObjects>()
  for (const version of versions) {
    const key = objectKey(version)
    if (version.editor != null && version.at > (owners.get(key) ?? -Infinity)) owners.set(key, version.at)
  }
  for (const version of versions) {
    const key = objectKey(version)
    const content = owners.get(key) === version.at ? version.editor : version.snapshot
    if (content == null) continue
    let reply = replies.get(version.at)
    if (!reply) {
      reply = { items: new Map(), parts: inline?.get(version.at) }
      replies.set(version.at, reply)
    }
    reply.items.set(key, content)
  }
  return replies
}
