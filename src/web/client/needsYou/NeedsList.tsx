import { useCallback, useEffect, useRef, useState } from 'react'
import {
  type AsideReason,
  type Need,
  NEED_KINDS,
  type NeedsYouReport,
} from '../../../service/handler/needsYou/types.ts'
import type { Settled } from './dialog.ts'
import { FailedCheck } from './FailedCheck.tsx'
import { FirstVisit } from './FirstVisit.tsx'
import { Fold } from './Fold.tsx'
import { Foot } from './Foot.tsx'
import { Glance } from './Glance.tsx'
import { HandledRows } from './HandledRows.tsx'
import { NeedDialog } from './NeedDialog.tsx'
import { needHref, NEEDS_YOU_HREF } from './routes.ts'
import { Row } from './Row.tsx'
import { Section } from './Section.tsx'
import type { NeedsYou } from './useNeedsYou.ts'
import { usePlaces } from './usePlaces.ts'
import { glance, KIND_TITLE, outdated, restUntil, urgentTitle } from './words.ts'

/** Undone, a thing is open again. Put away, it comes back to the page. */
const WAY_BACK: Record<AsideReason, string> = {
  done: 'Undo',
  today: 'Undo',
  later: 'Bring back',
  'not-mine': 'Bring back',
  'not-promised': 'Bring back',
}

/**
 * The page once Sky knows what is on it: what can't wait first, then everything else, folded under one
 * line for as long as something can't wait. A row opens its work on its own, over the list.
 */
