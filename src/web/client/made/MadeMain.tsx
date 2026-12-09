import { Button, Drawer } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useEffect, useRef, useState } from 'react'
import type { ThreadSummary } from '../day/day.tsx'
import { useRail } from '../shell/rail.ts'
import { RailToggle } from '../shell/railToggle.tsx'
import { useNarrowLayout } from '../shell/useNarrowLayout.ts'
import { madeApi } from './api.ts'
import { askedItem, filterItems, filtersOf, madeHref, type MadeItem, removedLine } from './items.ts'
import { FILTER_LABELS, kindFacts, type MadeFilter } from './kinds.ts'
import { MadeDetails } from './MadeDetails.tsx'
import { MadeEmpty } from './MadeEmpty.tsx'
import { MadeList } from './MadeList.tsx'
import { MadeRemoved } from './MadeRemoved.tsx'
import { markSeen, readSeen } from './seen.ts'
import { useMade } from './useMade.ts'
import { usePlayer } from './usePlayer.ts'
import './MadeMain.css'

/** Below this the details ride over the list; the shared rail folds at the same width. */
const RAIL_OVER_LIST = '(max-width: 1180px)'

/** How long the notice after a delete stays, with its Undo: the same as a deleted day file's. */
const NOTICE_MS = 8000

/** The notice after a delete: its sentence, and the handle that undoes it while there is one. */
interface Notice {
  key: number
  text: string
  undo: string | null
}

/**
 * Sky Made: everything Sky has made, each thing with the words that asked for it. Picking a thing
 * shows its details beside the list, or in a sheet on a phone. `?item=` names the picked thing, so
 * a chat can point at what it made.
 */
