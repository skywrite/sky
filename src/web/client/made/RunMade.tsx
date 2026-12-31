import { type ReactNode, useState } from 'react'
import type { MadeRun } from '#lib/made/types.ts'
import { madeCallHref } from './items.ts'
import { KindGlyph } from './KindGlyph.tsx'
import { MadeParts } from './MadeParts.tsx'
import { type PlayerTrack, sameTrack, trackOfRun } from './player.ts'
import { PlayerControls } from './PlayerControls.tsx'
import { madeByRun } from './runs.ts'
import { usePlayer } from './usePlayer.ts'
import './RunMade.css'

/** Playable results appear in the reply. Other things keep their link under the tool that made them. */
export function RunMade({ run }: { run: MadeRun }) {
  if (!run.callId || !madeByRun(run)) return null
  const link = (
    <a className="sky-tool-made" href={madeCallHref(run.callId)}>
      In Sky Made →
    </a>
  )
  const track = trackOfRun(run)
  return track ? <Episode track={track}>{link}</Episode> : link
}

function Episode({ track, children }: { track: PlayerTrack; children: ReactNode }) {
  const player = usePlayer()
  const [expanded, setExpanded] = useState(false)
  const trouble = player.track && sameTrack(player.track, track) && player.trouble
  return (
    <div className="sky-run-podcast" role="group" aria-label={`Podcast · ${track.title}`}>
      <div className="sky-run-podcast-head">
        <span className="sky-run-podcast-kind">
          <KindGlyph kind="podcast" />
          {trouble ? 'Podcast' : 'Podcast ready'}
        </span>
        {children}
      </div>
      <div className="sky-run-podcast-title">{track.title}</div>
      <div className="sky-run-podcast-controls">
        <PlayerControls track={track} />
      </div>
      {trouble && <div className="sky-run-podcast-error">{trouble}</div>}
      {track.parts.length > 0 && (
        <>
          <button
            type="button"
            className="sky-run-podcast-chapters"
            aria-expanded={expanded}
            onClick={() => setExpanded((open) => !open)}
          >
            <span aria-hidden="true">{expanded ? '▾' : '▸'}</span> {track.parts.length} chapters
          </button>
          {expanded && <MadeParts track={track} />}
        </>
      )}
    </div>
  )
}
