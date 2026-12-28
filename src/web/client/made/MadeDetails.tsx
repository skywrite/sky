import { Button } from '@mantine/core'
import { useEffect, useState } from 'react'
import { slidesHref } from '../apps/routes.ts'
import { chatHref } from '../chat/routes.ts'
import { fileHref as explorerHref } from '../explorer/explorer.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { popOutDeck } from '../views/deckSync.ts'
import { madeApi } from './api.ts'
import { type MadeItem, openHref, removeLabel } from './items.ts'
import { kindFacts, kindLine, skyAppTargetOf } from './kinds.ts'
import { MadePreview } from './MadePreview.tsx'
import { PlayButton } from './PlayButton.tsx'
import { trackOf } from './player.ts'
import type { ReferenceItem } from './reference/items.ts'
import './MadeDetails.css'

/** A mission's instructions can run long; past this they fold. */
const BRIEF_FOLDS_AT = 420
/** A file changed many times shows its latest changes; the rest are counted. */
const HISTORY_SHOWN = 6

/** "today at 9:14", "on Thursday 3 Dec at 14:12". */
function whenPhrase(dayLabel: string, time: string): string {
  if (dayLabel === 'Today' || dayLabel === 'Yesterday') return `${dayLabel.toLowerCase()} at ${time}`
  return `on ${dayLabel} at ${time}`
}

/**
 * One made thing in full: a look at it, the ways to open it, the words that asked for it, what it
 * was made from, who it is for, its earlier makes, where it is kept, and the way to delete it.
 */
