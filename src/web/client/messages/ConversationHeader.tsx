import { Fragment } from 'react'
import type { ConversationPerson, ConversationView } from '../../../service/handler/explorer/conversation.ts'
import { ServiceLogo } from '../day/ServiceLogo.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { daySpan } from './dayLabels.ts'

const NAMED = 3

/** The people in a sentence, each linked to their page; past three, the rest are counted. */
function People({ people, navigate }: { people: ConversationPerson[]; navigate: (to: string) => void }) {
  const named = people.slice(0, NAMED)
  const more = people.length - named.length
  return (
    <>
      {named.map((person, index) => (
        <Fragment key={person.name}>
          {index > 0 && (index === named.length - 1 && more === 0 ? ' and ' : ', ')}
          {person.href ? (
            <a href={person.href} onClick={(event) => inPlace(event, () => navigate(person.href!))}>
              {person.name}
            </a>
          ) : (
            person.name
          )}
        </Fragment>
      ))}
      {more > 0 && ` and ${more} ${more === 1 ? 'other' : 'others'}`}
    </>
  )
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()
}

/** Above the messages: who it is with or what it is about, and one line of where and when. */
export function ConversationHeader({ view, navigate }: { view: ConversationView; navigate: (to: string) => void }) {
  const first = view.days[0]?.day
  const last = view.days.at(-1)?.day
  const span = first && last ? daySpan(first, last) : ''
  const email = ['email', 'gmail'].includes(view.medium.toLowerCase())
  const medium = view.medium || 'a message'
  return (
    <header className="sky-people-profile-header sky-meeting-header sky-conv-header">
      <span className="sky-conv-face">
        <span
          className="sky-people-avatar"
          data-large="true"
          data-kind={view.channel ? 'org' : 'person'}
          aria-hidden="true"
        >
          {view.channel ? '#' : initials(view.people[0]?.name ?? view.title) || '·'}
        </span>
        {view.medium && (
          <span className="sky-conv-badge">
            <ServiceLogo service={view.medium} />
          </span>
        )}
      </span>
      <div>
        <h1>{view.title}</h1>
        <p>
          {view.direct ? (
            `On ${medium}`
          ) : email ? (
            <>
              {view.people.length > 0 && 'With '}
              <People people={view.people} navigate={navigate} />
              {view.people.length > 0 ? ' by email' : 'By email'}
            </>
          ) : (
            <>
              <People people={view.people} navigate={navigate} />
              {view.people.length > 0 ? ' ' : ''}
              {view.channel ? `in ${view.channel} on ${medium}` : `${view.people.length > 0 ? 'on' : 'On'} ${medium}`}
            </>
          )}
          {span && `, ${span}`}
        </p>
      </div>
    </header>
  )
}
