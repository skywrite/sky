import { Button, Checkbox, NativeSelect, Textarea } from '@mantine/core'
import { useEffect, useState } from 'react'
import { CAPTURE_HORIZON_CHOICES, type CaptureHorizon } from '#lib/workstreams/captureTypes.ts'
import { errorText, request, type Recipients } from '../collections/api.ts'
import { ProjectBriefFields } from './ProjectBriefFields.tsx'
import { ProjectDocumentsPicker } from './ProjectDocumentsPicker.tsx'
import type { CaptureFlow } from './useCaptureFlow.ts'

function Team({ flow }: { flow: CaptureFlow }) {
  const { data, update, disabled } = flow
  const [agents, set] = useState<Recipients['agents']>()
  const [error, fail] = useState('')
  useEffect(() => {
    const job = new AbortController()
    void request<Recipients>('recipients', undefined, job.signal)
      .then((r) => set(r.agents))
      .catch((e) => {
        if (!job.signal.aborted) fail(errorText(e))
      })
    return () => job.abort()
  }, [])
  const team = data.team
  const remaining = agents?.filter((a) => !team.some((m) => m.key === a.key)) ?? []
  return (
    <>
      <Textarea
        label="People"
        placeholder="One name per line"
        value={data.people}
        autosize
        maxLength={3000}
        disabled={disabled}
        onChange={(e) => update({ people: e.currentTarget.value })}
      />
      {team.map((m) => (
        <div className="builder-pair" key={m.key}>
          <strong>{m.name}</strong>
          <NativeSelect
            aria-label={'Role for ' + m.name}
            value={m.role}
            disabled={disabled}
            data={[
              { value: 'contributor', label: 'Contributor' },
              { value: 'reviewer', label: 'Reviewer' },
              ...(!team.some((t) => t.role === 'lead' && m !== t) ? [{ value: 'lead', label: 'Lead' }] : []),
            ]}
            onChange={(e) =>
              update({ team: team.map((t) => (t === m ? { ...m, role: e.currentTarget.value as typeof m.role } : t)) })
            }
          />
          <button
            className="builder-link"
            disabled={disabled}
            onClick={() => update({ team: team.filter((t) => t !== m) })}
          >
            Remove
          </button>
        </div>
      ))}
      {error ? (
        <p role="alert">{error}</p>
      ) : !agents ? (
        <small>Checking agents…</small>
      ) : remaining.length ? (
        <NativeSelect
          label="Agents"
          value=""
          disabled={disabled}
          data={[
            { value: '', label: 'Add an agent' },
            ...remaining.map((a) => ({ value: a.key, label: a.name + ' · ' + a.role })),
          ]}
          onChange={(e) => {
            const a = remaining.find((agent) => agent.key === e.currentTarget.value)
            if (a) update({ team: [...team, { key: a.key, name: a.name, role: 'contributor' }] })
          }}
        />
      ) : (
        !team.length && <small>You can add an agent later from Team.</small>
      )}
      <small>Adding people and agents won’t share documents, notify anyone or start assignments.</small>
    </>
  )
}
export function CaptureReview({ flow }: { flow: CaptureFlow }) {
  const { data: d, disabled, locked, saving, update, create, error, issue } = flow
  const [editing, edit] = useState(!d.response)
  const [team, expand] = useState(false)
  const canStart = !!d.title.trim() && !!d.outcome.trim() && d.outcome.trim().length <= 2400
  return (
    <div className="sky-scroll builder-page builder-review-page">
      <div className="builder-review project-review">
        <div className="builder-pair">
          <small>{d.parentId ? 'Sub-project brief' : 'Project brief'}</small>
          <button
            className="builder-link"
            disabled={disabled}
            onClick={() => {
              edit(!editing)
            }}
          >
            {editing ? 'Preview brief' : 'Edit brief'}
          </button>
        </div>
        <ProjectBriefFields key={String(editing)} flow={flow} editing={editing} />
        <ProjectDocumentsPicker flow={flow} />
        <details className="project-options" open={team} onToggle={(e) => expand(e.currentTarget.open)}>
          <summary>
            Team <span>{d.team.length || d.people.trim() ? 'Edit' : 'Optional'}</span>
          </summary>
          {team && <Team flow={flow} />}
        </details>
        <NativeSelect
          label="Timing"
          value={d.horizon ?? ''}
          data={[{ value: '', label: 'No timing set' }, ...CAPTURE_HORIZON_CHOICES]}
          disabled={disabled}
          onChange={(e) => update({ horizon: (e.currentTarget.value || undefined) as CaptureHorizon | undefined })}
        />
        <Checkbox
          checked={d.assist}
          label="Let Sky check in and prepare next steps"
          disabled={disabled}
          onChange={(e) => update({ assist: e.currentTarget.checked })}
        />
        {(error || issue) && <p role="alert">{error || issue}</p>}
        <footer className="builder-pair">
          <span>{!canStart ? 'Add a project name and a clear outcome.' : ''}</span>
          <Button
            variant="primary"
            disabled={!canStart || saving || flow.preparing}
            loading={saving}
            onClick={() => void create()}
          >
            {locked && error ? 'Retry saving' : 'Start project'}
          </Button>
        </footer>
      </div>
    </div>
  )
}
