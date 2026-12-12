import { Fragment, type MouseEvent, useState } from 'react'
import type {
  ConversationDay as Day,
  ConversationImage,
  ConversationMessage,
} from '../../../service/handler/explorer/conversation.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { longDay } from './dayLabels.ts'
import { ImageStrip } from './ImageStrip.tsx'
import { turnsOf } from './turns.ts'
import { secondsOf, VoiceNote } from './VoiceNote.tsx'

/** A transcript past this many characters opens on its first lines. */
const LONG_VOICE_NOTE = 900

function Message({
  message,
  mine,
  page,
  onOpenImage,
}: {
  message: ConversationMessage
  mine: boolean
  page: string
  onOpenImage: (image: ConversationImage) => void
}) {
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
        {message.html && (
          <div data-clamped={long && !open ? 'true' : undefined} className="sky-conv-clamp">
            <RenderedHtml html={message.html} className="sky-conv-words" />
          </div>
        )}
        {long && (
          <button type="button" className="sky-conv-more" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
            {open ? 'Show less' : 'Show all of it'}
          </button>
        )}
        {message.images && message.images.length > 0 && <ImageStrip images={message.images} onOpen={onOpenImage} />}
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
  onOpenImage,
}: {
  day: Day
  /** What this day was about: the day file's own summary, when it says more than the page's title */
  gist: string | null
  /** Two people: the other side needs naming once a day, not at every turn */
  pair: boolean
  navigate: (to: string) => void
  onOpenImage: (image: ConversationImage) => void
}) {
  let named = false
  let date = day.day
  // Inline markdown images inside RenderedHtml keep their DOM intact; clicks bubble here to open the lightbox.
  const handleInlineImage = (event: MouseEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    const link = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a.sky-conv-inline-img')
    if (!link) return
    const src = link.dataset.convImageSrc
    const href = link.getAttribute('href')
    if (!src || !href) return
    event.preventDefault()
    onOpenImage({ name: link.dataset.convImageName ?? 'Image', src, href })
  }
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
      <div className="sky-conv-thread" onClick={handleInlineImage}>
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
                    <Message message={message} mine={turn.mine} page={day.href} onOpenImage={onOpenImage} />
                  </Fragment>
                ))}
              </div>
            </Fragment>
          )
        })}
        {day.images && day.images.length > 0 && (
          <div className="sky-conv-day-images">
            <p className="sky-conv-day-images-label">
              {day.images.length === 1 ? 'Attached image' : 'Attached images'}
            </p>
            <ImageStrip images={day.images} onOpen={onOpenImage} />
          </div>
        )}
      </div>
    </section>
  )
}