export function NeedsList({
  open,
  needsYou,
  report,
  unconnected,
  navigate,
  onAsk,
}: {
  open: string | null
  needsYou: NeedsYou
  report: NeedsYouReport
  unconnected: boolean
  navigate: (to: string, replace?: boolean) => void
  onAsk: (words: string) => void
}) {
  const { rows, marks, settle, reopen } = usePlaces(report)
  const live = rows.filter(({ id }) => !marks[id])
  const urgent = rows.filter((need) => need.urgent)
  const sections = [
    ...NEED_KINDS.map((kind) => ({
      title: KIND_TITLE[kind],
      rows: rows.filter((need) => !need.urgent && need.via !== 'agents' && need.kind === kind),
    })),
    { title: 'From Agents', rows: rows.filter((need) => !need.urgent && need.via === 'agents') },
  ].filter((section) => section.rows.length > 0)
  const rest = live.filter((need) => !need.urgent)
  const counts = { urgent: live.length - rest.length, rest: rest.length, until: restUntil(rest, report.today) }
  const failed = report.failed.length > 0
  const state = unconnected
    ? 'unconnected'
    : failed
      ? 'failed'
      : !report.begun
        ? 'unbegun'
        : report.reading > 0 || outdated(report)
          ? 'reading'
          : 'ok'
  const clear = rows.length === 0 && state === 'ok'

  // The open thing stays as it was when it was opened, whatever the list learns meanwhile. Saving an
  // older version is refused, so nobody settles something they haven't seen.
  const [held, setHeld] = useState<Need | null>(null)
  const [picked, setPicked] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const found = live.find(({ id }) => id === open)
  if (open === null ? held : found && held?.id !== open) setHeld(open === null ? null : found!)
  const shown = held?.id === open && held && (saving || !marks[held.id]) ? held : null
  const pushed = useRef(false)
  // What is open right now, for work that finishes after the person has closed it or left the page.
  const opened = useRef<string | null>(null)
  useEffect(() => {
    opened.current = open
    if (open === null) pushed.current = false
    return () => {
      opened.current = null
    }
  }, [open])

  const openNeed = useCallback(
    (need: Need, at?: number) => {
      pushed.current = true
      setPicked(at ?? null)
      navigate(needHref(need.id))
    },
    [navigate],
  )
  const close = useCallback(() => {
    setPicked(null)
    // Back leads to the list when the thing was opened from it.
    if (pushed.current) history.back()
    else navigate(NEEDS_YOU_HREF, true)
    pushed.current = false
  }, [navigate])

  const { reload, setAside, bringBack } = needsYou
  const settled = useCallback(
    (says: string, href?: string) => {
      if (!held) return
      settle(held, { says: { text: says, names: held.line.names }, href })
      if (opened.current === held.id) close()
      // A reply went to the newest message. It answers the ones that asked the same before it.
      if (held.type === 'message' && held.repeats) void setAside(held, 'done').catch(reload)
      else void reload()
    },
    [held, settle, close, setAside, reload],
  )
  const putAside = async (how: AsideReason, says: string, undo?: () => Promise<unknown>) => {
    if (!held) return
    const { id, line } = held
    const mark: Settled = {
      says: { text: says, names: line.names },
      away: how !== 'done' && how !== 'today',
      undo: {
        label: WAY_BACK[how],
        run: async () => {
          await undo?.()
          await bringBack(id)
          reopen(id)
        },
      },
    }
    // The row says so before the list is read again, so it never leaves its place in between.
    settle(held, mark)
    setSaving(true)
    try {
      await setAside(held, how)
    } catch (error) {
      reopen(id)
      throw error
    } finally {
      setSaving(false)
    }
    if (opened.current === id) close()
  }

  const first = urgent.find(({ id }) => !marks[id])
  // The reply dialog steps from one message to the next in the order the page shows them.
  const messages = [urgent, ...sections.map((section) => section.rows)]
    .flat()
    .flatMap((need) => (need.type === 'message' && !marks[need.id] ? [need.message] : []))
  return (
    <>
      <header className="sky-ny-head">
        <h1>Needs You</h1>
        <Glance>{glance(counts, state)}</Glance>
        {report.reading > 0 && live.length > 0 && (
          <p className="sky-ny-next" role="status">
            {report.reading === 1 ? 'Sky is reading one more.' : `Sky is reading ${report.reading} more.`}
          </p>
        )}
      </header>

      {failed && <FailedCheck failed={report.failed} check={needsYou.check} navigate={navigate} />}
      {unconnected && <FirstVisit navigate={navigate} />}

      {urgent.length > 0 && (
        <section className="sky-ny-group" data-first data-urgent data-clear={counts.urgent === 0 || undefined}>
          <h2 className="sky-ny-ghead">{urgentTitle(urgent, report.today)}</h2>
          {urgent.map((need) => (
            <Row
              key={need.id}
              need={need}
              settled={marks[need.id]}
              first={need === first}
              open={openNeed}
              navigate={navigate}
            />
          ))}
        </section>
      )}
      <Fold
        folds={urgent.length > 0 && sections.length > 0}
        counts={counts}
        openInside={shown !== null && !shown.urgent}
        busy={open !== null}
      >
        {sections.map((section, index) => (
          <Section
            key={section.title}
            title={section.title}
            rows={section.rows}
            marks={marks}
            index={index}
            open={openNeed}
            navigate={navigate}
          />
        ))}
        {clear && report.handled.length > 0 && (
          <section className="sky-ny-group">
            <h2 className="sky-ny-ghead">Handled by Sky</h2>
            <HandledRows handled={report.handled} navigate={navigate} />
          </section>
        )}
      </Fold>
      {failed && rows.length === 0 && <p className="sky-ny-next">In what Sky could read, nothing needs you.</p>}

      {!unconnected && <Foot needsYou={needsYou} handledAbove={clear} onAsk={onAsk} navigate={navigate} />}

      {shown && (
        <NeedDialog
          key={shown.id}
          need={shown}
          today={report.today}
          waiting={messages}
          picked={picked}
          close={close}
          navigate={navigate}
          settled={settled}
          setAside={putAside}
          select={(message) => {
            const next = live.find((need) => need.type === 'message' && need.message.id === message.id)
            if (!next) return
            setPicked(null)
            setHeld(next)
            if (next.id !== open) navigate(needHref(next.id), true)
          }}
        />
      )}
    </>
  )
}
