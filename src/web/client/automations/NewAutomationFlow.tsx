import { ActionIcon, Button, Loader, Menu, Modal } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'
import { renderChatMarkdown } from '../chat/chatMarkdown.ts'
import { BuilderInterview } from '../conversation/BuilderInterview.tsx'
import { ObjectHistory } from '../conversation/ObjectHistory.tsx'
import { DictationInput } from '../day/DictationInput.tsx'
import { useEntryDictation } from '../day/useEntryDictation.ts'
import { renderStatic } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { inPlace } from '../shell/inPlace.ts'
import { useKeyboardFrame } from '../shell/useKeyboardFrame.ts'
import { AutomationBuilder } from './automationBuilder.tsx'
import { AutomationDraftRail } from './AutomationDraftRail.tsx'
import { AutomationTrialPanel } from './AutomationTrialPanel.tsx'
import { automationDetailHref, automationsHref, newAutomationHref } from './routes.ts'
import { combinedReply, useAutomationDraft } from './useAutomationDraft.ts'
import '../agents/NewAgent.css'

function renderMarkdown(raw: string): string | null {
  try {
    return renderStatic(raw)
  } catch {
    return null
  }
}

function messageHtml(text: string) {
  return <RenderedHtml className="sky-rendered" html={renderChatMarkdown(text)} />
}

function Composer({
  name,
  value,
  placeholder,
  label,
  disabled,
  canSend,
  autoFocus,
  dictation,
  onChange,
  onSend,
}: {
  name: string
  value: string
  placeholder: string
  label: string
  disabled: boolean
  canSend: boolean
  autoFocus?: boolean
  dictation: ReturnType<typeof useEntryDictation>
  onChange: (text: string) => void
  onSend: () => void
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (canSend && !disabled && !dictation.active) onSend()
    }
  }
  return (
    <div
      className="sky-composer-shell sky-auto-composer-shell"
      onClick={(event) => {
        if (!disabled && !dictation.active && !(event.target as Element).closest('button, a, textarea')) {
          inputRef.current?.focus()
        }
      }}
    >
      <div className="sky-composer-row sky-auto-composer-row">
        <DictationInput
          inputRef={inputRef}
          dictation={dictation}
          field={{ name, text: value, setText: onChange, limit: 20000 }}
          variant="unstyled"
          classNames={{ root: 'sky-input-root', input: 'sky-auto-composer-input' }}
          aria-label={label}
          placeholder={placeholder}
          minRows={1}
          maxRows={9}
          autoFocus={autoFocus}
          disabled={disabled}
          onKeyDown={onKeyDown}
        />
        <ActionIcon
          variant="primary"
          aria-label="Continue"
          title="Enter to send · Shift+Enter for a new line"
          disabled={disabled || dictation.active || !canSend}
          onClick={onSend}
        >
          ↑
        </ActionIcon>
      </div>
    </div>
  )
}

