import { Button, NativeSelect } from '@mantine/core'
import { useEffect, useState } from 'react'
import { reviewSelection, type CodingHarness, type DesktopOptions, type ReviewDefaults } from '#lib/coding/desktop.ts'
import { CodexLogin } from '../agents/CodexLogin.tsx'
import { useCodexLogin } from '../agents/useCodexLogin.ts'
import { reviewChoices } from '../lib/reviewChoices.ts'
import { Block, OnOff, refusalOf, Row, UNREACHABLE } from './settingsBlocks.tsx'
import './CodingHarnessPane.css'

const modes: Record<CodingHarness, string> = {
  codex: 'Codex reviews with your agent. Only your approval in Herdr lets Sky apply and check the reviewed diff.',
  claude: 'Claude Code opens in plan mode.',
  pi: 'Pi can read and search files during the review.',
}

function ReviewSettings() {
  const [desktop, setDesktop] = useState<DesktopOptions>()
  const [draft, setDraft] = useState<ReviewDefaults>()
  const [busy, setBusy] = useState<'refresh' | 'save' | 'reset' | null>('refresh')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function request(defaults?: ReviewDefaults | null) {
    const reading = defaults === undefined
    setBusy(reading ? 'refresh' : defaults ? 'save' : 'reset')
    setError('')
    setNotice('')
    try {
      const response = await fetch('/settings/_api/coding-harness', {
        cache: 'no-store',
        ...(!reading && {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ defaults }),
        }),
      })
      const problem = await refusalOf(response)
      if (problem) {
        setError(problem)
        return
      }
      setDesktop(await response.json())
      if (!reading) {
        setDraft(undefined)
        setNotice(
          defaults
            ? 'Defaults saved on this Mac.'
            : 'Defaults reset. Sky will remember the last harness and Space you use.',
        )
      }
    } catch {
      setError(UNREACHABLE)
    } finally {
      setBusy(null)
    }
  }
  useEffect(() => {
    void request()
  }, [])

  const refresh = (
    <Button size="sm" disabled={!!busy} loading={busy === 'refresh'} onClick={() => void request()}>
      Refresh
    </Button>
  )
  if (!desktop)
    return (
      <Block head="Review Defaults">
        {error ? (
          <div className="sky-set-actions">
            <span role="alert">{error}</span>
            {refresh}
          </div>
        ) : (
          <p role="status">Looking for coding harnesses and Herdr Spaces…</p>
        )}
      </Block>
    )

  const selected = draft ?? reviewSelection(desktop)
  const { harness, space, background } = selected
  const { defaults } = desktop
  const choices = reviewChoices(desktop, selected)
  const saved =
    defaults && defaults.harness === harness && defaults.space === space && defaults.background === background
  function edit(change: Partial<ReviewDefaults>) {
    setDraft({ ...selected, ...change })
    setError('')
    setNotice('')
  }
  return (
    <Block
      className="sky-coding"
      head={
        <>
          Review Defaults
          <span className="sky-spacer" />
          {refresh}
        </>
      }
      note="Reviews open in new Herdr Desktop tabs. You can override these defaults for any review."
    >
      <Row label="Coding harness" sub={choices.harnessProblem ?? modes[harness]}>
        <NativeSelect
          aria-label="Coding harness"
          value={harness}
          data={choices.harnesses}
          disabled={!!busy || !desktop.harnesses.length}
          onChange={(event) => edit({ harness: event.currentTarget.value as CodingHarness })}
        />
      </Row>
      <Row label="Herdr Space" sub={choices.spaceProblem ?? 'Only open Spaces on this Mac appear here.'}>
        <NativeSelect
          aria-label="Herdr Space"
          value={space ?? ''}
          data={[{ value: '', label: 'Ask each time' }, ...choices.spaces]}
          disabled={!!busy}
          onChange={(event) => edit({ space: event.currentTarget.value || null })}
        />
      </Row>
      <Row label="Open in the background" sub="Keep your current window in front." last>
        <OnOff
          label="Open in the background"
          value={background}
          disabled={!!busy}
          onChange={(value) => edit({ background: value })}
        />
      </Row>
      {error && (
        <p className="sky-set-warn" role="alert">
          {error}
        </p>
      )}
      <div className="sky-set-actions">
        <Button
          size="sm"
          variant="primary"
          disabled={!!busy || !choices.available || saved}
          loading={busy === 'save'}
          onClick={() => void request(selected)}
        >
          Save defaults
        </Button>
        {defaults && (
          <Button size="sm" disabled={!!busy} loading={busy === 'reset'} onClick={() => void request(null)}>
            Reset defaults
          </Button>
        )}
        <span className="sky-set-note" role="status">
          {notice || (!defaults && 'Until you save defaults, Sky remembers the last harness and Space you use.')}
        </span>
      </div>
    </Block>
  )
}

export function CodingHarnessPane({ agent }: { agent?: { harness?: 'pi' | 'codex' } }) {
  const codex = useCodexLogin(!agent)
  return (
    <>
      {!agent && <ReviewSettings />}
      <Block head="Agent Work">
        {!agent && (
          <>
            <Row
              label="Codex subscription"
              sub="Sign in once on this Mac. Choose which agent VMs can use the subscription in each agent’s settings."
            >
              {codex.signedIn ? (
                <span role="status">Signed in with ChatGPT</span>
              ) : (
                <Button
                  size="sm"
                  loading={codex.signedIn === undefined || !!codex.step}
                  onClick={() => void codex.connect()}
                >
                  Connect Codex
                </Button>
              )}
            </Row>
            {codex.error && (
              <p className="sky-set-warn" role="alert">
                {codex.error}
              </p>
            )}
            <CodexLogin step={codex.step} cancel={codex.cancel} />
          </>
        )}
        <Row
          label="Terminal assignments"
          sub={
            agent
              ? 'Change this VM’s harness on the owner’s Mac in Agents → Settings → AI & Shared Models.'
              : 'Choose Pi or Codex for each VM in Agents → Settings → AI & Shared Models. Desktop review defaults are separate.'
          }
          last
        >
          {agent ? (agent.harness === 'codex' ? 'Codex' : 'Pi') : 'Per agent'}
        </Row>
      </Block>
    </>
  )
}
