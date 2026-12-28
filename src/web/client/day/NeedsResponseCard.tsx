import { ActionIcon, Button, Menu, Tooltip, UnstyledButton } from '@mantine/core'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import type { NeedsResponseItem } from '#lib/needsResponse/types.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { MoonBanner, type MoonBannerHandle } from '../moon/MoonBanner.tsx'
import { Moonrise } from '../moon/Moonrise.tsx'
import { useMoonrise } from '../moon/useMoonrise.ts'
import { ResponseScoreLink } from '../responseScore/ResponseScoreLink.tsx'
import { ScoreDots } from '../responseScore/ScoreDots.tsx'
import { Block, Cross, type DayData } from './day.tsx'
import { ItemHelpButton } from './dayItemHelp.tsx'
import { MissedRepliesDialog } from './MissedRepliesDialog.tsx'
import { ReplyActivity } from './ReplyActivity.tsx'
import { forgetReply, returningReply } from './replyChat.ts'
import { ReplyDialog } from './ReplyDialog.tsx'
import { ServiceLogo } from './ServiceLogo.tsx'
import { revealOpacity, useSwipeToDelete } from './swipe.ts'
import { type NeedsResponseDismissKind, type NeedsResponseMoveKind, useNeedsResponse } from './useNeedsResponse.ts'
import './NeedsResponseCard.css'

function formatWaitingAge(ageHours: number): string {
  if (ageHours < 1) return `${Math.max(1, Math.round(ageHours * 60))}m`
  if (ageHours < 24) return `${Math.round(ageHours)}h`
  return `${Math.round(ageHours / 24)}d`
}

/** A message that drops within this many minutes is called out in the card's head. */
const SOON_MINUTES = 180

function untilText(minutes: number): string {
  if (minutes < 60) return `${Math.max(1, minutes)} min`
  if (minutes < 36 * 60) return `${Math.round(minutes / 60)} h`
  return `${Math.round(minutes / (24 * 60))} days`
}

/** What the dots mean, in words, for the pointer and for screen readers. */
function worthNote(item: NeedsResponseItem): string {
  const waited = `Waiting ${formatWaitingAge(item.ageHours)}.`
  if (item.dropsInMinutes === null) return `${waited} A reply earns nothing now.`
  return `${waited} A reply earns ${item.points} now, ${item.points - 20} in ${untilText(item.dropsInMinutes)}.`
}

function compactContextLabel(label: string | undefined): string | undefined {
  if (!label) return undefined
  const trimmed = label.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('#')) return trimmed
  const parts = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length > 2) return `Group (${parts.length})`
  return trimmed
}

function TickIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d="M2 6.5l2.5 2.5L10 3"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function MoveIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 6h11M4 12h7M4 18h7" />
      <path d="m16 11 4 4-4 4" />
      <path d="M13 15h7" />
    </svg>
  )
}

function TodoMenuIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
      <path d="m8.5 12.2 2.4 2.4 4.8-5.2" />
    </svg>
  )
}

function ReminderMenuIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 8a6 6 0 1 0-12 0c0 7-3 8.5-3 8.5h18s-3-1.5-3-8.5" />
      <path d="M10.3 20a2 2 0 0 0 3.4 0" />
    </svg>
  )
}

function MoveMenu({
  item,
  disabled,
  moving,
  onMove,
}: {
  item: NeedsResponseItem
  disabled: boolean
  moving: boolean
  onMove: (item: NeedsResponseItem, kind: NeedsResponseMoveKind) => void
}) {
  const [opened, setOpened] = useState(false)
  useEffect(() => {
    if (disabled) setOpened(false)
  }, [disabled])
  return (
    <Menu opened={opened} onChange={setOpened} position="bottom-end" width={210} shadow="md" withinPortal>
      <Menu.Target>
        <Tooltip
          label="Move to To-dos or Reminders"
          withArrow
          disabled={opened || disabled}
          events={{ hover: true, focus: true, touch: false }}
        >
          <ActionIcon
            variant="primary-quiet"
            size={32}
            className="sky-nr-move"
            data-open={opened || undefined}
            aria-label={`Move ${item.sender}`}
            disabled={disabled}
            loading={moving}
          >
            <MoveIcon />
          </ActionIcon>
        </Tooltip>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item leftSection={<TodoMenuIcon />} onClick={() => onMove(item, 'todos')}>
          Move to To-dos
        </Menu.Item>
        <Menu.Item leftSection={<ReminderMenuIcon />} onClick={() => onMove(item, 'reminders')}>
          Move to Reminders
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  )
}

