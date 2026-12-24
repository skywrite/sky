import { useState } from 'react'
import { Check } from './Check.tsx'
import type { Settled } from './dialog.ts'
import { Names } from './Names.tsx'
import { Quiet } from './Quiet.tsx'
import { QuietLink } from './QuietLink.tsx'

/** A row settled on this visit: one quiet line where it stood, with the way back when there is one. */
export function SettledRow({ settled, navigate }: { settled: Settled; navigate: (path: string) => void }) {
  const { says, away, undo, href } = settled
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  return (
    <article className="sky-ny-item" data-state={away ? 'later' : 'done'}>
      <div className="sky-ny-done">
        {!away && <Check />}
        <span>
          <Names line={says} navigate={navigate} />
          {problem && <span role="alert"> {problem}</span>}
        </span>
        {href && (
          <QuietLink small href={href} navigate={navigate}>
            Open
          </QuietLink>
        )}
        {undo && (
          <Quiet
            small
            loading={busy}
            onClick={() => {
              setBusy(true)
              setProblem('')
              // Back on the page, this line is gone with its button.
              undo.run().catch((error: Error) => {
                setProblem(error.message)
                setBusy(false)
              })
            }}
          >
            {undo.label}
          </Quiet>
        )}
      </div>
    </article>
  )
}