export function MadeDetails({
  item,
  kept,
  live,
  finder,
  navigate,
  onKeep,
  onSeeKept,
  onDelete,
}: {
  item: MadeItem
  /** The reference file it was kept as, if it was */
  kept: ReferenceItem | undefined
  /** The chat that made it is still open as a thread */
  live: boolean
  /** This screen is on the Mac itself: it can show a file in the Finder and copy it to the Desktop */
  finder: boolean
  navigate: (to: string) => void
  /** Keep it in Reference Files, to start the next one from */
  onKeep: () => void
  onSeeKept: (kept: ReferenceItem) => void
  /** Take the thing off the list; a file on this Mac goes to the Trash */
  onDelete: () => void
}) {
  const facts = kindFacts(item.kind, item.url)
  // A podcast is played here, not opened in a tab of its own.
  const track = trackOf(item)
  const open = track ? null : openHref(item)
  const appTarget = skyAppTargetOf(open)
  const openTarget = appTarget && item.kind === 'slides' && !appTarget.ownerKey ? slidesHref(appTarget.slug) : open
  const chat =
    item.chat?.thread && live
      ? `/thread/${encodeURIComponent(item.chat.thread)}?returnTo=chat`
      : item.chat?.saved
        ? (chatHref(item.chat.saved) ?? explorerHref(item.chat.saved))
        : null
  // Something new can start from what can be looked at: not from an episode, an internal Sky App, nor a gone file.
  const keepable = !track && !appTarget && Boolean(item.url || item.file?.present)
  const [whole, setWhole] = useState(false)
  const [trouble, setTrouble] = useState('')
  const [copied, setCopied] = useState('')
  const [poppingOut, setPoppingOut] = useState(false)
  // Another thing's details start folded and without the last one's trouble.
  useEffect(() => {
    setWhole(false)
    setTrouble('')
    setCopied('')
    setPoppingOut(false)
  }, [item.id])

  const handlePopOut = async () => {
    if (!appTarget || poppingOut) return
    setPoppingOut(true)
    setTrouble('')
    try {
      const result = await popOutDeck({
        slug: appTarget.slug,
        ownerKey: appTarget.ownerKey,
        ...(item.kind === 'slides' && !appTarget.ownerKey ? { kind: 'slides' as const } : {}),
      })
      if (!result.ok && result.error) setTrouble(result.error)
    } catch (problem) {
      setTrouble(problem instanceof Error ? problem.message : 'Could not pop out deck.')
    } finally {
      setPoppingOut(false)
    }
  }

  const reveal = () => {
    setTrouble('')
    madeApi(`/reveal/${encodeURIComponent(item.id)}`, {}).catch((problem: Error) => setTrouble(problem.message))
  }
  const copy = () => {
    setTrouble('')
    setCopied('')
    madeApi<{ copied: string[] }>(`/copy/${encodeURIComponent(item.id)}`, {})
      .then((answer) => setCopied(`Copied to the Desktop as ${answer.copied.join(', ')}.`))
      .catch((problem: Error) => setTrouble(problem.message))
  }
  const dayFiles = item.file?.folder ?? null
  const brief = item.brief ?? ''
  const folded = !whole && brief.length > BRIEF_FOLDS_AT

  return (
    <>
      <MadePreview key={item.id} item={item} />
      <h2 className="sky-made-rail-title">{item.title}</h2>
      <p className="sky-made-rail-kind">
        {kindLine(item.kind, item.detail, item.url)}. {item.history.length > 0 ? 'Last changed' : 'Made'}{' '}
        {whenPhrase(item.dayLabel, item.time)}.
      </p>
      {(track || open || chat || kept || keepable) && (
        <div className="sky-made-acts">
          {track && <PlayButton track={track} />}
          {openTarget &&
            (appTarget ? (
              <Button
                component="a"
                href={openTarget}
                variant="primary"
                size="sm"
                onClick={(event) => inPlace(event, () => navigate(openTarget))}
              >
                {facts.open}
              </Button>
            ) : (
              <Button component="a" href={openTarget} target="_blank" rel="noreferrer" variant="primary" size="sm">
                {item.url ? facts.open : 'Open'}
              </Button>
            ))}
          {appTarget && item.kind === 'slides' && (
            <Button size="sm" loading={poppingOut} onClick={() => void handlePopOut()}>
              Pop out
            </Button>
          )}
          {kept ? (
            <Button size="sm" onClick={() => onSeeKept(kept)}>
              See in Reference Files
            </Button>
          ) : (
            keepable && (
              <Button size="sm" onClick={onKeep}>
                Keep for reuse
              </Button>
            )
          )}
          {chat && (
            <Button component="a" href={chat} size="sm" onClick={(event) => inPlace(event, () => navigate(chat))}>
              Open the chat
            </Button>
          )}
        </div>
      )}
      {appTarget && trouble && (
        <p className="sky-made-why" role="alert">
          {trouble}
        </p>
      )}

      {item.ask && (
        <section className="sky-made-sec">
          <h3>You asked</h3>
          <p className="sky-made-asked">“{item.ask}”</p>
          {item.chat && !chat && (
            <p>{item.chat.gone ? 'The chat it came from was deleted.' : 'The chat it came from was not kept.'}</p>
          )}
        </section>
      )}
      {!item.ask && brief && (
        <section className="sky-made-sec">
          <h3>What Sky was asked to make</h3>
          <p className="sky-made-asked">{folded ? `${brief.slice(0, BRIEF_FOLDS_AT).trimEnd()}…` : brief}</p>
          {brief.length > BRIEF_FOLDS_AT && (
            <button type="button" className="sky-showlink" onClick={() => setWhole(!whole)}>
              {whole ? 'Show less' : 'Show all of it'}
            </button>
          )}
        </section>
      )}

      {item.from.length > 0 && (
        <section className="sky-made-sec">
          <h3>Made From</h3>
          <ul className="sky-made-from">
            {item.from.map((source) => (
              <li key={`${source.label} ${source.href ?? ''}`}>
                {source.href ? (
                  <a href={source.href} target="_blank" rel="noreferrer">
                    {source.label}
                  </a>
                ) : (
                  source.label
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {item.about.length > 0 && (
        <section className="sky-made-sec">
          <h3>For</h3>
          <div className="sky-made-for">
            {item.about.map((name) => (
              <span key={name} className="sky-chip sky-chip-sm">
                {name}
              </span>
            ))}
          </div>
        </section>
      )}

      {item.history.length > 0 && (
        <section className="sky-made-sec">
          <h3>Before This</h3>
          <ul className="sky-made-from">
            {item.history.slice(0, HISTORY_SHOWN).map((touch, index) => (
              // Two changes can share a minute: their place in the list tells them apart.
              // eslint-disable-next-line react/no-array-index-key -- the history is rebuilt whole and never reordered in place
              <li key={`${touch.created} ${index}`}>
                {touch.action === 'created' ? 'Made' : 'Changed'} {whenPhrase(touch.dayLabel, touch.time)}
              </li>
            ))}
            {item.history.length > HISTORY_SHOWN && (
              <li>and {item.history.length - HISTORY_SHOWN} times before that</li>
            )}
          </ul>
        </section>
      )}

      <section className="sky-made-sec">
        <h3>Kept</h3>
        {item.url ? (
          <p>{appTarget && item.kind === 'slides' ? 'Saved in Sky.' : `In ${facts.home ?? 'its own app'}.`}</p>
        ) : item.file?.present ? (
          <>
            <p>Saved to {item.file.place}.</p>
            <div className="sky-made-kept">
              {finder && (
                <button type="button" className="sky-showlink" onClick={reveal}>
                  Show in Finder
                </button>
              )}
              {dayFiles && (
                <a
                  className="sky-showlink"
                  href={dayFiles}
                  onClick={(event) => inPlace(event, () => navigate(dayFiles))}
                >
                  Open the day's files
                </a>
              )}
              {finder && item.file.place !== 'the Desktop' && (
                <button type="button" className="sky-showlink" onClick={copy}>
                  Copy to the Desktop
                </button>
              )}
            </div>
            {copied && <p role="status">{copied}</p>}
            {trouble && (
              <p className="sky-made-why" role="alert">
                {trouble}
              </p>
            )}
          </>
        ) : item.file ? (
          <p>Sky saved it to {item.file.place}. It is not there any more: it was moved or deleted.</p>
        ) : (
          <p>Sky has no address or file for it.</p>
        )}
        {item.note && (
          <p>
            <a
              className="sky-showlink"
              href={explorerHref(item.note)}
              onClick={(event) => inPlace(event, () => navigate(explorerHref(item.note!)))}
            >
              Sky's note about it →
            </a>
          </p>
        )}
        <button type="button" className="sky-showlink sky-made-delete" onClick={onDelete}>
          {removeLabel(item, Boolean(kept))}
        </button>
      </section>
    </>
  )
}