function NeedsResponseRow({
  item,
  removing,
  moving,
  onClear,
  onMove,
  onOpenInApp,
  reply,
}: {
  reply: (item: NeedsResponseItem) => void
  item: NeedsResponseItem
  removing: boolean
  moving: boolean
  /** `from` is where the tick sits, for the star it becomes */
  onClear: (item: NeedsResponseItem, how: NeedsResponseDismissKind, from?: DOMRect) => void
  onMove: (item: NeedsResponseItem, kind: NeedsResponseMoveKind) => void
  onOpenInApp: (item: NeedsResponseItem) => void
}) {
  const busy = removing || moving
  const swipe = useSwipeToDelete(() => onClear(item, 'dismissed'))
  useEffect(() => {
    if (busy) swipe.close()
  }, [busy])

  const contextLabel = compactContextLabel(item.contextLabel)
  const content = (
    <>
      <span className="sky-nr-sender">{item.sender}</span>
      <span className="sky-nr-copy">
        {contextLabel && <span className="sky-nr-context">{contextLabel}</span>}
        {item.urgency === 'low' && <span className="sky-nr-context">Flexible</span>}
        {item.urgency === 'high' && <span className="sky-nr-context sky-nr-urgent">Time-sensitive</span>}
        {item.summary && <span className="sky-nr-summary">{item.summary}</span>}
      </span>
    </>
  )

  return (
    <div className="sky-prow sky-irow sky-nr-row" data-phase={removing ? 'removed' : undefined} ref={swipe.ref}>
      {swipe.offset < 0 && (
        <div className="sky-irow-back" style={{ width: -swipe.offset }}>
          <button
            type="button"
            className="sky-irow-delete"
            style={{ opacity: revealOpacity(swipe.offset) }}
            tabIndex={swipe.open ? 0 : -1}
            onClick={swipe.commit}
          >
            Dismiss
          </button>
        </div>
      )}
      <div
        className="sky-irow-front"
        data-dragging={swipe.dragging || undefined}
        style={swipe.offset ? { transform: `translateX(${swipe.offset}px)` } : undefined}
        onClickCapture={(event) => {
          if (!swipe.open) return
          event.preventDefault()
          event.stopPropagation()
          swipe.close()
        }}
        {...(busy ? {} : swipe.handlers)}
      >
        <button
          type="button"
          className="sky-check"
          aria-label={`Mark ${item.sender} responded`}
          aria-pressed={removing}
          disabled={busy}
          onClick={(event) => onClear(item, 'responded', event.currentTarget.getBoundingClientRect())}
        >
          <span className="sky-check-box" data-on={removing}>
            {removing && <TickIcon />}
          </span>
        </button>
        <ServiceLogo service={item.source} />
        {item.href ? (
          <a className="sky-ptext sky-nr-link" href={item.href} target="_blank" rel="noopener noreferrer">
            {content}
          </a>
        ) : item.openInApp === 'beeper' ? (
          <button type="button" className="sky-ptext sky-nr-link" onClick={() => onOpenInApp(item)}>
            {content}
          </button>
        ) : item.savedPath ? (
          <a className="sky-ptext sky-nr-link" href={fileHref(item.savedPath)}>
            {content}
          </a>
        ) : (
          <span className="sky-ptext sky-nr-link">{content}</span>
        )}
        <span className="sky-item-actions">
          <MoveMenu item={item} disabled={busy} moving={moving} onMove={onMove} />
          <ItemHelpButton item={item} disabled={busy} />
          <button
            type="button"
            className="sky-x"
            aria-label={`Dismiss ${item.sender}`}
            title="Dismiss"
            disabled={busy}
            onClick={() => onClear(item, 'dismissed')}
          >
            <Cross />
          </button>
        </span>
        <UnstyledButton
          className="sky-nr-reply"
          aria-label={'Reply to ' + item.sender}
          title={'Reply to ' + item.sender + ' with Ghostwriter'}
          disabled={busy}
          onClick={() => reply(item)}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M10 6 4 12l6 6M4 12h11a5 5 0 0 1 5 5v2" />
          </svg>
        </UnstyledButton>
        <span className="sky-nr-age">{formatWaitingAge(item.ageHours)}</span>
        <span className="sky-nr-dots" title={worthNote(item)}>
          <ScoreDots points={item.points} />
        </span>
      </div>
    </div>
  )
}

