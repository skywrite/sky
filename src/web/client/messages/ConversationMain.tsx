/**
 * A conversation's page, `/<day>/messages/<slug>`: a saved message file
 * framed the way a meeting's page is framed. A Slack or email thread filed
 * over several days reads here as one page, a section per day, opened on the
 * day it was reached from; a messenger chat is the one day, with the days
 * around it as links. The files are untouched and the explorer still shows
 * each as written; Edit opens the day's file there.
 */

import './ConversationMain.css'
import '../meetings/meetingPage.css'
import { ActionIcon, Button, Menu } from '@mantine/core'
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { fileHref, useDocScale } from '../explorer/explorer.tsx'
import { ExtensionFileActions } from '../extensions/extensions.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { useRail } from '../shell/rail.ts'
import { RailToggle } from '../shell/railToggle.tsx'
import { ConversationDay } from './ConversationDay.tsx'
import { ConversationHeader } from './ConversationHeader.tsx'
import { ConversationRail } from './ConversationRail.tsx'
import { monthDay } from './dayLabels.ts'
import { useConversation } from './useConversation.ts'

/** How far below the top of the column a day's heading counts as the day in view. */
const IN_VIEW = 150

export function ConversationMain({ ymd, slug, go }: { ymd: string; slug: string; go: (to: string) => void }) {
  const { view, missing } = useConversation(ymd, slug)
  // The day this address names: the opened one, or another day of a thread already on the page.
  const opened = view?.days.find((day) => day.day === ymd && day.path.endsWith(`/${slug}.md`)) ?? null
  const ready = view !== null && opened !== null
  const { open: railOpen, toggle: toggleRail } = useRail(`${ymd}/${slug}`)
  const [scale] = useDocScale()
  const scrollRef = useRef<HTMLDivElement>(null)
  const [current, setCurrent] = useState<string | null>(null)
  const title = view?.title ?? `Message · ${ymd}`
  useEffect(() => {
    document.title = `sky · ${title}`
  }, [title])

  const sections = () => [...(scrollRef.current?.querySelectorAll<HTMLElement>('[data-day-path]') ?? [])]

  /** The day whose heading has reached the top of the column; at the very end, the last day. */
  const mark = () => {
    const scroller = scrollRef.current
    const days = sections()
    if (!scroller || days.length === 0) return
    const line = scroller.getBoundingClientRect().top + IN_VIEW
    let at = days[0]!
    for (const day of days) if (day.getBoundingClientRect().top <= line) at = day
    if (scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2)
      at = days.at(-1)!
    setCurrent(at.dataset.dayPath ?? null)
  }

  // Opened from a day's link, the page starts on that day; the earlier days are above it.
  const openedPath = opened?.path ?? null
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || !openedPath) return
    const section = sections().find((day) => day.dataset.dayPath === openedPath)
    const top =
      section && section !== sections()[0]
        ? section.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
        : 0
    scroller.scrollTo(0, top)
    mark()
    // Once per address, when its day is on the page: a later refresh must not move the reader.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [ymd, slug, openedPath])

  const day = `/${ymd}`
  const file = opened?.path ?? ''
  // A followed thread often files every day under one summary: then it says nothing about a day.
  const telling = new Set(view?.days.map((each) => each.summary)).size > 1
  return (
    <div className="sky-main sky-main-rail" data-rail={railOpen ? 'open' : 'closed'}>
      <div className="sky-doc-column">
        <header className="sky-head">
          <span className="sky-title sky-crumbs">
            <span className="sky-crumb-dirs">
              <a className="sky-crumb" href={day} onClick={(event) => inPlace(event, () => go(day))}>
                {monthDay(ymd)}
              </a>
              <span className="sky-crumb-sep">›</span>
            </span>
            <span className="sky-crumb-name">{ready ? view.title : 'Message'}</span>
          </span>
          {ready && (
            <nav className="sky-tabs">
              {view.link && (
                <Button component="a" size="sm" href={view.link} target="_blank" rel="noreferrer">
                  {view.medium.toLowerCase() === 'slack' ? 'Open in Slack' : 'Open original'}
                </Button>
              )}
              <ExtensionFileActions file={file} />
              {/* Editing belongs to the explorer, where the file is shown as written. */}
              <Button size="sm" onClick={() => go(`${fileHref(file)}?edit`)}>
                Edit
              </Button>
              {!railOpen && <RailToggle open={false} onClick={toggleRail} />}
              <Menu position="bottom-end" shadow="md" width={220}>
                <Menu.Target>
                  <ActionIcon size="lg" aria-label="More">
                    ⋯
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item onClick={() => go(fileHref(file))}>Open in Explorer</Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </nav>
          )}
        </header>
        <div className="sky-scroll sky-conv-scroll" ref={scrollRef} onScroll={mark}>
          {missing ? (
            <div className="sky-blank">
              <p>
                There is no message called <code>{slug}</code> on {monthDay(ymd)}.
              </p>
            </div>
          ) : ready ? (
            <article
              className="sky-doc sky-conv"
              data-days={view.days.length > 1 ? 'several' : 'one'}
              style={{ '--sky-doc-scale': scale } as CSSProperties}
            >
              <ConversationHeader view={view} navigate={go} />
              {view.days.map((each) => (
                <ConversationDay
                  key={each.path}
                  day={each}
                  // A day says what it was about when the days differ, unless that only repeats the page's title.
                  gist={telling && each.summary !== view.title ? each.summary : null}
                  pair={view.people.length === 1}
                  navigate={go}
                />
              ))}
            </article>
          ) : null}
        </div>
      </div>
      {ready && railOpen ? (
        <ConversationRail view={view} current={current} telling={telling} navigate={go} onToggle={toggleRail} />
      ) : null}
    </div>
  )
}
