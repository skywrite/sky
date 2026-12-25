import type { WaitingFact } from '../../../service/handler/waitingOn/types.ts'
import { inPlace } from '../shell/inPlace.ts'
import { savedHref } from './savedHref.ts'

/** Who said what, and when. The day opens the conversation it was said in. */
export function Facts({ facts, navigate }: { facts: WaitingFact[]; navigate: (path: string) => void }) {
  return (
    <dl className="sky-wo-facts">
      {facts.map(({ says, words, notes, when, file, link }, index) => {
        const page = file && savedHref(file)
        return (
          <div key={index}>
            <dt>{says}</dt>
            <dd>
              {words && (notes ? words : `“${words}”`)}
              {/* A wide space, so a date that needs a line of its own starts where the words do. */}
              {words && '\u2002'}
              {page ? (
                <a className="sky-ny-link" href={page} onClick={(event) => inPlace(event, () => navigate(page))}>
                  {when}
                </a>
              ) : link ? (
                <a className="sky-ny-link" href={link} target="_blank" rel="noopener noreferrer">
                  {when} ↗
                </a>
              ) : (
                <time>{when}</time>
              )}
            </dd>
          </div>
        )
      })}
    </dl>
  )
}
