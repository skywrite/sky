import { Button } from '@mantine/core'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { ThreadSummary } from '../day/day.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { useNarrowLayout } from '../shell/useNarrowLayout.ts'
import { useSlideThemes } from '../views/slideThemes.ts'
import { madeApi } from './api.ts'
import { askedItem, filterItems, filtersOf, madeHref, type MadeItem, removedLine } from './items.ts'
import { FILTER_LABELS, kindFacts, type MadeFilter } from './kinds.ts'
import { MadeDetails } from './MadeDetails.tsx'
import { MadeEmpty } from './MadeEmpty.tsx'
import { MadeFrame, type MadeFrameProps } from './MadeFrame.tsx'
import { MadeList } from './MadeList.tsx'
import { keptFrom, type ReferenceItem } from './reference/items.ts'
import type { ReferenceList } from './reference/list.ts'
import { RecentRow } from './reference/RecentRow.tsx'
import { markSeen, readSeen } from './seen.ts'
import { THEMES_PAGE } from './themes/routes.ts'
import { useMade } from './useMade.ts'
import type { Say } from './useNotice.ts'
import { usePlayer } from './usePlayer.ts'
import './MadeMain.css'

/**
 * Sky Made: everything Sky has made, each thing with the words that asked for it, under the reference
 * files the next one can start from. Picking a thing shows its details beside the list, or in a sheet
 * on a phone. `?item=` names the picked thing, so a chat can point at what it made.
 */
