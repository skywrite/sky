import { useState } from 'react'
import type { OffPage } from '../../../service/handler/needsYou/types.ts'
import { Names } from './Names.tsx'
import { Quiet } from './Quiet.tsx'
import { RequestTime } from './RequestTime.tsx'

/** Things that are not on the page: each with the reason, and a button that puts it there. */
export function OffPageRows({
  rows,
  back,
  bringBack,
  navigate,
}: {
  rows: OffPage[]
  /** The button's words */
  back: string
  bringBack: (id: string) => Promise<void>
  navigate: (path: string) => void
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState('')
  return (
    <>
      {problem && (
        <p className="sky-ny-effect" data-blocked role="alert">
          {problem}
        </p>
      )}
      {rows.map(({ id, line, why, time }) => (
        <div className="sky-ny-log" key={id}>
          <p>
            {time && (
              <span className="sky-ny-context">
                <RequestTime time={time} />
              </span>
            )}
            <Names line={line} navigate={navigate} />
          </p>
          <span className="sky-ny-log-rule">{why}</span>
          <Quiet
            small
            loading={busy === id}
            disabled={busy !== null && busy !== id}
            onClick={() => {
              setBusy(id)
              setProblem('')
              void bringBack(id)
                .catch((error: Error) => setProblem(error.message))
                .finally(() => setBusy(null))
            }}
          >
            {back}
          </Quiet>
        </div>
      ))}
    </>
  )
}
