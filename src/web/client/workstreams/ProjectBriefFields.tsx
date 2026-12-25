import { Textarea, TextInput } from '@mantine/core'
import { useState } from 'react'
import type { CaptureFlow } from './useCaptureFlow.ts'

const groups = [
  ['goals', 'Goals', 'Goal', 'Add goal'],
  ['decisions', 'Decisions Ahead', 'Decision', 'Add decision'],
  ['actions', 'First Actions', 'Action', 'Add action'],
  ['missing', 'Missing Evidence', 'Missing source', 'Add missing source'],
] as const

export function ProjectBriefFields({
  flow,
  editing = false,
  compact = false,
}: {
  flow: CaptureFlow
  editing?: boolean
  compact?: boolean
}) {
  const { data: d, update, disabled } = flow
  const [fields, toggle] = useState<string[]>([])
  const show = (key: string) => editing || fields.includes(key)
  const action = (key: string, active: boolean) => (
    <button
      className="builder-link"
      aria-label={compact ? (active ? 'Done editing ' : 'Edit ') + key : undefined}
      disabled={disabled}
      onClick={() => toggle(active ? fields.filter((k) => k !== key) : [...fields, key])}
    >
      {active ? 'Done' : 'Edit'}
    </button>
  )
  return (
    <>
      {show('title') || !d.title ? (
        <TextInput
          autoFocus={!compact}
          label="Project name"
          rightSection={compact && !!d.title.trim() ? action('title', true) : undefined}
          rightSectionWidth={compact ? 64 : undefined}
          placeholder="Name your project"
          maxLength={160}
          disabled={disabled}
          value={d.title}
          onChange={(e) => update({ title: e.currentTarget.value })}
        />
      ) : compact ? (
        <div className="builder-pair">
          <h1>{d.title}</h1>
          {action('title', false)}
        </div>
      ) : (
        <h1>{d.title}</h1>
      )}
      <section>
        <div className="builder-pair">
          <h2>What success looks like</h2>
          {!editing && action('outcome', show('outcome'))}
        </div>
        {show('outcome') || !d.outcome ? (
          <Textarea
            aria-label="Outcome"
            placeholder="How will you know this worked?"
            minRows={2}
            autosize
            disabled={disabled}
            value={d.outcome}
            onChange={(e) => update({ outcome: e.currentTarget.value })}
          />
        ) : (
          <p className="project-success">{d.outcome}</p>
        )}
        {d.outcome.trim().length > 2400 && (
          <p role="alert">Shorten the outcome to 2,400 characters to start the project.</p>
        )}
        {!compact && d.response?.suggestedOutcome && d.outcome !== d.intent && (
          <details>
            <summary>Original Request</summary>
            <p>{d.intent}</p>
            <button className="builder-link" disabled={disabled} onClick={() => update({ outcome: d.intent })}>
              Use my wording
            </button>
          </details>
        )}
      </section>
      {!compact && (
        <section>
          <div className="builder-pair">
            <h2>What we know</h2>
            {!editing && action('understanding', show('understanding'))}
          </div>
          {show('understanding') ? (
            <Textarea
              aria-label="Current situation"
              autosize
              maxLength={2400}
              disabled={disabled}
              value={d.understanding}
              placeholder="What’s already happened?"
              onChange={(e) => update({ understanding: e.currentTarget.value })}
            />
          ) : (
            <p>{d.understanding || 'Add context as the work unfolds.'}</p>
          )}
        </section>
      )}
      {groups.map(([field, title, label, add]) => {
        const rows = d[field]
        const change = (values: string[]) => update({ [field]: values })
        const visible = show(field)
        if (!visible && !rows.some((row) => row.trim())) return null
        return (
          <section key={field}>
            <div className="builder-pair">
              <h2>{title}</h2>
              {!editing && action(field, visible)}
            </div>
            {visible ? (
              <>
                {rows.map((value, index) => (
                  <div key={index} className="project-edit-line">
                    <Textarea
                      aria-label={field === 'actions' && !index ? 'First result' : label + ' ' + (index + 1)}
                      disabled={disabled}
                      autosize
                      maxLength={500}
                      value={value}
                      placeholder={label}
                      onChange={(e) => change(rows.map((v, i) => (i === index ? e.currentTarget.value : v)))}
                    />
                    <button
                      className="builder-link"
                      aria-label={'Remove ' + label + ' ' + (index + 1)}
                      disabled={disabled}
                      onClick={() => change(rows.filter((_, i) => i !== index))}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <button
                  className="builder-link"
                  disabled={disabled || rows.length >= 100}
                  onClick={() => change([...rows, ''])}
                >
                  ＋ {add}
                </button>
              </>
            ) : (
              <ul>
                {rows
                  .filter((text) => text.trim())
                  .map((text, i) => (
                    <li key={i}>{text}</li>
                  ))}
              </ul>
            )}
          </section>
        )
      })}
    </>
  )
}
