import { useEffect, useRef, useState, type ReactNode } from 'react'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { WeekReview } from '../../../service/handler/week/review.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { monthDay, shortDate } from './dates.ts'
import type { WeekData } from './week.tsx'
import './WeekSummaryReader.css'

type Navigate = (to: string) => void

function DayLink({
  date,
  navigate,
  children,
  included = true,
}: {
  date: string
  navigate: Navigate
  children: ReactNode
  included?: boolean
}) {
  const href = '/' + date + '?view=' + (included ? 'summary' : 'record')
  return (
    <a href={href} onClick={(event) => inPlace(event, () => navigate(href))}>
      {children}
    </a>
  )
}

function Sources({ dates, navigate }: { dates: string[]; navigate: Navigate }) {
  if (!dates.length) return null
  return (
    <div className="wr-sources" aria-label="Source days">
      {dates.map((date) => (
        <DayLink key={date} date={date} navigate={navigate}>
          {new PlainDate(date).dayLong} <span aria-hidden="true">↗</span>
        </DayLink>
      ))}
    </div>
  )
}

function GoalRow({ goal, navigate }: { goal: WeekReview['goals'][number]; navigate: Navigate }) {
  const { actual, target, revised, unit } = goal
  const measured = actual !== null && target !== null && target > 0 && Boolean(unit)
  return (
    <li className="wr-goal">
      <h3>{goal.title}</h3>
      {measured && (
        <>
          <div className="wr-measurement">
            <strong>
              {actual.toLocaleString()} of {target.toLocaleString()} {unit}
            </strong>
            <span>
              {Math.round((100 * actual) / target)}%{revised !== null ? ' of original' : ''}
            </span>
          </div>
          <progress
            max={target}
            value={Math.min(actual, target)}
            data-met={actual >= target}
            aria-label={goal.title}
            aria-valuetext={actual + ' of ' + target + ' ' + unit}
          />
        </>
      )}
      {!measured && target !== null && (
        <div className="wr-target">
          Target · {target.toLocaleString()} {unit}
        </div>
      )}
      {revised !== null && (
        <div className="wr-revised">
          Revised target · {revised.toLocaleString()} {unit}
        </div>
      )}
      <p>
        {goal.result && (
          <strong>
            {goal.result}
            {goal.evidence && ' · '}
          </strong>
        )}
        {goal.evidence}
      </p>
      <Sources dates={goal.dates} navigate={navigate} />
    </li>
  )
}

