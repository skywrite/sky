import { Button } from '@mantine/core'
import { useEffect, useRef, type CSSProperties } from 'react'
import { connectionHref } from '../../settings/settingsRoutes.ts'
import { CanvasIcon } from './CanvasIcon.tsx'
import { Pulse } from './Pulse.tsx'
import type { useCanvasAssistant } from './useCanvasAssistant.ts'

type Assistant = ReturnType<typeof useCanvasAssistant>
function Wave({ assistant }: { assistant: Assistant }) {
  const meter = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (assistant.playing) return
    let frame: number
    function update() {
      meter.current?.style.setProperty('--l', String(0.15 + assistant.level()))
      frame = requestAnimationFrame(update)
    }
    update()
    return () => cancelAnimationFrame(frame)
  }, [assistant])
  return (
    <span ref={meter} className={'wave ' + (assistant.playing ? 'animate' : '')} aria-hidden="true">
      {Array.from({ length: 23 }, (_, i) => (
        <i
          key={i}
          style={
            {
              '--h': 4 + Math.abs(Math.sin(i * 7.7) * 16) + Math.sin(i / 7) * 5 + 'px',
              animationDelay: i * -0.21 + 's',
            } as CSSProperties
          }
        />
      ))}
    </span>
  )
}

const phaseLabels = {
  idle: '',
  connecting: 'Connecting…',
  finishing: 'Finishing…',
  checking: 'Checking names…',
  listening: 'Listening',
}
export function GroupAssistant({
  assistant: a,
  help,
  startVoice,
  play,
}: {
  assistant: Assistant
  help: () => void
  startVoice: () => void
  play: () => void
}) {
  const feed = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight
  }, [a.caption])
  return (
    <div className="assistant" data-canvas-control>
      {a.notice && !a.live && (
        <div className="status" role="status">
          {a.notice}
          {a.voice.needsKey && (
            <a href={connectionHref('openai')} target="_blank" rel="noreferrer">
              Settings
            </a>
          )}
          <button aria-label="Dismiss" onClick={() => a.notify('')}>
            <CanvasIcon n="close" />
          </button>
        </div>
      )}
      {a.live ? (
        <div className={a.playing ? 'listening' : 'listening live-voice'}>
          <div className="meterline">
            <Pulse active />
            <b role="status">{a.playing ? 'Voice example' : phaseLabels[a.voice.phase]}</b>
            <Wave assistant={a} />
            <span className="spacer" />
            <button className="smoothed" onClick={a.cancel} title="Cancel" aria-label="Cancel voice">
              <CanvasIcon n="close" />
            </button>
            <Button variant="primary" size="xs" onClick={a.done} disabled={a.voice.phase === 'finishing'}>
              {a.playing ? 'Back to draft' : a.voice.phase === 'checking' ? 'Use draft' : 'Done'}
            </Button>
          </div>
          {a.playing && (
            <div className="caption" ref={feed}>
              {a.caption}
              <i />
            </div>
          )}
        </div>
      ) : (
        <>
          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault()
              if (!a.thinking) void a.submit(a.text)
            }}
          >
            <Pulse active={a.thinking} />
            <input
              aria-label="Ask Sky"
              placeholder="Ask Sky to add people or connect them…"
              value={a.text}
              readOnly={a.thinking}
              onChange={(e) => a.change(e.target.value)}
              maxLength={4000}
            />
            {a.thinking ? (
              <button type="button" className="voice" onClick={a.cancel}>
                Cancel
              </button>
            ) : a.text.trim() ? (
              <button className="voice send" type="submit" aria-label="Apply request">
                <CanvasIcon n="send" s={22} />
              </button>
            ) : (
              <button className="voice" type="button" aria-label="Start voice mode" onClick={startVoice}>
                <CanvasIcon n="wave" s={21} />
                Voice
              </button>
            )}
          </form>
          <div className="assist-links">
            {a.thinking ? (
              <span role="status">Sky is interpreting your request…</span>
            ) : (
              <>
                <button onClick={play}>
                  <CanvasIcon n="play" s={13} />
                  Play example
                </button>
                <b>·</b>
                <button onClick={help}>
                  <CanvasIcon n="help" s={15} />
                  What can I say?
                </button>
                <b>·</b>
                <span>Voice via OpenAI</span>
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}
