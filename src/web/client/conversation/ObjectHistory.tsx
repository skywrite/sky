import type { ReactNode } from 'react'
import { ObjectReply } from './ObjectReply.tsx'
import { objectTimeline, type ObjectRef, type ObjectVersion } from './objects.ts'
import './ObjectHistory.css'

/** One draft within a builder. Interviews show their exchanges in place. Dense histories can fold. */
export function ObjectHistory({
  kind,
  id,
  snapshots,
  summary,
  header,
  children,
}: ObjectRef & {
  snapshots: ReactNode[]
  summary?: string
  header?: ReactNode
  children: ReactNode
}) {
  const versions: ObjectVersion[] = snapshots.map((snapshot, at) => ({ kind, id, at, snapshot }))
  versions.push({ kind, id, at: snapshots.length, editor: children })
  const replies = objectTimeline(versions)
  const earlier = snapshots.map((_, i) => <ObjectReply key={i} reply={replies.get(i)} />)
  return (
    <>
      {summary && earlier.length ? (
        <div className="sky-object-history">
          {header}
          <details>
            <summary>{summary}</summary>
            {earlier}
          </details>
        </div>
      ) : (
        earlier
      )}
      <ObjectReply reply={replies.get(snapshots.length)} />
    </>
  )
}
