import { useCallback, useState } from 'react'
import {
  DEALT,
  type SettleWay,
  WAITING_GROUPS,
  type WaitingReport,
  type WaitingRow,
} from '../../../service/handler/waitingOn/types.ts'
import { shortLabel } from '../day/dayFiles.tsx'
import { Chevron } from '../needsYou/Chevron.tsx'
import type { Settled } from '../needsYou/dialog.ts'
import { FailedCheck } from '../needsYou/FailedCheck.tsx'
import { FirstVisit } from '../needsYou/FirstVisit.tsx'
import { Glance } from '../needsYou/Glance.tsx'
import { Names } from '../needsYou/Names.tsx'
import { Quiet } from '../needsYou/Quiet.tsx'
import { NEEDS_YOU_HREF } from '../needsYou/routes.ts'
import { useOpenRow } from '../needsYou/useOpenRow.ts'
import { inPlace } from '../shell/inPlace.ts'
import { waitingHref, WAITING_ON_HREF } from './routes.ts'
import { useGlide } from './useGlide.ts'
import type { WaitingOn } from './useWaitingOn.ts'
import { useWaitingPlaces } from './useWaitingPlaces.ts'
import { WaitingDialog } from './WaitingDialog.tsx'
import { WaitingFoot } from './WaitingFoot.tsx'
import { WaitingRowLine } from './WaitingRowLine.tsx'
import { WaitingSection } from './WaitingSection.tsx'
import { countsOf, glance, GROUP_TITLE } from './words.ts'

const fill = (says: string, { who, what }: WaitingRow) => says.replace('{who}', () => who).replace('{what}', () => what)

/** What a row says once the owner is done with it here. */
const SETTLED: Record<SettleWay, (row: WaitingRow) => string> = {
  have: (row) => fill(DEALT.have, row),
  drop: (row) => fill(DEALT.drop, row),
  tomorrow: ({ line }) => `${line.text} Comes back tomorrow.`,
  week: ({ line }) => `${line.text} Comes back Monday.`,
}

/** The page once Sky knows what is on it: what has slipped, what came back, and all that can be left alone. */
export function WaitingList({
  open,
  waitingOn,
  report,
  unconnected,
  navigate,
}: {
  open: string | null
  waitingOn: WaitingOn
  report: WaitingReport
  unconnected: boolean
  navigate: (to: string, replace?: boolean) => void
}) {
  const { rows, marks, mark } = useWaitingPlaces(report)
  const [byPerson, setByPerson] = useState(false)
  const { list, glide } = useGlide<HTMLDivElement>(byPerson)
  const [saving, setSaving] = useState(false)
  const live = rows.filter(({ id }) => !marks[id])
  const { shown, isOpen, openRow, closeRow } = useOpenRow({
    open,
    live,
    list: WAITING_ON_HREF,
    hrefOf: waitingHref,
    keep: (row) => saving || !marks[row.id],
    navigate,
  })
  const openIt = useCallback(({ id, href }: WaitingRow) => (href ? navigate(href) : openRow(id)), [navigate, openRow])

  const { looking, checked, stopped, stuck } = report
  // A check that is running may still get what the last one could not.
  const failed = looking
    ? []
    : stopped
      ? [{ source: 'Sky', says: 'Sky stopped before it had read everything.' }]
      : report.failed
  const state = unconnected ? 'unconnected' : failed.length ? 'failed' : checked === null ? 'first' : 'ok'

  const done = async (row: WaitingRow, settled: Settled, work: () => Promise<void>) => {
    // The row says so before the list is read again, so it never leaves its place in between.
    mark(row.id, settled)
    setSaving(true)
    try {
      await work()
    } catch (error) {
      mark(row.id, undefined)
      throw error
    } finally {
      setSaving(false)
    }
    if (isOpen(row.id)) closeRow()
  }
  const settle = (row: WaitingRow, how: SettleWay) => {
    const away = how !== 'have'
    const undo = {
      label: away ? 'Bring back' : 'Undo',
      run: async () => {
        await waitingOn.bringBack(row.id)
        mark(row.id, undefined)
      },
    }
    const says = { text: SETTLED[how](row), names: row.line.names }
    return done(row, { says, away, undo }, () => waitingOn.settle(row, how))
  }
  const nudged = (row: WaitingRow) => {
    // Sent is sent: there is no way back, and no button for one.
    mark(row.id, { says: { text: fill(DEALT.nudge, row), names: row.line.names } })
    if (isOpen(row.id)) closeRow()
    void waitingOn.reload()
  }

  const sorted = [...rows].sort((a, b) => a.who.localeCompare(b.who))
  return (
    <>
      <header className="sky-ny-head sky-wo-head">
        <div>
          <h1>Waiting On</h1>
          <Glance>{glance(countsOf(report.rows), state)}</Glance>
          {state === 'first' && (
            <p className="sky-ny-next" role="status">
              {report.reached
                ? `It has reached ${shortLabel(report.reached)}.`
                : 'This takes a few minutes. What it finds shows up here.'}
            </p>
          )}
        </div>
        {rows.length > 1 && (
          <Quiet
            small
            aria-pressed={byPerson}
            onClick={() => {
              glide()
              setByPerson(!byPerson)
            }}
          >
            By person
          </Quiet>
        )}
      </header>

      {failed.length > 0 && <FailedCheck failed={failed} check={waitingOn.check} navigate={navigate} />}
      {unconnected && <FirstVisit navigate={navigate} />}

      <div ref={list}>
        {byPerson ? (
          <section className="sky-ny-group sky-wo-bare" data-first>
            {sorted.map((row, index) => (
              <WaitingRowLine
                key={row.id}
                row={row}
                settled={marks[row.id]}
                same={sorted[index - 1]?.who === row.who}
                open={openIt}
                navigate={navigate}
              />
            ))}
          </section>
        ) : (
          WAITING_GROUPS.map((group) => {
            const mine = rows.filter((row) => row.group === group)
            const waits = group === 'off' ? stuck : null
            if (mine.length === 0 && !waits) return null
            return (
              <div key={group} className="sky-wo-part">
                {mine.length > 0 && (
                  <WaitingSection
                    title={GROUP_TITLE[group]}
                    rows={mine}
                    marks={marks}
                    urgent={group === 'off'}
                    open={openIt}
                    navigate={navigate}
                  />
                )}
                {/* Their question is on Needs You, and counts there. */}
                {waits && (
                  <div className="sky-ny-bar sky-wo-bar" onClick={() => navigate(NEEDS_YOU_HREF)}>
                    <span>
                      <Names line={waits} navigate={navigate} />
                    </span>
                    <a href={NEEDS_YOU_HREF} onClick={(event) => inPlace(event, () => navigate(NEEDS_YOU_HREF))}>
                      Needs You
                      <Chevron />
                    </a>
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      {!unconnected && <WaitingFoot waitingOn={waitingOn} navigate={navigate} />}

      {shown && (
        <WaitingDialog
          key={shown.id}
          row={shown}
          close={closeRow}
          settle={(how) => settle(shown, how)}
          bringBack={() =>
            waitingOn.bringBack(shown.id).then(() => {
              if (isOpen(shown.id)) closeRow()
            })
          }
          nudged={() => nudged(shown)}
          navigate={navigate}
        />
      )}
    </>
  )
}
