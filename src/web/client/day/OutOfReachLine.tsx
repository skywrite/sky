import './OutOfReachLine.css'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

/**
 * When a saved day was saved, in words. `asOf` is the notebook clock the Mac stamped on the day,
 * `YYYY-MM-DD HH:MM`: the time alone when that was today, with its date when it was earlier.
 */
export function savedLabel(asOf: string, today: string = PlainDate.today().ymd): string {
  const [date, time] = asOf.split(' ')
  return date === today ? `saved ${time}` : `saved ${date} ${time}`
}

/**
 * The day header's line while the Mac is out of reach: what is shown is the day as last saved on
 * this device, and nothing on it can be changed until the Mac answers again.
 */
export function OutOfReachLine({ asOf }: { asOf?: string }) {
  return (
    <div className="sky-day-statusline" data-out-of-reach role="status">
      <span>Can’t reach your Mac</span>
      {asOf && (
        <>
          <span aria-hidden="true">·</span>
          <span>{savedLabel(asOf)}</span>
        </>
      )}
    </div>
  )
}
