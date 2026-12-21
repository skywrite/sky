import { Button, Checkbox, Textarea, TextInput } from '@mantine/core'
import { fileHref } from '../explorer/explorer.tsx'
import { ProjectDocumentsPicker } from './ProjectDocumentsPicker.tsx'
import { ProjectGoals } from './ProjectGoals.tsx'
import type { CaptureFlow } from './useCaptureFlow.ts'

export function CaptureReview({ flow }: { flow: CaptureFlow }) {
  const { outcome, setOutcome, result, editing, setEditing, locked, assist, setAssist, move } = flow
  return (
    <div className="sky-workstream-capture-review">
      {!flow.weekOnly && (
        <TextInput
          className="sky-project-name"
          label="Project name"
          placeholder="Name your project"
          maxLength={160}
          value={flow.projectName}
          disabled={locked}
          onChange={(event) => flow.rename(event.currentTarget.value)}
        />
      )}
      <div className="sky-workstream-capture-review-label">
        <span>What success looks like</span>
        {!editing && (
          <Button onClick={() => setEditing(true)} disabled={locked}>
            Edit outcome
          </Button>
        )}
      </div>
      {editing ? (
        <div className="sky-workstream-capture-edit">
          <Textarea
            label="Outcome"
            autosize
            minRows={2}
            maxRows={7}
            value={outcome}
            onChange={(event) => setOutcome(event.currentTarget.value)}
            disabled={locked}
          />
          {result?.suggestedOutcome && result.suggestedOutcome !== outcome && (
            <div className="sky-workstream-capture-suggestion">
              <span>Suggested wording</span>
              <p>{result.suggestedOutcome}</p>
              <Button onClick={() => setOutcome(result.suggestedOutcome!)} disabled={locked}>
                Use suggested wording
              </Button>
            </div>
          )}
          <Button onClick={() => setEditing(false)}>Done editing</Button>
        </div>
      ) : (
        <p className="sky-workstream-capture-outcome">{outcome}</p>
      )}
      {!editing && result?.suggestedOutcome && result.suggestedOutcome !== outcome && (
        <Button className="sky-workstream-capture-sharpen" onClick={() => setEditing(true)} disabled={locked}>
          Sharpen wording
        </Button>
      )}
      {outcome.trim().length > 2400 && (
        <p role="alert" className="sky-workstream-capture-hint">
          Shorten the outcome to 2,400 characters before saving. Your full intention is preserved.
        </p>
      )}
      {!flow.weekOnly && (
        <>
          <ProjectGoals creating goals={flow.goals} change={flow.setGoals} disabled={locked} />
          <Textarea
            label="First result"
            autosize
            maxRows={4}
            maxLength={500}
            value={flow.firstStep}
            disabled={locked}
            description="Optional. This becomes the first action in Work."
            placeholder="What would move this forward?"
            onChange={(event) => flow.setFirstResult(event.currentTarget.value)}
          />
          <ProjectDocumentsPicker
            project={flow.projectName}
            value={flow.documents}
            change={flow.setDocuments}
            disabled={locked}
          />
          {(result?.understanding || !!result?.sources.length || result?.contextLimited) && (
            <details className="sky-workstream-capture-sources">
              <summary>Context Sky found</summary>
              <Textarea
                label="Current situation"
                value={flow.situation}
                autosize
                maxLength={2400}
                disabled={locked}
                onChange={(event) => flow.setUnderstanding(event.currentTarget.value)}
              />
              {result.sources.length > 0 && (
                <p>
                  Keep these notes as project context. Unchecking a note clears any unedited summary and suggested first
                  result.
                </p>
              )}
              {result.sources.map((source) => (
                <div className="skc-pair" key={source.id}>
                  <Checkbox
                    label={source.label || source.path}
                    checked={!flow.omit.includes(source.path)}
                    disabled={locked}
                    onChange={(event) =>
                      flow.setOmit(
                        event.currentTarget.checked
                          ? flow.omit.filter((v) => v !== source.path)
                          : [...flow.omit, source.path],
                      )
                    }
                  />
                  <a href={fileHref(source.path)} target="_blank" rel="noreferrer">
                    Open ↗
                  </a>
                </div>
              ))}
              {result.contextLimited && <p>Sky only checked a selection of recent notes.</p>}
            </details>
          )}
        </>
      )}
      <div className="sky-workstream-capture-review-timing">
        <span>Timing</span>
        <Button disabled={locked} onClick={() => move(1)}>
          {result!.horizonLabel} · Change
        </Button>
      </div>
      {result?.horizon === 'this-week' && (
        <Checkbox
          label="Keep this as a project"
          checked={!flow.weekOnly}
          onChange={(e) => flow.setKeepProject(e.target.checked)}
          disabled={locked}
        />
      )}
      {flow.weekOnly ? (
        <p className="sky-workstream-capture-hint">This will go into your week plan.</p>
      ) : (
        <Checkbox
          checked={assist}
          onChange={(event) => setAssist(event.currentTarget.checked)}
          label="Let Sky check in and prepare next steps"
          disabled={locked}
        />
      )}
    </div>
  )
}