export function MadeMain({
  search,
  threads,
  navigate,
  onChat,
  onAsk,
}: {
  search: string
  /** The live chats, to tell a thing's chat that is still open from one that has been filed */
  threads: ThreadSummary[]
  navigate: (to: string, replace?: boolean) => void
  /** Open the Chat page */
  onChat: () => void
  /** Start a chat with these words ready to send */
  onAsk: (ask: string) => void
}) {
  const { report, error, reload } = useMade()
  const [filter, setFilter] = useState<MadeFilter>('all')
  const narrow = useNarrowLayout()
  const overlay = useMediaQuery(RAIL_OVER_LIST, undefined, { getInitialValueInEffect: false })
  const rail = useRail('made')

  // What was new when the page opened stays marked for this visit; opening the page is what marks it seen.
  const seen = useRef(readSeen()).current
  const newest = report?.items[0]?.created
  useEffect(() => {
    if (newest) markSeen(newest)
  }, [newest])

  const filters = report ? filtersOf(report.items) : []
  const active = filters.includes(filter) ? filter : 'all'
  const items = report ? filterItems(report.items, active) : []
  const pickedItem = report ? askedItem(report.items, search) : undefined
  // A wide screen always has a thing's details open beside the list: the newest, until one is picked.
  const selected = pickedItem ?? (narrow || overlay ? undefined : items[0])
  const railShown = !narrow && Boolean(selected) && rail.open

  const pickedTitle = pickedItem?.title
  useEffect(() => {
    document.title = pickedTitle ? `sky · Sky Made · ${pickedTitle}` : 'sky · Sky Made'
  }, [pickedTitle])

  // Over the list, the details show once a thing is asked for: by a press, or by the address the page opened on.
  const openedFor = useRef<string | null>(null)
  const pickedId = pickedItem?.id
  const { open: railOpen, toggle: toggleRail } = rail
  useEffect(() => {
    if (narrow || !overlay || !pickedId || openedFor.current === pickedId) return
    openedFor.current = pickedId
    if (!railOpen) toggleRail()
    // Only a newly asked-for thing opens the details; folding them away afterwards stands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [narrow, overlay, pickedId])
  const pick = (id: string) => {
    openedFor.current = id
    navigate(madeHref(id), true)
    if (!narrow && overlay && !rail.open) rail.toggle()
  }
  const dismiss = (id: string) => {
    void madeApi(`/dismiss/${encodeURIComponent(id)}`, {})
      .catch(() => {})
      .then(reload)
  }

  const player = usePlayer()
  const [notice, setNotice] = useState<Notice | null>(null)
  const notices = useRef(0)
  const say = (text: string, undo: string | null) => setNotice({ key: ++notices.current, text, undo })
  const noticeKey = notice?.key
  useEffect(() => {
    if (noticeKey === undefined) return
    const timer = setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [noticeKey])

  // Delete asks nothing first: the file goes to the Trash and the notice holds Undo.
  const remove = async (item: MadeItem) => {
    try {
      const answer = await madeApi<{ undo: string; trashed: number }>(`/delete/${encodeURIComponent(item.id)}`, {})
      const playing = player.track
      if (playing && (playing.id === item.id || playing.calls.some((call) => item.calls.includes(call)))) player.close()
      // The address names a thing only while that thing is there to show.
      if (pickedItem?.id === item.id) navigate('/made', true)
      say(removedLine(item, answer.trashed, kindFacts(item.kind).home), answer.undo)
    } catch (problem) {
      say((problem as Error).message, null)
    }
    await reload()
  }
  const undo = async (token: string) => {
    try {
      const answer = await madeApi<{ restored: 'all' | 'some' }>(`/undo/${encodeURIComponent(token)}`, {})
      if (answer.restored === 'all') setNotice(null)
      else say('Put back what could be. The rest is still in the Trash.', null)
    } catch (problem) {
      say((problem as Error).message, null)
    }
    await reload()
  }
  const liveThread = (thread: string | null | undefined) =>
    Boolean(thread && threads.some((each) => each.id === thread))
  const nothing = report && report.items.length === 0 && report.making.length === 0 && report.stopped.length === 0

  return (
    <div className="sky-main sky-main-rail sky-made" data-rail={railShown ? 'open' : 'closed'}>
      <div className="sky-doc-column">
        <header className="sky-head">
          <span className="sky-title sky-crumbs">
            <span className="sky-crumb-dirs">
              <button type="button" className="sky-crumb" onClick={onChat}>
                Chat
              </button>
              <span className="sky-crumb-sep">›</span>
            </span>
            <span className="sky-crumb-name">Sky Made</span>
          </span>
          {!narrow && selected && !rail.open && (
            <nav className="sky-tabs">
              <RailToggle open={false} onClick={rail.toggle} />
            </nav>
          )}
        </header>
        <div className="sky-scroll">
          {nothing ? (
            <MadeEmpty onAsk={onAsk} />
          ) : (
            <div className="sky-col sky-made-col">
              {!report && !error && (
                <p className="sky-made-none" role="status">
                  Reading what Sky has made…
                </p>
              )}
              {error && (
                <div className="sky-made-trouble" role="alert">
                  <p>{error}</p>
                  <Button onClick={() => void reload()}>Try again</Button>
                </div>
              )}
              {filters.length > 0 && (
                <div className="sky-made-filter" role="group" aria-label="Show">
                  {filters.map((entry) => (
                    <button key={entry} type="button" aria-pressed={active === entry} onClick={() => setFilter(entry)}>
                      {FILTER_LABELS[entry]}
                    </button>
                  ))}
                </div>
              )}
              {report && (
                <MadeList
                  items={items}
                  making={report.making}
                  stopped={report.stopped}
                  picked={selected?.id ?? null}
                  seen={seen}
                  onPick={pick}
                  onDelete={(item) => void remove(item)}
                  onDismiss={dismiss}
                  navigate={navigate}
                />
              )}
            </div>
          )}
        </div>
      </div>
      {railShown && selected && (
        <aside className="sky-rail sky-made-rail" aria-label="Details">
          <div className="sky-rail-head">
            <RailToggle open onClick={rail.toggle} />
          </div>
          <MadeDetails
            item={selected}
            live={liveThread(selected.chat?.thread)}
            finder
            navigate={navigate}
            onDelete={() => void remove(selected)}
          />
        </aside>
      )}
      {narrow && (
        <Drawer
          opened={Boolean(pickedItem)}
          onClose={() => navigate('/made', true)}
          position="bottom"
          size="auto"
          title="Details"
        >
          {pickedItem && (
            <div className="sky-made-sheet">
              <MadeDetails
                item={pickedItem}
                live={liveThread(pickedItem.chat?.thread)}
                finder={false}
                navigate={navigate}
                onDelete={() => void remove(pickedItem)}
              />
            </div>
          )}
        </Drawer>
      )}
      {notice && (
        <MadeRemoved
          key={notice.key}
          text={notice.text}
          onUndo={notice.undo ? () => void undo(notice.undo!) : undefined}
        />
      )}
    </div>
  )
}