export function MadeMain({
  search,
  threads,
  navigate,
  onChat,
  onAsk,
  wide,
  references,
  reference,
  details,
  onReference,
  onAllReferences,
  onSeeReference,
  onKeep,
  say,
  clear,
  frame,
}: {
  search: string
  /** The live chats, to tell a thing's chat that is still open from one that has been filed */
  threads: ThreadSummary[]
  navigate: (to: string, replace?: boolean) => void
  /** Open the Chat page */
  onChat: () => void
  /** Start a chat with these words ready to send */
  onAsk: (ask: string) => void
  /** There is room for a side panel beside the list */
  wide: boolean
  references: ReferenceList
  /** The reference file picked in the row at the top */
  reference: ReferenceItem | undefined
  /** What the side panel says about a reference file */
  details: (item: ReferenceItem) => ReactNode
  onReference: (item: ReferenceItem, page: number) => void
  /** Go to the page with all of them */
  onAllReferences: () => void
  /** Show one on the page with all of them */
  onSeeReference: (item: ReferenceItem) => void
  /** Keep a made thing for reuse, by its id */
  onKeep: (made: string) => void
  say: Say
  clear: () => void
  frame: Pick<MadeFrameProps, 'rail' | 'adding' | 'notice' | 'onClose'>
}) {
  const { report, error, reload } = useMade()
  const slideThemes = useSlideThemes()
  const [filter, setFilter] = useState<MadeFilter>('all')
  const narrow = useNarrowLayout()

  // What was new when the page opened stays marked for this visit; opening the page is what marks it seen.
  const seen = useRef(readSeen()).current
  const newest = report?.items[0]?.created
  useEffect(() => {
    if (newest) markSeen(newest)
  }, [newest])

  const filters = report ? filtersOf(report.items) : []
  const active = filters.includes(filter) ? filter : 'all'
  const items = report ? filterItems(report.items, active) : []
  const pickedItem = report && !reference ? askedItem(report.items, search) : undefined
  // A wide screen always has a thing's details open beside the list: the newest, until one is picked.
  const selected = reference ? undefined : (pickedItem ?? (wide ? items[0] : undefined))

  const page = reference ? 'Reference Files' : 'Sky Made'
  const pickedTitle = (reference ?? pickedItem)?.title
  useEffect(() => {
    document.title = pickedTitle ? `sky · ${page} · ${pickedTitle}` : 'sky · Sky Made'
  }, [page, pickedTitle])

  // Over the list, the details show once a thing is asked for: by a press, or by the address the page
  // opened on. Folding them away afterwards stands.
  const pickedId = pickedItem?.id
  const { show } = frame.rail
  useEffect(() => {
    if (pickedId) show()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedId])
  const pick = (id: string) => {
    navigate(madeHref(id), true)
    show()
  }
  const dismiss = (id: string) => {
    void madeApi(`/dismiss/${encodeURIComponent(id)}`, {})
      .catch(() => {})
      .then(reload)
  }

  const player = usePlayer()
  const kept = (item: MadeItem) => keptFrom(references.items ?? [], item)
  const failed = (problem: unknown) => say((problem as Error).message, { tone: 'failed' })

  // Delete asks nothing first: the file goes to the Trash and the notice holds Undo.
  const remove = async (item: MadeItem) => {
    try {
      const answer = await madeApi<{ undo: string; trashed: number }>(`/delete/${encodeURIComponent(item.id)}`, {})
      const playing = player.track
      if (playing && (playing.id === item.id || playing.calls.some((call) => item.calls.includes(call)))) player.close()
      // The address names a thing only while that thing is there to show.
      if (pickedId === item.id) navigate('/made', true)
      say(removedLine(item, answer.trashed, kindFacts(item.kind, item.url).home, Boolean(kept(item))), {
        tone: 'removed',
        undo: () => void undo(answer.undo),
      })
    } catch (problem) {
      failed(problem)
    }
    await reload()
  }
  const undo = async (token: string) => {
    try {
      const answer = await madeApi<{ restored: 'all' | 'some' }>(`/undo/${encodeURIComponent(token)}`, {})
      if (answer.restored === 'all') clear()
      else say('Put back what could be. The rest is still in the Trash.', { tone: 'failed' })
    } catch (problem) {
      failed(problem)
    }
    await reload()
  }
  const liveThread = (thread: string | null | undefined) =>
    Boolean(thread && threads.some((each) => each.id === thread))
  const nothing = report && report.items.length === 0 && report.making.length === 0 && report.stopped.length === 0
  // Both lists open together: one landing above the other would push it down the page.
  const ready = Boolean((report || error) && (references.items || references.error))

  return (
    <MadeFrame
      {...frame}
      crumbs={[{ label: 'Chat', onClick: onChat }]}
      name="Sky Made"
      action={
        <Button
          component="a"
          href={THEMES_PAGE}
          variant="subtle"
          size="xs"
          onClick={(event) => inPlace(event, () => navigate(THEMES_PAGE))}
        >
          {slideThemes.themes.length > 0 ? `Slide Themes (${slideThemes.themes.length})` : 'Slide Themes'}
        </Button>
      }
      dropWords="Drop to keep it in Reference Files"
      side={
        reference
          ? details(reference)
          : selected && (
              <MadeDetails
                item={selected}
                kept={kept(selected)}
                live={liveThread(selected.chat?.thread)}
                finder={!narrow}
                navigate={navigate}
                onKeep={() => onKeep(selected.id)}
                onSeeKept={onSeeReference}
                onDelete={() => void remove(selected)}
              />
            )
      }
      asked={Boolean(reference ?? pickedItem)}
    >
      <div className="sky-col sky-made-col">
        {!ready ? (
          <p className="sky-made-none" role="status">
            Reading what Sky has made…
          </p>
        ) : (
          <>
            <RecentRow
              list={references}
              pickedId={reference?.id}
              onPick={onReference}
              onAll={onAllReferences}
              onAddFile={frame.adding.pick}
            />
            {error && (
              <div className="sky-made-trouble" role="alert">
                <p>{error}</p>
                <Button onClick={() => void reload()}>Try again</Button>
              </div>
            )}
            {nothing && <MadeEmpty onAsk={onAsk} />}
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
                isKept={(item) => Boolean(kept(item))}
                onPick={pick}
                onDelete={(item) => void remove(item)}
                onDismiss={dismiss}
                navigate={navigate}
              />
            )}
          </>
        )}
      </div>
    </MadeFrame>
  )
}
