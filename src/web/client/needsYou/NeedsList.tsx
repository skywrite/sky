import { useCallback, useState } from 'react'
import {
  type AsideReason,
  type Need,
  NEED_KINDS,
  type NeedsYouReport,
} from '../../../service/handler/needsYou/types.ts'
import { byPriority, groupOf } from './agentRequests.ts'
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
import { useOpenRow } from './useOpenRow.ts'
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
 * Holds, deadlines and agent requests stay visible. Each item has one place, including after settlement.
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
  const { waiting = [], urgent = [], agents = [], later = [] } = Object.groupBy(rows, groupOf)
  const outstanding = (items: Need[]) => items.filter(({ id }) => !marks[id])
  const featured = [
    { title: 'Waiting on You', rows: waiting.sort(byPriority), group: 'waiting' },
    { title: urgentTitle(urgent, report.today), rows: urgent, group: 'urgent' },
    { title: 'From Agents', rows: agents.sort(byPriority), group: 'agents' },
  ].filter((section) => section.rows.length > 0)
  const sections = NEED_KINDS.map((kind) => ({
    title: KIND_TITLE[kind],
    rows: later.filter((need) => need.kind === kind),
  })).filter((section) => section.rows.length > 0)
  const rest = outstanding(later)
  const counts = {
    urgent: outstanding(urgent).length,
    agents: outstanding(waiting).length + outstanding(agents).length,
    rest: rest.length,
    until: restUntil(rest, report.today),
  }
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

  const [picked, setPicked] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const { held, shown, isOpen, openRow, closeRow, swap } = useOpenRow({
    open,
    live,
    list: NEEDS_YOU_HREF,
    hrefOf: needHref,
    keep: (need) => (need.type === 'browser' ? live.some((row) => row.id === need.id) : saving || !marks[need.id]),
    navigate,
  })
  const openNeed = useCallback(
    (need: Need, at?: number) => {
      setPicked(at ?? null)
      openRow(need.id)
    },
    [openRow],
  )
  const close = useCallback(() => {
    setPicked(null)
    closeRow()
  }, [closeRow])

  const { reload, setAside, bringBack } = needsYou
  const settled = useCallback(
    (says: string, href?: string, undo?: () => Promise<unknown>) => {
      if (!held) return
      const id = held.id
      settle(held, {
        says: { text: says, names: held.line.names },
        href,
        ...(undo
          ? {
              undo: {
                label: 'Undo',
                run: async () => {
                  await undo()
                  await reload()
                  reopen(id)
                },
              },
            }
          : {}),
      })
      if (isOpen(id)) close()
      // A reply went to the newest message. It answers the ones that asked the same before it.
      // Actions with their own undo (such as moving to Today) already cleared any repeats on the server.
      if (!undo && held.type === 'message' && held.repeats) void setAside(held, 'done').catch(reload)
      else void reload()
    },
    [held, settle, isOpen, close, setAside, reload, reopen],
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
    if (isOpen(id)) close()
  }

  const first = outstanding(urgent)[0]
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

      {featured.map(({ title, rows: items, group }, index) => {
        const count = outstanding(items).length
        return (
          <section
            key={group}
            className="sky-ny-group"
            data-first={index === 0 || undefined}
            data-urgent={group === 'urgent' || undefined}
            data-requests={group !== 'urgent' ? group : undefined}
            data-clear={count === 0 || undefined}
          >
            <h2 className="sky-ny-ghead">
              {title}
              {group !== 'urgent' && count > 0 && <span>{count}</span>}
            </h2>
            {items.map((need) => (
              <Row
                reload={reload}
                key={need.id}
                need={need}
                settled={marks[need.id]}
                first={need === first}
                open={openNeed}
                navigate={navigate}
              />
            ))}
          </section>
        )
      })}
      <Fold
        folds={featured.length > 0 && sections.length > 0}
        counts={counts}
        openInside={shown !== null && groupOf(shown) === 'later'}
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
            swap(next)
          }}
        />
      )}
    </>
  )
}
