import type {
  ConversationImage,
  ConversationNeighbor,
  ConversationView,
} from '../../../service/handler/explorer/conversation.ts'
import { ServiceLogo } from '../day/ServiceLogo.tsx'
import { ExtensionFileCards } from '../extensions/extensions.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { RailToggle } from '../shell/railToggle.tsx'
import { monthDay } from './dayLabels.ts'

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`

/** The column beside the messages, in the person page's vocabulary. */
export function ConversationRail({
  view,
  current,
  telling,
  navigate,
  onToggle,
  onOpenImage,
}: {
  view: ConversationView
  /** The day in view, by its file: marked in the list of days */
  current: string | null
  /** The days' summaries differ, so each names its day; when they are all one, a day is named by its count */
  telling: boolean
  navigate: (to: string) => void
  /** Folds the column away: the chevron in its corner */
  onToggle?: () => void
  /** Opens an image file in the conversation's lightbox */
  onOpenImage?: (image: ConversationImage) => void
}) {
  const link = (href: string, label: string, marked = false) => (
    <a href={href} data-current={marked || undefined} onClick={(event) => inPlace(event, () => navigate(href))}>
      {label}
    </a>
  )
  const first = view.days[0]
  const last = view.days.at(-1)
  const messages = view.days.flatMap((day) => day.messages)
  const files = view.days.flatMap((day) => day.files.map((file) => ({ ...file, day: day.day })))
  const year = first?.day.slice(0, 4) ?? ''
  const neighbors = (title: string, days: ConversationNeighbor[]) =>
    days.length > 0 && (
      <section>
        <h3>{title}</h3>
        <ul>
          {days.map((day) => (
            <li key={day.href}>
              <span className="sky-meeting-date">{monthDay(day.day)}</span>
              {link(day.href, day.title)}
            </li>
          ))}
        </ul>
      </section>
    )

  return (
    <aside className="sky-rail sky-meeting-rail sky-conv-rail" aria-label="Conversation details">
      {onToggle ? (
        <div className="sky-rail-head">
          <RailToggle open onClick={onToggle} />
        </div>
      ) : null}
      <h2>Details</h2>
      <dl>
        {view.people.length > 0 && (
          <>
            <dt>Who</dt>
            <dd>
              {view.people.map((person) => (
                <div key={person.name} className="sky-meeting-person">
                  {person.href ? link(person.href, person.name) : <span>{person.name}</span>}
                  {(person.title || person.org) && (
                    <small>{[person.title, person.org].filter(Boolean).join(', ')}</small>
                  )}
                </div>
              ))}
            </dd>
          </>
        )}
        {view.medium && (
          <>
            <dt>Where</dt>
            <dd>
              <span className="sky-conv-where">
                <ServiceLogo service={view.medium} />
                {view.medium}
              </span>
              {view.channel && <small>{view.channel}</small>}
            </dd>
          </>
        )}
        {first && last && (
          <>
            <dt>When</dt>
            <dd>
              <span>
                {first.day === last.day
                  ? `${monthDay(first.day)}, ${year}`
                  : `${monthDay(first.day)} to ${monthDay(last.day)}, ${year}`}
              </span>
              {messages.length > 0 && (
                <small>
                  {first.day === last.day
                    ? `${count(messages.length, 'message')}, ${messages[0]!.time} to ${messages.at(-1)!.time}`
                    : `${count(messages.length, 'message')} on ${count(view.days.length, 'day')}`}
                </small>
              )}
            </dd>
          </>
        )}
        {view.about.length > 0 && (
          <>
            <dt>About</dt>
            <dd>
              {view.about.map((ref) => (
                <span key={ref.label}>{ref.href ? link(ref.href, ref.label) : ref.label}</span>
              ))}
            </dd>
          </>
        )}
      </dl>
      {view.days.length > 1 && (
        <section>
          <h3>Days</h3>
          <ul className="sky-conv-days">
            {view.days.map((day) => (
              <li key={day.path}>
                <span className="sky-meeting-date">{monthDay(day.day)}</span>
                {link(
                  day.href,
                  (telling && day.summary) || count(day.messages.length, 'message'),
                  current === day.path,
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {neighbors('Earlier', view.earlier)}
      {neighbors('Later', view.later)}
      {files.length > 0 && (
        <section>
          <h3>Files</h3>
          <ul className="sky-conv-files">
            {files.map((file) => (
              <li key={file.href}>
                <a
                  href={file.href}
                  target="_blank"
                  rel="noreferrer"
                  onClick={
                    file.image && onOpenImage
                      ? (event) =>
                          inPlace(event, () => onOpenImage({ name: file.name, src: file.image!, href: file.href }))
                      : undefined
                  }
                >
                  {file.name}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      {view.tags.length > 0 && (
        <section>
          <h3>Tags</h3>
          <div className="sky-conv-tags">
            {view.tags.map((tag) => (
              <span key={tag}>{tag}</span>
            ))}
          </div>
        </section>
      )}
      <ExtensionFileCards file={view.path} />
    </aside>
  )
}
