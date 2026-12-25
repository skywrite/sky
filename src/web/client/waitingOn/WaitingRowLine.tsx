import type { WaitingRow } from '../../../service/handler/waitingOn/types.ts'
import { Chevron } from '../needsYou/Chevron.tsx'
import type { Settled } from '../needsYou/dialog.ts'
import { Names } from '../needsYou/Names.tsx'
import { Quiet } from '../needsYou/Quiet.tsx'
import { SettledRow } from '../needsYou/SettledRow.tsx'
import { ViaMark } from '../needsYou/ViaMark.tsx'

/** One thing somebody owes the owner. It has a button only where the next move is the owner's. */
export function WaitingRowLine({
  row,
  settled,
  first,
  same,
  open,
  navigate,
}: {
  row: WaitingRow
  settled?: Settled
  /** The one to start with */
  first?: boolean
  /** The row above is the same person's */
  same?: boolean
  open: (row: WaitingRow) => void
  navigate: (path: string) => void
}) {
  const { id, line, via, when, group, answer, nudged, to } = row
  const slipped = group === 'off' || group === 'quiet'
  const verb = answer ? 'Answer' : slipped && to && !nudged ? 'Nudge' : null
  const go = () => open(row)
  return (
    <div
      className="sky-wo-place"
      data-glide={id}
      data-calm={!slipped || nudged || undefined}
      data-same={same || undefined}
    >
      {settled ? (
        <SettledRow settled={settled} navigate={navigate} />
      ) : (
        <article className="sky-ny-item">
          <div className="sky-ny-row" data-end={verb ? 'button' : 'arrow'} onClick={go}>
            <span className="sky-ny-row-via">
              <ViaMark via={via} />
            </span>
            <span className="sky-ny-row-line">
              <Names line={line} navigate={navigate} />
            </span>
            <span className="sky-ny-when" data-tone={when.tone}>
              {/* The one to start with, marked as on Needs You. */}
              {first && <i className="sky-ny-now" aria-hidden="true" />}
              {when.text}
            </span>
            {verb ? (
              <Quiet
                onClick={(event) => {
                  event.stopPropagation()
                  go()
                }}
              >
                {verb}
              </Quiet>
            ) : (
              <button
                type="button"
                className="sky-ny-arrow"
                aria-label={`Open: ${line.text}`}
                onClick={(event) => {
                  event.stopPropagation()
                  go()
                }}
              >
                <Chevron />
              </button>
            )}
          </div>
        </article>
      )}
    </div>
  )
}