/** Today's cross-app queue of messages awaiting a reply. */
export function NeedsResponseCard({
  enabled,
  ymd,
  onDayView,
  otherUndo,
  dismissOtherUndo,
  navigate,
  onUndoActive,
}: {
  enabled: boolean
  ymd?: string
  onDayView?: (view: DayData) => void
  otherUndo?: unknown
  dismissOtherUndo?: () => void
  navigate: (path: string) => void
  onUndoActive: (active: boolean) => void
}) {
  const {
    items,
    hasMissed,
    stats,
    reload,
    onAdded,
    todayPoints,
    weekPoints,
    tonight,
    removing,
    moving,
    undo,
    openError,
    clearItem,
    moveItem,
    revertUndo,
    holdUndo,
    openInApp,
  } = useNeedsResponse({ enabled, ymd, onDayView, otherUndo, dismissOtherUndo })
  const [reply, setReply] = useState<NeedsResponseItem>()
  const [replyMoving, setReplyMoving] = useState<NeedsResponseMoveKind | null>(null)
  const [replyMoveError, setReplyMoveError] = useState<string | null>(null)
  const [sent, setSent] = useState('')
  useEffect(() => {
    if (!enabled || reply) return
    const returning = returningReply(items)
    if (returning) setReply(returning)
  }, [enabled, reply, items])
  useEffect(() => {
    if (!enabled) {
      setReply(undefined)
      setReplyMoving(null)
      setReplyMoveError(null)
      setSent('')
    }
  }, [enabled])
  useEffect(() => {
    setReplyMoving(null)
    setReplyMoveError(null)
  }, [reply?.id, reply?.version])
  useEffect(() => {
    if (!sent) return
    const timer = setTimeout(() => setSent(''), 6000)
    return () => clearTimeout(timer)
  }, [sent])
  const onSent = useCallback(() => {
    forgetReply()
    if (reply) setSent('Replied to ' + reply.sender + ' on ' + reply.source)
    setReply(undefined)
    void reload()
  }, [reply, reload])
  const moveFromReply = useCallback(
    async (kind: NeedsResponseMoveKind) => {
      if (!reply || replyMoving) return
      setReplyMoving(kind)
      setReplyMoveError(null)
      const outcome = await moveItem(reply, kind, { animate: false })
      setReplyMoving(null)
      if (outcome.ok) {
        forgetReply()
        setReply(undefined)
      } else {
        setReplyMoveError(outcome.error)
      }
    },
    [reply, replyMoving, moveItem],
  )
  const [showAll, setShowAll] = useState(false)
  const [adding, setAdding] = useState(false)
  const undoActive = enabled && Boolean(undo)
  useEffect(() => {
    if (!undoActive) return
    onUndoActive(true)
    return () => onUndoActive(false)
  }, [undoActive, onUndoActive])

  // Tonight's moon waits on the messages that came in today. Once the day has one, they come first.
  const banner = useRef<MoonBannerHandle>(null)
  const place = useCallback(() => banner.current?.place() ?? null, [])
  const ofToday = items.filter((item) => item.today)
  const moonrise = useMoonrise(tonight, tonight && ofToday.length)
  useEffect(() => (moonrise.open ? holdUndo() : undefined), [moonrise.open, holdUndo])
  const showMoon = tonight !== null && (ofToday.length > 0 || tonight.answered > 0)

  // With points earned this week the card stays even when nothing is waiting: it holds the only link to the score.
  const scoring = weekPoints > 0
  const showCard =
    items.length > 0 || scoring || hasMissed || adding || showMoon || !!stats?.total || !!stats?.delegating
  if (!enabled || (!showCard && !undo && !reply && !sent)) return null

  const ordered = showMoon ? [...ofToday, ...items.filter((item) => !item.today)] : items
  const visible = showAll ? ordered : ordered.slice(0, 5)
  const clear = (item: NeedsResponseItem, how: NeedsResponseDismissKind, from?: DOMRect) => {
    if (how === 'responded' && item.today && from) banner.current?.send(from)
    void clearItem(item, how)
  }
  const move = (item: NeedsResponseItem, kind: NeedsResponseMoveKind) => {
    void moveItem(item, kind)
  }
  const mini = items.length > 0 ? `${items.length > 5 && !showAll ? 'Top 5 · ' : ''}${items.length} waiting` : undefined

  const soon = items.filter((item) => item.dropsInMinutes !== null && item.dropsInMinutes <= SOON_MINUTES).length

  return (
    <>
      {showCard && (
        <Block
          head="Needs Response"
          mini={mini}
          action={
            <>
              {soon > 0 && (
                <span className="sky-nr-soon">
                  {soon} {soon === 1 ? 'loses' : 'lose'} points within 3 hours
                </span>
              )}
              <ResponseScoreLink points={todayPoints} navigate={navigate} />
            </>
          }
          className="sky-needs-response"
        >
          {openError && (
            <p className="sky-nr-error" role="alert">
              {openError}
            </p>
          )}
          {showMoon && <MoonBanner ref={banner} tonight={tonight} left={ofToday.length} onOpen={moonrise.show} />}
          {items.length === 0 && !showMoon && <p className="sky-nr-clear">No replies flagged.</p>}
          <div className="sky-nr-list">
            {visible.map((item, index) => (
              <Fragment key={item.id}>
                {showMoon && !item.today && (index === 0 || visible[index - 1].today) && (
                  <p className="sky-nr-older">From before today. These don’t count against tonight.</p>
                )}
                <NeedsResponseRow
                  item={item}
                  removing={Boolean(removing[item.id])}
                  moving={Boolean(moving[item.id])}
                  onClear={clear}
                  onMove={move}
                  onOpenInApp={openInApp}
                  reply={setReply}
                />
              </Fragment>
            ))}
          </div>
          {stats && (
            <ReplyActivity
              stats={stats}
              reload={reload}
              open={(id) => setReply(items.find((item) => item.id === id))}
            />
          )}
          <div className="sky-nr-footer">
            {items.length > 5 && (
              <UnstyledButton
                className="sky-todos-disclosure"
                aria-expanded={showAll}
                onClick={() => setShowAll(!showAll)}
              >
                <span aria-hidden="true">{showAll ? '⌄' : '›'}</span>
                {showAll ? 'Show top 5' : `Show ${items.length - 5} more`}
              </UnstyledButton>
            )}
            {hasMissed && (
              <Button variant="primary-quiet" size="compact-sm" onClick={() => setAdding(true)}>
                Add a missed reply
              </Button>
            )}
          </div>
        </Block>
      )}
      {reply && (
        <ReplyDialog
          key={JSON.stringify([reply.id, reply.version])}
          item={reply}
          items={ordered}
          navigate={navigate}
          close={() => {
            if (replyMoving) return
            forgetReply()
            setReply(undefined)
          }}
          select={(next) => {
            if (!replyMoving) setReply(next)
          }}
          open={openInApp}
          onSent={onSent}
          ways={
            <div className="sky-reply-ways-box">
              {replyMoveError && (
                <p className="sky-reply-issue" role="alert">
                  {replyMoveError}
                </p>
              )}
              <div className="sky-reply-ways-row">
                <Button
                  disabled={Boolean(replyMoving)}
                  loading={replyMoving === 'todos'}
                  onClick={() => void moveFromReply('todos')}
                >
                  Move to To-dos
                </Button>
                <Button
                  disabled={Boolean(replyMoving)}
                  loading={replyMoving === 'reminders'}
                  onClick={() => void moveFromReply('reminders')}
                >
                  Move to Reminders
                </Button>
              </div>
            </div>
          }
        />
      )}
      {sent && !undo && (
        <div className="sky-undo sky-nr-undo" role="status">
          <span className="sky-undo-text">{sent}</span>
          <button type="button" className="sky-undo-btn" onClick={() => setSent('')}>
            Dismiss
          </button>
        </div>
      )}
      {moonrise.open && tonight && <Moonrise tonight={tonight} place={place} onClose={moonrise.close} />}
      {adding && (
        <MissedRepliesDialog
          onClose={() => setAdding(false)}
          onAdded={(list) => {
            onAdded(list)
            setShowAll(true)
            setAdding(false)
          }}
        />
      )}
      {undo && (
        <div className="sky-undo sky-nr-undo" key={undo.key}>
          <span
            className="sky-undo-tick"
            data-how={undo.kind === 'clear' && undo.how === 'dismissed' ? 'deleted' : 'cleared'}
          >
            {undo.kind === 'clear' && undo.how === 'dismissed' ? <Cross /> : <TickIcon />}
          </span>
          <span className="sky-undo-text">
            {undo.kind === 'move'
              ? undo.message
              : `${undo.how === 'dismissed' ? 'Dismissed' : 'Responded'} — ${undo.sender}`}
          </span>
          <button type="button" className="sky-undo-btn" onClick={revertUndo}>
            Undo
          </button>
          <span className="sky-undo-track">
            <span className="sky-undo-fill" />
          </span>
        </div>
      )}
    </>
  )
}
