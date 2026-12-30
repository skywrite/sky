import { Loader, Menu, Popover, UnstyledButton } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import type { BeeperRecipient, BeeperReply } from '#lib/beeper/destinations.ts'
import { combineEmailDraft, emailDraftParts, emailLists } from '#lib/messaging/email.ts'
import type { EmailFileRef } from '#lib/messaging/emailFiles.ts'
import { currentDraftVersion, type WritingDraftView } from '#lib/writingVoice/draftTypes.ts'
import { ServiceLogo } from '../day/ServiceLogo.tsx'
import { BeeperReceipt } from '../writing/BeeperReceipt.tsx'
import { BeeperPicker } from './BeeperPicker.tsx'
import { writingDraftRequest } from './chatWritingDrafts.ts'
import { EmailPicker } from './EmailPicker.tsx'
import type { EmailForm } from './emailRecipients.ts'
import { RecipientPicker } from './RecipientPicker.tsx'
import { SendReview } from './SendReview.tsx'
import { useDmRoots } from './useDmRoots.ts'
import { useEmailAccount } from './useEmailAccount.ts'
import { useMessageConnections } from './useMessageConnections.ts'
import { draftPath, type MessageDelivery, type Recipient } from './useMessageDelivery.ts'
import './SendMessage.css'

const down = (
  <svg
    aria-hidden="true"
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m3 6 5 5 5-5" />
  </svg>
)

const checkIcon = (
  <svg
    aria-hidden="true"
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.1"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m5 12 4 4L19 6" />
  </svg>
)

const clipIcon = (
  <svg
    aria-hidden="true"
    width="13"
    height="13"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="m21 11-8.5 8.5a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8L15 6" />
  </svg>
)

function readPreferThread(workspace: string | null | undefined, sender: string, kind: Recipient['kind']): boolean {
  try {
    const key = `sky-slack-reply-in-thread:${workspace}:${sender}${kind === 'dm' ? '' : `:${kind}`}`
    return localStorage.getItem(key) !== 'false'
  } catch {
    return true
  }
}

