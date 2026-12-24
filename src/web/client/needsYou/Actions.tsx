import { Button, Textarea } from '@mantine/core'
import { type MouseEvent, type ReactNode, useState } from 'react'
import { inPlace } from '../shell/inPlace.ts'

export interface Act {
  label: string
  /** The one button that looks like it acts. What it causes stands right above it. */
  primary?: boolean
  effect?: string
  /** Words the person adds first. They take the buttons' place until they are sent or left. */
  step?: { label: string; placeholder: string; send: string; effect: string }
  /** It leads to another page instead of doing something here */
  href?: string
  /** `said` is what a step was filled in with */
  run?: (said: string) => Promise<void>
}

/** The end of every dialog: what the main action causes, its button, then the other ways as plain words. */
export function Actions({
  acts,
  ready = true,
  navigate,
}: {
  acts: Act[]
  /** The main action has what it needs */
  ready?: boolean
  navigate: (path: string) => void
}) {
  const [step, setStep] = useState<Act | null>(null)
  const [said, setSaid] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState('')

  async function run(act: Act, words = '') {
    if (busy) return
    setBusy(act.label)
    setProblem('')
    try {
      await act.run?.(words)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }
  const trouble = problem && (
    <p className="sky-ny-effect" data-blocked role="alert">
      {problem}
    </p>
  )

  if (step?.step) {
    const { label, placeholder, send, effect } = step.step
    return (
      <div className="sky-ny-acts" data-step>
        <label className="sky-ny-step">
          <span className="sky-ny-step-label">{label}</span>
          <Textarea
            className="sky-ny-draft"
            autosize
            minRows={2}
            autoFocus
            maxLength={4000}
            placeholder={placeholder}
            value={said}
            disabled={busy !== null}
            onChange={(event) => setSaid(event.currentTarget.value)}
          />
        </label>
        {trouble || <p className="sky-ny-effect">{effect}</p>}
        <div className="sky-ny-acts-row">
          <Button
            variant="primary"
            disabled={said.trim() === ''}
            loading={busy !== null}
            onClick={() => void run(step, said.trim())}
          >
            {send}
          </Button>
          <Button disabled={busy !== null} onClick={() => setStep(null)}>
            Back
          </Button>
        </div>
      </div>
    )
  }

  const main = acts.find((act) => act.primary)
  const button = (act: Act): ReactNode => {
    const shared = { variant: act.primary ? 'primary' : undefined, children: act.label }
    if (act.href)
      return (
        <Button
          key={act.label}
          component="a"
          href={act.href}
          onClick={(event: MouseEvent<HTMLAnchorElement>) => inPlace(event, () => navigate(act.href!))}
          {...shared}
        />
      )
    return (
      <Button
        key={act.label}
        disabled={(busy !== null && busy !== act.label) || (act.primary && !ready)}
        loading={busy === act.label}
        onClick={() => (act.step ? setStep(act) : void run(act))}
        {...shared}
      />
    )
  }
  return (
    <div className="sky-ny-acts">
      {trouble || (main?.effect && <p className="sky-ny-effect">{main.effect}</p>)}
      <div className="sky-ny-acts-row">
        {main && button(main)}
        {acts.filter((act) => act !== main).map(button)}
      </div>
    </div>
  )
}