function Goals({ review, plan, navigate }: { review: WeekReview; plan: WeekData['plan']; navigate: Navigate }) {
  const { goals, goalsHtml } = review
  return (
    <section id="weekly-goals" className="wr-goals wr-section" aria-labelledby="weekly-goals-title">
      <header>
        <h2 id="weekly-goals-title">Your goals</h2>
        {plan && (
          <a className="wr-quiet-link" href={fileHref(plan.path)}>
            Week plan ↗
          </a>
        )}
      </header>
      {goalsHtml && <RenderedHtml className="wr-prose" html={goalsHtml} />}
      {goals.length > 0 && (
        <ul>
          {goals.slice(0, 4).map((goal, i) => (
            <GoalRow key={i} goal={goal} navigate={navigate} />
          ))}
        </ul>
      )}
      {goals.length > 4 && (
        <details>
          <summary>
            Show {goals.length - 4} more {goals.length === 5 ? 'goal' : 'goals'}
          </summary>
          <ul>
            {goals.slice(4).map((goal, i) => (
              <GoalRow key={i} goal={goal} navigate={navigate} />
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

export function WeekSummaryReader({
  week,
  review,
  path,
  recordHref,
  navigate,
}: {
  week: WeekData
  review: WeekReview
  path: string
  recordHref: string
  navigate: Navigate
}) {
  const root = useRef<HTMLElement>(null)
  const [active, setActive] = useState('weekly-wins')
  const hasGoals = Boolean(review.goals.length || review.goalsHtml)
  const hasChanges = Boolean(review.changes.length || review.changesHtml)
  const custom = review.documentHtml !== null
  const nav = [
    ['weekly-wins', custom ? 'Summary' : 'Accomplishments'],
    ...(hasGoals ? [['weekly-goals', 'Goals']] : []),
    ...(hasChanges ? [['weekly-changes', 'What changed']] : []),
    ['weekly-days', 'Daily highlights'],
  ]
  useEffect(() => {
    const el = root.current
    const scroll = el?.closest('.sky-scroll')
    if (!el || !scroll) return
    const mark = () => {
      const top = scroll.getBoundingClientRect().top + (el.querySelector('nav')?.clientHeight ?? 0) + 25
      let current = 'weekly-wins'
      let closest = -Infinity
      for (const section of el.querySelectorAll<HTMLElement>('.wr-section')) {
        const y = section.getBoundingClientRect().top
        if (y <= top && (y > closest + 2 || (Math.abs(y - closest) <= 2 && location.hash === '#' + section.id))) {
          current = section.id
          closest = y
        }
      }
      setActive(current)
    }
    const target = document.getElementById(location.hash.slice(1))
    if (target && el.contains(target)) target.scrollIntoView({ block: 'start' })
    mark()
    scroll.addEventListener('scroll', mark, { passive: true })
    window.addEventListener('hashchange', mark)
    return () => {
      scroll.removeEventListener('scroll', mark)
      window.removeEventListener('hashchange', mark)
    }
  }, [week.id])

  const covered = review.days.filter((day) => day.included).length
  return (
    <section className="sky-week-reader" aria-label="Weekly summary" ref={root}>
      <nav className="wr-nav" aria-label="Summary sections">
        {nav.map(([id, label]) => (
          <a key={id} href={'#' + id} aria-current={active === id ? 'location' : undefined}>
            {label}
          </a>
        ))}
        <a className="wr-coverage" href={recordHref} onClick={(event) => inPlace(event, () => navigate(recordHref))}>
          {covered === 7 ? '7 daily summaries' : covered + ' of 7 daily summaries'}
        </a>
      </nav>
      <div className="wr-spread" data-with-goals={hasGoals}>
        <section id="weekly-wins" className="wr-wins wr-section">
          <h2 className="wr-kicker">{custom ? 'Weekly summary' : 'Big accomplishments'}</h2>
          {custom &&
            (review.documentHtml ? (
              <RenderedHtml html={review.documentHtml} className="wr-prose" />
            ) : (
              <p>This summary is empty. Open the full summary to add to it.</p>
            ))}
          {review.openingHtml && <RenderedHtml html={review.openingHtml} className="wr-opening wr-prose" />}
          {review.accomplishments.map((story, i) => (
            <section key={i} className={i === 0 ? 'wr-lead' : 'wr-story'}>
              {i > 0 && (
                <span className="wr-mark" aria-hidden="true">
                  ✓
                </span>
              )}
              <div>
                <h3>{story.title}</h3>
                <RenderedHtml html={story.html} className="wr-prose" />
                <Sources dates={story.dates} navigate={navigate} />
              </div>
            </section>
          ))}
          {!custom && !review.accomplishments.length && !review.openingHtml && (
            <p>The saved summary lists no accomplishments.</p>
          )}
        </section>
        {hasGoals && <Goals review={review} plan={week.plan} navigate={navigate} />}
      </div>
      {hasChanges && (
        <section id="weekly-changes" className="wr-section wr-block">
          <h2>What changed</h2>
          {review.changesHtml && <RenderedHtml className="wr-prose" html={review.changesHtml} />}
          {review.changes.map((change, i) => (
            <div className="wr-row wr-change" key={i}>
              <Sources dates={change.dates} navigate={navigate} />
              <div>
                <h3>{change.title}</h3>
                <p className="wr-delta">
                  {change.before} <span aria-label="changed to">→</span> <strong>{change.after}</strong>
                </p>
                {change.reason && <p>{change.reason}</p>}
              </div>
            </div>
          ))}
        </section>
      )}
      <section id="weekly-days" className="wr-section wr-block">
        <header>
          <h2>Daily highlights</h2>
          <nav className="wr-day-index" aria-label="Jump to a weekday">
            {review.days.map((day) => (
              <a key={day.date} href={'#weekly-day-' + day.date}>
                {new PlainDate(day.date).dayShort}
              </a>
            ))}
          </nav>
        </header>
        {review.days.map((day) => (
          <section className="wr-row wr-day" id={'weekly-day-' + day.date} key={day.date}>
            <div className="wr-stamp">
              <strong>{new PlainDate(day.date).dayLong}</strong>
              <time dateTime={day.date}>{monthDay(day.date)}</time>
            </div>
            <div>
              <h3>
                <DayLink date={day.date} included={day.included} navigate={navigate}>
                  {day.title || (day.included ? 'Daily summary' : 'No summary included')}{' '}
                  <span aria-hidden="true">↗</span>
                </DayLink>
              </h3>
              {day.html && <RenderedHtml className="wr-prose" html={day.html} />}
              {day.moments.length > 0 && (
                <ul className="wr-moments">
                  {day.moments.map((moment, i) => (
                    <li key={i}>
                      <strong>{moment.title}</strong>
                      <RenderedHtml className="wr-prose" html={moment.html} />
                    </li>
                  ))}
                </ul>
              )}
              {!day.included && (
                <p>{shortDate(day.date)} was missing from this weekly summary. Open the day to see its record.</p>
              )}
            </div>
          </section>
        ))}
      </section>
      <footer className="wr-footer">
        <span>summary.md</span>
        <a href={fileHref(path)}>
          Read full summary <span aria-hidden="true">↗</span>
        </a>
      </footer>
    </section>
  )
}
