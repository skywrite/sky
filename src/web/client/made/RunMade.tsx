import { madeCallHref } from './items.ts'
import { kindLine } from './kinds.ts'
import { playLength, trackOfRun } from './player.ts'
import { PlayTile } from './PlayTile.tsx'
import { madeByRun } from './runs.ts'
import './RunMade.css'

/** A chat's tool run, as far as showing what it made needs. */
interface Run {
  tool: string
  status: 'success' | 'fail' | 'error' | null
  callId?: string
  input?: unknown
  output?: unknown
}

/**
 * Under a finished tool run that made something: the way to it in Sky Made. A podcast also plays
 * right there, so the reply carries the episode itself.
 */
export function RunMade({ run }: { run: Run }) {
  if (!run.callId || !madeByRun(run)) return null
  const link = (
    <a className="sky-tool-made" href={madeCallHref(run.callId)}>
      In Sky Made →
    </a>
  )
  const track = trackOfRun(run)
  if (!track) return link
  return (
    <div className="sky-run-podcast">
      <PlayTile track={track} />
      <span className="sky-run-podcast-text">
        <span className="sky-run-podcast-title">{track.title}</span>
        <span className="sky-run-podcast-kind">
          {kindLine('podcast', track.seconds ? playLength(track.seconds) : null)}
        </span>
      </span>
      {link}
    </div>
  )
}