export function NewAutomationFlow({
  draftId,
  initialRequest = '',
  navigate,
  onOpenChat,
  scheduleLabel,
  titleOf,
}: {
  draftId: string | null
  initialRequest?: string
  navigate: (to: string, replace?: boolean) => void
  onOpenChat?: (request: string) => void
  scheduleLabel: (trigger: string, frame: string) => string
  titleOf: (name: string) => string
}) {
  const flow = useAutomationDraft({
    draftId,
    initialRequest,
    onDraftUrl: (id) => navigate(newAutomationHref(id), true),
    onApproved: (name) => navigate(automationDetailHref(name)),
    onDiscarded: () => navigate(automationsHref()),
  })
  const {
    data,
    revision,
    loading,
    thinking,
    trying,
    saving,
    busy,
    content,
    error,
    approveError,
    trialResult,
    trialError,
    saveWarning,
  } = flow
  const dictation = useEntryDictation({ endpoint: '/automations/_api/dictation' }, !thinking && !saving)
  useKeyboardFrame()

  const compact = !!useMediaQuery('(max-width: 1120px)')
  const [railFolded, setRailFolded] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [fileOpen, setFileOpen] = useState(false)
  const [manualSeed, setManualSeed] = useState(data.setup)
  const scrollRef = useRef<HTMLDivElement>(null)
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (data.step !== 'manual') setManualSeed(data.setup)
  }, [data.step, data.setup])

  const showRail = data.step === 'conversation' && (compact ? drawerOpen : !railFolded)
  const draftName = data.proposal?.name ? titleOf(data.proposal.name) : data.request.trim().slice(0, 60)

  useEffect(() => {
    document.title =
      data.step === 'intro' || !draftName ? 'sky · New Automation' : `sky · ${draftName} · New Automation`
  }, [data.step, draftName])

  useEffect(() => {
    if (data.step === 'review') {
      if (scrollRef.current) scrollRef.current.scrollTop = 0
      reviewHeadingRef.current?.focus({ preventScroll: true })
    } else if (data.step === 'conversation' && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [data.step, data.answers.length, thinking, data.proposal?.contents])

  const question = data.question
  const selectedChoices = data.choices ?? []
  const toggleChoice = (value: string) => {
    const next = selectedChoices.includes(value)
      ? selectedChoices.filter((entry) => entry !== value)
      : question?.multiple
        ? [...selectedChoices, value]
        : [value]
    flow.update({ choices: next })
  }

  const exit = async () => {
    flow.cancel()
    if ((data.step !== 'intro' || revision > 0 || Boolean(draftId)) && content && !loading && !saving) {
      await flow.checkpoint(data).catch(() => {})
    }
    navigate(automationsHref())
  }

  const briefHtml = useMemo(
    () => (data.proposal?.brief ? renderMarkdown(data.proposal.brief) : null),
    [data.proposal?.brief],
  )

  const headerTitle = data.step === 'intro' ? '' : draftName || 'New Automation'

  return (
    <div className="sky-main sky-auto-flow" data-conversation={data.step === 'conversation' || undefined}>
      <header className="sky-head sky-head-wide sky-auto-flow-head">
        <a
          href={automationsHref()}
          className="sky-button sky-auto-head-back"
          data-variant="secondary"
          onClick={(event) => inPlace(event, () => void exit())}
        >
          ‹ Automations
        </a>
        {headerTitle && <span className="sky-title">{headerTitle}</span>}
        {data.step !== 'intro' && revision > 0 && <span className="sky-count">v{revision}</span>}
        <div className="sky-tabs">
          {data.step === 'intro' && (
            <button type="button" className="sky-showlink sky-auto-head-link" disabled={busy} onClick={flow.openManual}>
              Configure manually
            </button>
          )}
          {data.step === 'conversation' && (
            <>
              <Button size="sm" disabled={busy} onClick={flow.openManual}>
                Configure manually
              </Button>
              {!showRail && (
                <Button size="sm" onClick={() => (compact ? setDrawerOpen(true) : setRailFolded(false))}>
                  Draft
                </Button>
              )}
            </>
          )}
          {data.step === 'manual' && (data.answers.length > 0 || data.reply || data.request.trim()) && (
            <Button size="sm" disabled={busy} onClick={flow.openConversation}>
              ‹ Back
            </Button>
          )}
          {data.step === 'review' && (
            <Button size="sm" disabled={busy} onClick={flow.openManual}>
              ‹ Customize
            </Button>
          )}
          {(content || revision > 0) && (
            <Menu position="bottom-end" shadow="md" width={200}>
              <Menu.Target>
                <ActionIcon size="lg" aria-label="Draft options" title="Draft options" disabled={saving}>
                  ⋯
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item onClick={() => void exit()}>Save and exit</Menu.Item>
                <Menu.Item className="sky-menu-danger" onClick={() => setDiscardOpen(true)}>
                  Discard draft…
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          )}
        </div>
      </header>

      <Modal opened={discardOpen} centered title="Discard this draft?" onClose={() => setDiscardOpen(false)}>
        <p style={{ marginTop: 0 }}>
          This moves the unfinished draft to Trash. Any running automations stay completely untouched.
        </p>
        <div className="sky-dialog-actions">
          <Button onClick={() => setDiscardOpen(false)} disabled={saving}>
            Keep draft
          </Button>
          <Button
            variant="danger"
            loading={saving}
            onClick={() => {
              setDiscardOpen(false)
              void flow.discard()
            }}
          >
            Discard
          </Button>
        </div>
      </Modal>

      {loading ? (
        <div className="sky-auto-center-status" role="status">
          <Loader size={18} />
          <span>Opening your draft…</span>
        </div>
      ) : data.step === 'intro' ? (
        <div className="sky-scroll">
          <div className="sky-auto-prompt-stage">
            <h1 className="sky-auto-prompt-title">What should Sky take care of?</h1>
            <Composer
              name="description"
              value={data.request}
              placeholder="Describe what you want done and when…"
              label="Describe your automation"
              disabled={busy}
              canSend={Boolean(data.request.trim())}
              autoFocus
              dictation={dictation}
              onChange={(text) => flow.update({ request: text })}
              onSend={() => void flow.submitTurn()}
            />
            {error && (
              <div className="sky-auto-prompt-error" role="alert">
                <span>{error}</span>
                <div className="sky-auto-actions">
                  <Button size="sm" onClick={() => void flow.submitTurn()} disabled={busy}>
                    Try again
                  </Button>
                  <button type="button" className="sky-showlink" onClick={flow.openManual} disabled={busy}>
                    Configure manually instead
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : data.step === 'manual' ? (
        <div className="sky-scroll" ref={scrollRef}>
          <div className="sky-col sky-automations">
            <AutomationBuilder
              initialSetup={manualSeed}
              busy={busy}
              onPreview={(setup) => void flow.previewSetup(setup)}
              onChange={(nextSetup) => {
                flow.update(
                  {
                    ...(nextSetup ? { setup: nextSetup } : {}),
                    proposal: undefined,
                  },
                  ['commands', 'schedule', 'brief', 'name'],
                )
              }}
              onBack={flow.openConversation}
            />
            {error && (
              <div className="sky-auto-problem" role="alert">
                {error}
              </div>
            )}
          </div>
        </div>
      ) : data.step === 'review' && data.proposal ? (
        <div className="sky-scroll" ref={scrollRef}>
          <div className="sky-col sky-automations">
            <div>
              <h2 className="sky-auto-hero" ref={reviewHeadingRef} tabIndex={-1}>
                Ready to turn it on?
              </h2>
              <p className="sky-auto-herosub">Check what runs and when before saving this charter.</p>
            </div>

            <ObjectHistory
              kind="automation"
              id={data.requestId}
              summary="Earlier proposals"
              snapshots={data.proposals.slice(0, -1).map((version) => (
                <div>
                  <strong>{titleOf(version.name)}</strong> · {scheduleLabel(version.trigger, version.frame)} (v
                  {version.draftRevision})<pre className="sky-auto-file">{version.contents.trimEnd()}</pre>
                </div>
              ))}
            >
              <section className="sky-block">
                <div className="sky-block-head">
                  {titleOf(data.proposal.name)}
                  <span className="sky-spacer" />
                  <span className="sky-mini">→ automations/{data.proposal.name}.md</span>
                </div>
                <div className="sky-block-pad">
                  <div className="sky-auto-spec">
                    <span className="sky-auto-spec-key">When</span>
                    <span>{scheduleLabel(data.proposal.trigger, data.proposal.frame)}</span>
                  </div>
                  <div className="sky-auto-spec">
                    <span className="sky-auto-spec-key">Runs</span>
                    <ol className="sky-auto-command-list">
                      {data.proposal.commands.map((command, index) => (
                        <li key={`${index}-${command.run}`}>
                          <span>{command.run}</span>
                          {Object.keys(command.args).length > 0 && (
                            <small>
                              {Object.entries(command.args)
                                .map(([k, v]) => `${k}: ${String(v)}`)
                                .join(' · ')}
                            </small>
                          )}
                        </li>
                      ))}
                    </ol>
                  </div>
                  {data.proposal.until && (
                    <div className="sky-auto-spec">
                      <span className="sky-auto-spec-key">Until</span>
                      <span>{data.proposal.until}</span>
                    </div>
                  )}
                  <div className="sky-auto-spec" data-last="true">
                    <span className="sky-auto-spec-key">Why</span>
                    {briefHtml ? (
                      <RenderedHtml className="sky-body sky-rendered sky-auto-brief" html={briefHtml} />
                    ) : (
                      <span style={{ whiteSpace: 'pre-wrap' }}>{data.proposal.brief}</span>
                    )}
                  </div>

                  <button type="button" className="sky-showlink" onClick={() => setFileOpen((open) => !open)}>
                    {fileOpen ? '▾' : '▸'} The whole file
                  </button>
                  {fileOpen && <pre className="sky-auto-file">{data.proposal.contents.trimEnd()}</pre>}

                  {(approveError || error) && (
                    <div className="sky-auto-problem" role="alert" style={{ marginTop: 12 }}>
                      {approveError ?? error}
                    </div>
                  )}

                  {(trialResult || trialError) && (
                    <div style={{ marginTop: 14 }}>
                      <AutomationTrialPanel result={trialResult} error={trialError} onDismiss={flow.clearTrial} />
                    </div>
                  )}

                  <div className="sky-auto-actions sky-auto-wizard-actions">
                    <Button onClick={flow.openManual} disabled={busy}>
                      Back
                    </Button>
                    <Button onClick={() => void flow.runTrial()} disabled={busy} loading={trying}>
                      {trying ? 'Trying…' : 'Try it'}
                    </Button>
                    <Button variant="primary" onClick={() => void flow.approve()} disabled={busy} loading={saving}>
                      {saving ? 'Writing…' : data.revise ? 'Apply' : 'Turn it on'}
                    </Button>
                  </div>
                </div>
              </section>
            </ObjectHistory>
          </div>
        </div>
      ) : (
        <div className="sky-split">
          <div className="sky-split-main">
            <div className="sky-scroll builder-page" ref={scrollRef}>
              <div className="builder-question sky-auto-interview">
                <BuilderInterview
                  kind="automation"
                  disabled={busy}
                  request={{
                    text: messageHtml(data.request),
                    label: 'Change request',
                    edit: () => flow.update({ step: 'intro' }),
                  }}
                  exchanges={data.answers.map((entry, index) => ({
                    prompt: (
                      <>
                        {entry.reply && messageHtml(entry.reply)}
                        {entry.question}
                      </>
                    ),
                    answer: messageHtml(entry.answer),
                    edit: () => {
                      flow.update({
                        answers: data.answers.slice(0, index),
                        answer: entry.answer,
                      })
                    },
                  }))}
                  question={
                    !thinking && question
                      ? {
                          prompt: question.prompt,
                          context: data.reply ? messageHtml(data.reply) : undefined,
                          choices: question.choices,
                          multiple: question.multiple,
                          selected: selectedChoices,
                          choose: (value) => {
                            if (!question.multiple) {
                              void flow.submitTurn({ text: value })
                            } else {
                              toggleChoice(value)
                            }
                          },
                        }
                      : undefined
                  }
                >
                  {!thinking && !question && (data.reply || data.understanding) && (
                    <div className="sky-turn">
                      <div className="sky-who">sky</div>
                      <div className="sky-body">{messageHtml(data.reply || data.understanding)}</div>
                    </div>
                  )}

                  {!thinking && data.destination !== 'automation' && (
                    <div className="sky-auto-notice">
                      <strong>
                        {data.destination === 'agent'
                          ? 'This may fit an agent better than a fixed routine'
                          : 'This sounds like a one-off task'}
                      </strong>
                      {data.destinationReason && <p>{data.destinationReason}</p>}
                      <div className="sky-auto-actions">
                        {data.destination === 'agent' ? (
                          <Button variant="primary" size="sm" onClick={() => navigate('/agents/new')}>
                            Set up an agent
                          </Button>
                        ) : (
                          onOpenChat && (
                            <Button variant="primary" size="sm" onClick={() => onOpenChat(data.request)}>
                              Open in Chat
                            </Button>
                          )
                        )}
                        <Button size="sm" disabled={busy} onClick={() => void flow.submitTurn({ keepSimple: true })}>
                          Keep as a simple automation
                        </Button>
                      </div>
                    </div>
                  )}

                  {!thinking && data.related.length > 0 && (
                    <div className="sky-auto-notice">
                      <strong>Existing routines that overlap</strong>
                      <ul className="sky-auto-notice-list">
                        {data.related.map((item) => (
                          <li key={item.name}>
                            <a
                              href={automationDetailHref(item.name)}
                              onClick={(event) => inPlace(event, () => navigate(automationDetailHref(item.name)))}
                            >
                              {titleOf(item.name)}
                            </a>{' '}
                            ({scheduleLabel(item.trigger, item.frame)}) — {item.overlap}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {!thinking && data.gaps.length > 0 && (
                    <div className="sky-auto-notice" data-tone="warn" role="status">
                      <strong>What is missing before this can run</strong>
                      <ul className="sky-auto-notice-list">
                        {data.gaps.map((gap, index) => (
                          <li key={`${gap.kind}-${index}`}>
                            <strong>{gap.summary}:</strong> {gap.detail}
                          </li>
                        ))}
                      </ul>
                      <div className="sky-auto-actions">
                        <Button size="sm" onClick={flow.openManual} disabled={busy}>
                          Configure commands manually
                        </Button>
                      </div>
                    </div>
                  )}
                </BuilderInterview>

                {thinking && (
                  <div className="builder-links" style={{ marginTop: 18 }}>
                    <span role="status">
                      <Loader size={16} /> Checking commands and preparing your proposal…
                    </span>
                    <button type="button" className="builder-link" onClick={flow.cancel}>
                      Cancel
                    </button>
                  </div>
                )}

                {!thinking && (error || saveWarning || (!showRail && approveError)) && (
                  <div className="sky-auto-problem" role="alert" style={{ marginTop: 14 }}>
                    {error ?? (!showRail ? approveError : null) ?? saveWarning}
                    {error && (
                      <div className="sky-auto-actions">
                        <Button size="sm" onClick={() => void flow.submitTurn()} disabled={busy}>
                          Retry
                        </Button>
                        <button type="button" className="sky-showlink" onClick={flow.openManual} disabled={busy}>
                          Configure manually
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {!thinking && (
              <div className="sky-composer-zone">
                <div className="sky-composer sky-auto-reply-composer">
                  <Composer
                    name="reply"
                    value={data.answer}
                    placeholder="Revise a detail or reply…"
                    label="Reply to Sky"
                    disabled={busy}
                    canSend={Boolean(combinedReply(data))}
                    dictation={dictation}
                    onChange={(text) => flow.update({ answer: text })}
                    onSend={() => void flow.submitTurn()}
                  />
                </div>
              </div>
            )}
          </div>

          {showRail && (
            <AutomationDraftRail
              draft={data}
              revision={revision}
              compact={compact}
              busy={busy}
              trying={trying}
              saving={saving}
              error={approveError}
              trialResult={trialResult}
              trialError={trialError}
              scheduleLabel={scheduleLabel}
              titleOf={titleOf}
              onClose={() => (compact ? setDrawerOpen(false) : setRailFolded(true))}
              onCustomize={flow.openManual}
              onTry={() => void flow.runTrial()}
              onClearTrial={flow.clearTrial}
              onApprove={() => void flow.approve()}
              onRestore={(proposal) => void flow.restoreProposal(proposal)}
              onSourcesChange={flow.updateSources}
            />
          )}
        </div>
      )}
    </div>
  )
}
