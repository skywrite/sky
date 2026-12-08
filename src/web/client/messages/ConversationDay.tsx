import { Fragment, useState } from 'react'
import type { ConversationDay as Day, ConversationMessage } from '../../../service/handler/explorer/conversation.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { longDay } from './dayLabels.ts'
import { turnsOf } from './turns.ts'
import { secondsOf, VoiceNote } from './VoiceNote.tsx'

/** A transcript past this many characters opens on its first lines. */
const LONG_VOICE_NOTE = 900

function Message({ message, mine, page }: { message: ConversationMessage; mine: boolean; page: string }) {
  const long = Boolean(message.voice) && message.html.length > LONG_VOICE_NOTE
  const [open, setOpen] = useState(false)
  return (
    <div className="sky-conv-msg" id={message.id}>
      <time dateTime={`${message.date}T${message.time}`}>{message.time}</time>
      <div className={mine ? 'sky-conv-bubble' : 'sky-conv-said'}>
        {message.sounds?.map((sound, index) => (
          <VoiceNote
            key={sound.src}
            original={sound.href}
            // The heading gives one length: it is the first recording's.
            length={index === 0 ? (message.voice?.length ?? null) : null}
            track={{
              id: sound.src,
              title: mine ? 'Your voice note' : `Voice note from ${message.author}`,
              note: `${longDay(message.date)} at ${message.time}`,
              src: sound.src,
              seconds: index === 0 ? secondsOf(message.voice?.length ?? null) : null,
              parts: [],
              calls: [],
              href: page,
            }}
          />
        ))}
        {/* A voice note whose recording the file cannot point to is still named. */}
        {message.voice && !message.sounds?.length && (
          <div className="sky-conv-voice">
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M5 10v4M9 6.5v11M13 9v6M17 4.5v15M21 10v4" />
            </svg>
            <span>Voice note{message.voice.length ? `, ${message.voice.length}` : ''}</span>
          </div>
        )}
        <div data-clamped={long && !open ? 'true' : undefined} className="sky-conv-clamp">
          <RenderedHtml html={message.html} className="sky-conv-words" />
        </div>
        {long && (
          <button type="button" className="sky-conv-more" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
            {open ? 'Show less' : 'Show all of it'}
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * One day of a conversation: its date, what the day was about when the page
 * says so, a way to the file itself, and the messages as they were said.
 */
export function ConversationDay({
  day,
  gist,
  pair,
  navigate,
}: {
  day: Day
  /** What this day was about: the day file's own summary, when it says more than the page's title */
  gist: string | null
  /** Two people: the other side needs naming once a day, not at every turn */
  pair: boolean
  navigate: (to: string) => void
}) {
  let named = false
  let date = day.day
  return (
    <section className="sky-conv-day" data-day-path={day.path}>
      <header className="sky-conv-day-head">
        <div>
          <h2>
            <a href={`/${day.day}`} onClick={(event) => inPlace(event, () => navigate(`/${day.day}`))}>
              {longDay(day.day)}
            </a>
          </h2>
          {gist && <p>{gist}</p>}
        </div>
        <a
          className="sky-conv-day-file"
          href={fileHref(day.path)}
          title={day.path}
          onClick={(event) => inPlace(event, () => navigate(fileHref(day.path)))}
        >
          Notebook file
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M4 12h15m-5-5 5 5-5 5" />
          </svg>
        </a>
      </header>
      <div className="sky-conv-thread">
        {day.lead && <RenderedHtml html={day.lead} className="sky-conv-lead sky-conv-words" />}
        {turnsOf(day.messages).map((turn) => {
          const start = turn.messages[0]!
          // A workflow can post under a dash: a name with no letter or digit in it is not shown.
          const name = !turn.mine && !(pair && named) && /[\p{L}\p{N}]/u.test(turn.author)
          if (!turn.mine) named = true
          // An older file can hold messages from more than its own day: say when the date turns.
          const turned = start.date !== date
          date = start.date
          return (
            <Fragment key={start.id}>
              {turned && <p className="sky-conv-date">{longDay(start.date)}</p>}
              <div className="sky-conv-turn" data-side={turn.mine ? 'mine' : 'theirs'}>
                {name && (
                  <div className="sky-conv-who">
                    {turn.href ? (
                      <a href={turn.href} onClick={(event) => inPlace(event, () => navigate(turn.href!))}>
                        {turn.author}
                      </a>
                    ) : (
                      turn.author
                    )}
                  </div>
                )}
                {turn.messages.map((message) => (
                  <Fragment key={message.id}>
                    <Message message={message} mine={turn.mine} page={day.href} />
                  </Fragment>
                ))}
              </div>
            </Fragment>
          )
        })}
      </div>
    </section>
  )
}
