import type { NeedTime } from '../../../service/handler/needsYou/types.ts'

export function RequestTime({ time }: { time: NeedTime }) {
  return (
    <span className="sky-ny-request-time">
      {time.label} <time dateTime={time.at.replace(' ', 'T')}>{time.at}</time>
    </span>
  )
}
