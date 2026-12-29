import { useMediaQuery } from '@mantine/hooks'
import { useEffect, useState } from 'react'
import type { ThreadSummary } from '../day/day.tsx'
import { useRail } from '../shell/rail.ts'
import { useNarrowLayout } from '../shell/useNarrowLayout.ts'
import { MadeMain } from './MadeMain.tsx'
import { madeReferenceHref, REFERENCE_PAGE, referenceHref, type ReferenceItem, subjectsOf } from './reference/items.ts'
import { LargeView } from './reference/LargeView.tsx'
import { ReferenceDetails } from './reference/ReferenceDetails.tsx'
import { ReferencePage } from './reference/ReferencePage.tsx'
import { useAddFiles } from './reference/useAddFiles.ts'
import { useReferenceChanges } from './reference/useReferenceChanges.ts'
import { useReferences } from './reference/useReferences.ts'
import { isThemesPath, themeSlugOf, THEMES_PAGE } from './themes/routes.ts'
import { ThemesPage } from './themes/ThemesPage.tsx'
import { useNotice } from './useNotice.ts'

/** Below this the details ride over the list; the shared rail folds at the same width. */
const RAIL_OVER_LIST = '(max-width: 1180px)'

/** Whether an address is one of Sky Made's pages (`/made`, `/made/reference-files`, `/made/themes/*`). */
export const isMadePath = (path: string): boolean => path === '/made' || path === REFERENCE_PAGE || isThemesPath(path)

/**
 * Sky Made, and the page with every reference file in it. They share a frame, a side panel and one
 * notice. A picked reference file shows in the side panel of the page it was picked on.
 */
export function MadePages({
  path,
  search,
  threads,
  navigate,
  onChat,
  onAsk,
  onStart,
}: {
  path: string
  search: string
  /** The live chats, to tell a thing's chat that is still open from one that has been filed */
  threads: ThreadSummary[]
  navigate: (to: string, replace?: boolean) => void
  /** Open the Chat page */
  onChat: () => void
  /** Start a chat with these words ready to send */
  onAsk: (ask: string) => void
  /** Start a chat with this reference file attached */
  onStart: (item: ReferenceItem) => void
}) {
  const all = path === REFERENCE_PAGE
  const themesView = isThemesPath(path)
  const narrow = useNarrowLayout()
  const overlay = useMediaQuery(RAIL_OVER_LIST, undefined, { getInitialValueInEffect: false })
  const wide = !narrow && !overlay
  const rail = useRail('made')
  const { notice, say, clear } = useNotice(path)
  const list = useReferences(true)
  const changes = useReferenceChanges(say, clear)
  const id = new URLSearchParams(search).get(all ? 'item' : 'ref')
  const asked = list.items?.find((item) => item.id === id)
  const [startAt, setStartAt] = useState(0)
  const [large, setLarge] = useState<ReferenceItem | null>(null)

  // Over the list, the details show once a file is asked for: by a press, or by the address the page
  // opened on. Folding them away afterwards stands.
  const askedId = asked?.id
  const { show } = rail
  useEffect(() => {
    if (askedId) show()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askedId])

  const pick = (item: ReferenceItem, page: number) => {
    setStartAt(page)
    navigate(all ? referenceHref(item.id) : madeReferenceHref(item.id), true)
    show()
  }
  const adding = useAddFiles((files) => void changes.add(files))
  const start = (item: ReferenceItem) => {
    setLarge(null)
    onStart(item)
  }

  const details = (item: ReferenceItem) => (
    <ReferenceDetails
      item={item}
      startAt={item.id === askedId ? startAt : 0}
      subjects={subjectsOf(list.items ?? [])}
      finder={!narrow}
      navigate={navigate}
      onLarge={(page) => {
        setStartAt(page)
        setLarge(item)
      }}
      onStart={() => start(item)}
      onMove={(subject) => void changes.move(item, subject)}
      onRemove={() => {
        // The address names a file only while it is there to show.
        if (item.id === askedId) navigate(path, true)
        void changes.remove(item)
      }}
    />
  )
  const frame = {
    rail,
    adding,
    notice,
    onClose: () => navigate(themesView ? THEMES_PAGE : path, true),
  }

  return (
    <>
      {themesView ? (
        <ThemesPage
          askedSlug={themeSlugOf(path)}
          wide={wide}
          navigate={navigate}
          onMade={() => navigate('/made')}
          onChat={onChat}
          onAsk={onAsk}
          say={say}
          frame={frame}
        />
      ) : all ? (
        <ReferencePage
          list={list}
          asked={asked}
          wide={wide}
          details={details}
          onPick={pick}
          onMade={() => navigate('/made')}
          onChat={onChat}
          frame={frame}
        />
      ) : (
        <MadeMain
          search={search}
          threads={threads}
          navigate={navigate}
          onChat={onChat}
          onAsk={onAsk}
          wide={wide}
          references={list}
          reference={asked}
          details={details}
          onReference={pick}
          onAllReferences={() => navigate(referenceHref(askedId))}
          onSeeReference={(item) => {
            setStartAt(0)
            navigate(referenceHref(item.id))
          }}
          onKeep={(made) => void changes.keep(made)}
          say={say}
          clear={clear}
          frame={frame}
        />
      )}
      <LargeView item={large} startAt={startAt} onClose={() => setLarge(null)} onStart={start} />
    </>
  )
}