export function SendMessage({
  chatId,
  draft,
  disabled,
  delivery,
  onDraftChange,
}: {
  chatId: string
  draft: WritingDraftView
  disabled: boolean
  delivery: MessageDelivery
  onDraftChange?: (draft: WritingDraftView) => void
}) {
  const [menu, setMenu] = useState<'service' | 'target'>()
  const selected = delivery.serviceFor(draft.id)
  const [drafting, setDrafting] = useState(false)
  const [query, setQuery] = useState('')
  const [selectedThread, setSelectedThread] = useState<Recipient>()
  const [form, setForm] = useState<EmailForm>()
  const [replyForm, setReplyForm] = useState<EmailForm>()
  const [separateEmail, setSeparateEmail] = useState(false)
  const source = draft.input.gmailReplyTo
  const [file, setFile] = useState<File>()
  const emailFiles = delivery.emailFilesFor(draft)
  const setEmailFiles = (next: (File | EmailFileRef)[]) => delivery.setEmailFiles(draft.id, next)
  const medium = draft.input.medium
  const network = medium.match(
    /\b(Beeper|Signal|iMessage|SMS|WhatsApp|Telegram|Discord|Messenger|Instagram|LinkedIn|Google Messages|Google Voice|Google Chat|Viber|WeChat|LINE|Tumblr|X DM)\b/i,
  )?.[0]
  const viaBeeper = selected ? selected.startsWith('beeper:') : !source && !!network
  const email = !viaBeeper && (selected ? selected !== 'slack' : !!source || /mail/i.test(medium))
  const current = currentDraftVersion(draft)
  const state = delivery.forDraft(draft)
  const preview = state?.preview
  const review = preview?.review
  const confirming = preview?.action === 'send' || (review?.provider === 'slack' && !!review.mentions?.length)
  const receipt = state?.result
  const latestConfirmed = current.deliveries?.filter((d) => d.url || d.beeperMessageID).at(-1)
  const sentInfo = latestConfirmed
    ? {
        provider: latestConfirmed.provider,
        label: latestConfirmed.label,
        url: latestConfirmed.url,
        beeperChat: latestConfirmed.provider === 'beeper' ? latestConfirmed.target : undefined,
      }
    : receipt?.sent

  const replying = !!source && !separateEmail
  const hasSlackReply =
    !email && !viaBeeper && Boolean(draft.input.slackReplyTo && draft.input.slackReplyTo !== 'choose')
  const [slackConnectionsPrefetch, setSlackConnectionsPrefetch] = useState(false)

  const { accounts, slack, mailError, slackError, beeper, beeperError } = useMessageConnections(
    menu,
    email,
    viaBeeper,
    !disabled && !sentInfo && (replying || (hasSlackReply && slackConnectionsPrefetch)),
  )
  const candidates = beeper?.filter((row) => network?.toLowerCase() === row.network.toLowerCase())
  const beeperFrom = viaBeeper
    ? selected
      ? beeper?.find((row) => 'beeper:' + row.id === selected)
      : candidates?.length === 1
        ? candidates[0]
        : undefined
    : undefined
  const suggested = useEmailAccount(
    draftPath(chatId, draft.id),
    draft.revision,
    email && (!selected || !!source) && !disabled,
    accounts?.length === 1 ? accounts[0]?.email : undefined,
    source,
  )
  useEffect(() => {
    if (suggested.inViewport && hasSlackReply) setSlackConnectionsPrefetch(true)
  }, [suggested.inViewport, hasSlackReply])

  const reply = replying ? suggested.reply : undefined
  const envelope = reply && (replyForm ?? { to: [reply.to], cc: [], bcc: [], subject: reply.subject })
  const service =
    selected ?? (viaBeeper ? 'beeper:' + (beeperFrom?.id ?? '') : email ? (suggested.account ?? 'gmail') : 'slack')
  const from = accounts?.find((row) => row.email.toLowerCase() === service.toLowerCase())
  const connected = slack?.installed && slack.ok ? slack : undefined
  const sender = viaBeeper ? beeperFrom?.id : email ? from?.email : connected?.userId
  const canSend = viaBeeper ? beeperFrom?.sending : email ? from?.sending : connected?.sending
  const serviceName = viaBeeper ? (beeperFrom?.network ?? network ?? 'Beeper') : email ? 'Gmail' : 'Slack'
  const label = email ? (service === 'gmail' ? 'Email' : service) : serviceName

  const slackReply = useDmRoots(
    draftPath(chatId, state?.savedId ?? draft.id),
    sender ?? '',
    connected?.workspace,
    undefined,
    draft.input.slackReplyTo,
    Boolean(hasSlackReply && suggested.inViewport && !disabled && !sentInfo && connected && sender && canSend),
  )

  // Keep cached new-email Subject synced when the draft text is edited on the card (without remounting SendReview).
  const lastRevision = useRef(draft.revision)
  useEffect(() => {
    if (draft.revision === lastRevision.current) return
    lastRevision.current = draft.revision
    const nextSubject = emailDraftParts(current.text).subject
    setForm((prior) => (prior ? { ...prior, subject: nextSubject || prior.subject } : undefined))
    if (!confirming) setMenu(undefined)
  }, [draft.revision, current.text, confirming])

  const persisted = receipt?.beeperChat
    ? current.beeperDrafts?.some((copy) => copy.id === receipt.beeperChat) ||
      current.deliveries?.some(
        (copy) => copy.provider === 'beeper' && copy.target === receipt.beeperChat && copy.beeperMessageID,
      )
    : receipt?.url &&
      [current.slackDrafts, current.gmailDrafts, current.deliveries].some((copies) =>
        copies?.some((copy) => copy.url === receipt.url),
      )

  const connectionError = viaBeeper
    ? beeperError ||
      (beeperFrom?.status && !/^(connected|backfilling|unknown)$/i.test(beeperFrom.status)
        ? `Check ${beeperFrom.network} in Beeper Desktop.`
        : '')
    : email
      ? mailError || (accounts && !accounts.length ? 'Connect a Google account with Mail access.' : '')
      : slackError ||
        (slack && !slack.installed
          ? 'Connect Slack to continue.'
          : slack?.installed && !slack.ok
            ? slack.error
            : connected && !sender
              ? 'Check your signed-in Slack account.'
              : '')

  const chooseService = (value: string) => {
    if (service !== value) {
      setQuery('')
      setSelectedThread(undefined)
      setFile(undefined)
      if (value === 'slack' || value.startsWith('beeper:')) setEmailFiles([])
    }
    delivery.chooseService(draft.id, value)
    setDrafting(false)
    setMenu(undefined)
    delivery.dismiss()
  }
  const openTarget = () => {
    setDrafting(false)
    setFile(undefined)
    if (viaBeeper) setQuery(draft.input.recipient)
    if (email && !source && !form) setForm(delivery.initialEmail(draft))
    delivery.dismiss()
    setMenu('target')
  }
  const submitEmail = ({ to, cc, bcc, subject }: EmailForm, saveDraft: boolean) => {
    if (!sender || !email || disabled || (!canSend && !saveDraft) || !to.length) return
    if (replying && (!reply || reply.account !== sender)) return
    setMenu(undefined)
    void delivery.run(draft, {
      sender,
      emailFiles,
      destination: {
        kind: 'gmail',
        account: sender,
        subject: subject.trim(),
        ...(reply && { replyTo: { threadId: reply.threadId, messageId: reply.messageId } }),
        to: to.length === 1 ? to[0]! : to,
        ...(cc.length && { cc }),
        ...(bcc.length && { bcc }),
      },
      saveDraft,
    })
  }
  const selectBeeper = (chat: BeeperRecipient, reply?: BeeperReply) => {
    if (!beeperFrom || disabled || (!canSend && !drafting)) return
    setMenu(undefined)
    void delivery.run(draft, {
      sender: beeperFrom.id,
      destination: { kind: 'beeper', account: beeperFrom.id, to: chat.id, replyTo: reply?.id },
      saveDraft: drafting,
      beeper: { account: beeperFrom, chat, reply, file },
    })
  }
  const select = (recipient: Recipient) => {
    const { kind, id } = recipient
    const slackSelf = kind === 'self' && id === sender
    if (!sender || email || kind === 'gmail' || disabled || (!canSend && !drafting && !slackSelf)) return
    if (recipient.thread && kind === 'dm') {
      setSelectedThread(recipient)
      setQuery('')
    }
    setMenu(undefined)
    void delivery.run(draft, {
      recipient,
      destination: kind === 'self' ? { kind } : { kind, to: id, replyTo: recipient.thread?.url },
      sender,
      workspace: connected?.workspace,
      saveDraft: drafting,
    })
  }
  const returnToPicker = () => {
    if (delivery.busy) return
    const priorChoice = state?.choice
    if (priorChoice?.destination.kind === 'gmail') {
      const restored: EmailForm = {
        ...emailLists(priorChoice.destination),
        subject: priorChoice.destination.subject,
      }
      if (replying) setReplyForm(restored)
      else setForm(restored)
      if (priorChoice.emailFiles) setEmailFiles(priorChoice.emailFiles)
    }
    delivery.dismiss()
    if (hasSlackReply) slackReply.retry()
    setMenu('target')
  }

  // Resolved direct-to-review shortcut for known Gmail and Slack thread replies when sending is enabled.
  const directGmail =
    !sentInfo && email && replying && reply && sender && reply.account === sender && canSend && envelope
      ? {
          label: `Reply to ${draft.input.recipient || reply.to}`,
          run: () => submitEmail(envelope, false),
        }
      : null
  const directSlackTarget =
    !sentInfo &&
    hasSlackReply &&
    connected &&
    sender &&
    canSend &&
    slackReply.recipient &&
    slackReply.messages.length === 1
      ? { recipient: slackReply.recipient, parent: slackReply.messages[0]! }
      : null
  const directSlack = directSlackTarget
    ? (() => {
        const preferThread = readPreferThread(connected?.workspace, sender!, directSlackTarget.recipient.kind)
        const targetLabel = directSlackTarget.recipient.label
        return {
          label: preferThread
            ? directSlackTarget.recipient.kind === 'channel'
              ? `Reply in ${targetLabel}`
              : `Reply to ${targetLabel}`
            : `Send to ${targetLabel}`,
          run: () =>
            select({
              ...directSlackTarget.recipient,
              thread: preferThread ? directSlackTarget.parent : undefined,
            }),
        }
      })()
    : null
  const direct = directGmail ?? directSlack

  const sentApp = sentInfo
    ? sentInfo.provider === 'gmail'
      ? 'Gmail'
      : sentInfo.provider === 'beeper'
        ? 'Beeper'
        : 'Slack'
    : ''

  const serviceMenu = (compact = false) => (
    <Menu
      position="top-end"
      width={300}
      radius="lg"
      shadow="md"
      opened={menu === 'service'}
      onChange={(open) => setMenu(open ? 'service' : undefined)}
    >
      <Menu.Target>
        <UnstyledButton
          className={compact ? 'sky-send-service sky-send-service-compact' : 'sky-send-service'}
          disabled={disabled}
          aria-label={`Send via ${label}`}
          title={viaBeeper ? (beeperFrom?.identity ?? label) : !email && connected?.team ? connected.team : label}
        >
          <ServiceLogo service={serviceName} />
          {!compact && <span className="sky-send-name">{label}</span>}
          {down}
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown className="sky-send-menu">
        <Menu.Item
          leftSection={<ServiceLogo service="slack" />}
          rightSection={service === 'slack' && '✓'}
          aria-label="Slack"
          onClick={() => chooseService('slack')}
        >
          Slack
        </Menu.Item>
        <Menu.Divider />
        {accounts?.map(({ email: address }) => (
          <Menu.Item
            key={address}
            leftSection={<ServiceLogo service="gmail" />}
            rightSection={from?.email === address && '✓'}
            aria-label={`Email · ${address}`}
            onClick={() => chooseService(address)}
          >
            {address}
          </Menu.Item>
        ))}
        {mailError || accounts?.length === 0 ? (
          <Menu.Item
            component="a"
            href="/settings/connections/google"
            target="_blank"
            rel="noopener noreferrer"
            leftSection={<ServiceLogo service="gmail" />}
          >
            {mailError || 'Connect email'} ↗
          </Menu.Item>
        ) : (
          !accounts && <Menu.Label>Loading email accounts…</Menu.Label>
        )}
        <Menu.Divider />
        {beeper?.length ? <Menu.Label>Beeper</Menu.Label> : null}
        {beeper?.map((row) => (
          <Menu.Item
            key={row.id}
            leftSection={<ServiceLogo service={row.network} />}
            aria-label={[row.network, row.identity].filter(Boolean).join(' · ')}
            rightSection={beeperFrom?.id === row.id && '✓'}
            onClick={() => chooseService('beeper:' + row.id)}
          >
            {row.network}
            {row.identity && <small className="sky-beeper-identity">{row.identity}</small>}
          </Menu.Item>
        ))}
        {beeperError ? (
          <Menu.Item
            component="a"
            href="/settings/connections/beeper"
            target="_blank"
            rel="noopener noreferrer"
            leftSection={<ServiceLogo service="Beeper" />}
          >
            {beeperError} ↗
          </Menu.Item>
        ) : (
          !beeper && <Menu.Label>Loading Beeper accounts…</Menu.Label>
        )}
      </Menu.Dropdown>
    </Menu>
  )

  const popoverDropdown = (
    <Popover.Dropdown className="sky-send-menu" role="group" tabIndex={-1} aria-label="Destination" p={7}>
      {review && !confirming && review.provider === 'slack' ? (
        <>
          <UnstyledButton className="sky-send-row sky-send-back" onClick={returnToPicker}>
            ← Create draft for…
          </UnstyledButton>
          <UnstyledButton className="sky-send-row" disabled={disabled} onClick={() => void delivery.run(draft)}>
            <span>
              {review.label}
              <small>
                {review.targetId} · {new URL(review.workspace).hostname}
              </small>
              {review.thread && <small>Reply in thread · “{review.thread.excerpt}”</small>}
            </span>
          </UnstyledButton>
        </>
      ) : connectionError ? (
        <p role="alert">
          {connectionError}{' '}
          <a
            target="_blank"
            rel="noopener noreferrer"
            href={`/settings/connections/${viaBeeper ? 'beeper' : email ? 'google' : 'slack'}`}
          >
            Settings ↗
          </a>
        </p>
      ) : viaBeeper && beeperFrom ? (
        <BeeperPicker
          key={beeperFrom.id}
          path={draftPath(chatId, state?.savedId ?? draft.id)}
          account={beeperFrom}
          drafting={drafting}
          onDrafting={setDrafting}
          query={query}
          onQuery={setQuery}
          file={file}
          onFile={setFile}
          onSelect={selectBeeper}
        />
      ) : viaBeeper && beeper?.length ? (
        <>
          <p>{selected ? 'This account is unavailable. Choose a Beeper account.' : 'Choose a Beeper account'}</p>
          {beeper.map((row) => (
            <UnstyledButton
              key={row.id}
              className="sky-send-row"
              onClick={() => {
                delivery.chooseService(draft.id, 'beeper:' + row.id)
                setQuery(draft.input.recipient)
                setFile(undefined)
              }}
            >
              <ServiceLogo service={row.network} />
              <span>
                {row.network}
                <small>{row.identity}</small>
              </span>
            </UnstyledButton>
          ))}
        </>
      ) : !sender && email && accounts?.length && !suggested.pending ? (
        <>
          <p>
            {service === 'gmail' ? 'Choose a sending account' : `${service} is unavailable. Choose another account.`}
          </p>
          {accounts.map(({ email }) => (
            <UnstyledButton
              key={email}
              className="sky-send-row"
              onClick={() => {
                delivery.chooseService(draft.id, email)
                setQuery('')
              }}
            >
              <ServiceLogo service="gmail" />
              <span>{email}</span>
            </UnstyledButton>
          ))}
        </>
      ) : !sender ? (
        <p role="status">Checking {serviceName}…</p>
      ) : email ? (
        <EmailPicker
          sender={sender}
          files={emailFiles}
          onFiles={setEmailFiles}
          downloads={delivery.downloads}
          canSend={!!canSend}
          hint={draft.input.recipient}
          thread={
            source && {
              source,
              replying,
              reply,
              problem: suggested.problem,
              retry: suggested.retry,
              toggle: () => {
                setSeparateEmail(replying)
                if (replying && !form) setForm(envelope)
              },
            }
          }
          form={envelope ?? form ?? delivery.initialEmail(draft)}
          onChange={replying ? setReplyForm : setForm}
          onSubmit={submitEmail}
        />
      ) : (
        <RecipientPicker
          path={draftPath(chatId, state?.savedId ?? draft.id)}
          sender={sender}
          workspace={connected?.workspace}
          replyTo={draft.input.slackReplyTo}
          prefetchedSlack={hasSlackReply && canSend ? slackReply : undefined}
          selectedThread={selectedThread}
          canSend={!!canSend}
          hint={draft.input.recipient}
          drafting={drafting}
          onDrafting={setDrafting}
          query={query}
          onQuery={setQuery}
          onSelect={select}
        />
      )}
    </Popover.Dropdown>
  )

  const togglePopover = () => {
    if (menu === 'target' || preview) {
      setMenu(undefined)
      delivery.dismiss()
    } else openTarget()
  }

  return (
    <>
      <div
        ref={suggested.ref}
        className={sentInfo ? 'sky-send sky-send-sent' : 'sky-send'}
        role="group"
        aria-label="Message delivery"
      >
        {sentInfo && (
          <>
            {sentInfo.provider === 'beeper' && sentInfo.beeperChat ? (
              <BeeperReceipt className="sky-sent-pill" chat={sentInfo.beeperChat}>
                {checkIcon}
                <span>Sent to {sentInfo.label}</span>
                <span className="sky-sent-open">· Open in Beeper</span>
              </BeeperReceipt>
            ) : (
              <a href={sentInfo.url} target="_blank" rel="noopener noreferrer" className="sky-sent-pill">
                {checkIcon}
                <span>Sent to {sentInfo.label}</span>
                <span className="sky-sent-open">· Open in {sentApp} ↗</span>
              </a>
            )}
          </>
        )}
        {serviceMenu(Boolean(sentInfo))}
        <Popover
          position="top-end"
          offset={7}
          preventPositionChangeWhenVisible={false}
          middlewares={{ shift: { padding: 10, crossAxis: true } }}
          width={email ? 430 : draft.input.slackReplyTo || selectedThread ? 385 : 340}
          radius="lg"
          shadow="md"
          trapFocus
          returnFocus
          withRoles={false}
          opened={menu === 'target' || (!!preview && !confirming)}
          onChange={(open) => {
            if (open) openTarget()
            else {
              setMenu(undefined)
              if (preview && !confirming) delivery.dismiss()
            }
          }}
        >
          {direct ? (
            <div className="sky-send-split">
              <UnstyledButton
                className="sky-send-split-main"
                disabled={disabled}
                aria-busy={!!state?.pending}
                title={state?.pending ?? direct.label}
                onClick={direct.run}
              >
                {state?.pending && <Loader className="sky-send-loading" size={16} color="currentColor" />}
                <span className="sky-send-split-label">{direct.label}</span>
                {directGmail && emailFiles.length > 0 && (
                  <span
                    className="sky-attach-count-pill"
                    aria-label={`${emailFiles.length} ${emailFiles.length === 1 ? 'attachment' : 'attachments'}`}
                  >
                    {clipIcon}
                    {emailFiles.length}
                  </span>
                )}
              </UnstyledButton>
              <Popover.Target>
                <UnstyledButton
                  className="sky-send-split-more"
                  disabled={disabled}
                  aria-label="More delivery options"
                  title="Choose another destination or create draft"
                  aria-expanded={menu === 'target' || (!!preview && !confirming)}
                  onClick={togglePopover}
                >
                  {down}
                </UnstyledButton>
              </Popover.Target>
            </div>
          ) : (
            <Popover.Target>
              <UnstyledButton
                className={sentInfo ? 'sky-sent-again' : 'sky-send-target'}
                disabled={disabled}
                aria-busy={!!state?.pending}
                aria-label={state?.pending}
                title={state?.pending}
                aria-expanded={menu === 'target' || (!!preview && !confirming)}
                onClick={togglePopover}
              >
                {state?.pending && <Loader className="sky-send-loading" size={16} color="currentColor" />}
                <span>{sentInfo ? 'Send again' : email && replying ? 'Reply…' : 'Send to…'}</span>
                {down}
              </UnstyledButton>
            </Popover.Target>
          )}
          {popoverDropdown}
        </Popover>
      </div>
      {receipt && !persisted && !receipt.sent && (
        <div role={receipt.error ? 'alert' : 'status'} className="sky-send-result">
          {receipt.error && receipt.message}
          {receipt.beeperChat && <BeeperReceipt chat={receipt.beeperChat}>{receipt.message}</BeeperReceipt>}
          {receipt.url && (
            <a href={receipt.url} target="_blank" rel="noopener noreferrer">
              {receipt.error ? 'Open conversation in Slack' : receipt.message} ↗
            </a>
          )}
        </div>
      )}
      {confirming && preview && review && (
        <SendReview
          review={review}
          saveDraft={preview.action === 'save-slack-draft'}
          updated={preview.updated}
          emailFiles={review.provider === 'gmail' ? (state?.choice?.emailFiles ?? emailFiles) : undefined}
          chatFiles={review.provider === 'gmail' ? delivery.downloads : undefined}
          onChangeAttachments={
            review.provider === 'gmail' ? (next) => delivery.updateAttachmentsAndReview(draft, next) : undefined
          }
          chooseMention={(index, personId) => void delivery.run(draft, { index, personId })}
          onEditWording={
            onDraftChange
              ? async ({ text, subject }) => {
                  const nextText =
                    review.provider === 'gmail' && !review.replyTo && subject !== undefined
                      ? combineEmailDraft(subject, text)
                      : text
                  await delivery.reviseAndReview(
                    draft,
                    (currentDraft) =>
                      writingDraftRequest(chatId, state?.savedId ?? currentDraft.id, {
                        action: 'edit',
                        revision: currentDraft.revision,
                        text: nextText,
                        explanation: '',
                      }),
                    onDraftChange,
                    subject,
                  )
                  if (subject !== undefined) {
                    setForm((prior) => (prior ? { ...prior, subject } : undefined))
                  }
                }
              : undefined
          }
          busy={!!state?.pending}
          disabled={disabled}
          cancel={delivery.dismiss}
          back={returnToPicker}
          confirm={() => void delivery.run(draft)}
        />
      )}
    </>
  )
}
