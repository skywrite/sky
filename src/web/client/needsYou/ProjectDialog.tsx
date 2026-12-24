import { Textarea } from '@mantine/core'
import { useState } from 'react'
import { Actions } from './Actions.tsx'
import { ask } from './api.ts'
import { type DialogProps, tomorrow } from './dialog.ts'
import { Options } from './Options.tsx'
import { Sheet } from './Sheet.tsx'

/** A project's open question. The answer is recorded in the project, where Sky and the plan pick it up. */
export function ProjectDialog(props: DialogProps<'project'>) {
  const { need, picked, close, navigate, settled } = props
  const answers = need.answers ?? []
  const [chosen, setChosen] = useState(picked)
  const [result, setResult] = useState(picked === null ? '' : (answers[picked]?.says ?? ''))
  return (
    // The row asks it in one line. Here there is room for the project's own words.
    <Sheet need={need} line={{ ...need.line, text: need.question }} why={need.title} close={close} navigate={navigate}>
      {need.notes && <p className="sky-ny-notes">{need.notes}</p>}
      {answers.length > 0 && (
        <Options
          options={answers.map(({ short, says }) => ({ label: short, detail: says }))}
          chosen={chosen}
          carried={picked}
          choose={(at) => {
            setChosen(at)
            setResult(answers[at]!.says)
          }}
        />
      )}
      <div>
        {need.recommendation && (
          <p className="sky-ny-suggests">
            <b>Sky suggests:</b> {need.recommendation}
          </p>
        )}
        <Textarea
          className="sky-ny-draft"
          aria-label="Your decision"
          placeholder="Your decision, in a sentence"
          autosize
          minRows={1}
          maxLength={20_000}
          value={result}
          onChange={(event) => {
            setResult(event.currentTarget.value)
            setChosen(null)
          }}
        />
      </div>
      <Actions
        navigate={navigate}
        ready={result.trim() !== ''}
        acts={[
          {
            label: 'Save decision',
            effect: `It is recorded in ${need.title}.`,
            primary: true,
            run: async () => {
              await ask(
                `/workstreams/_api/${encodeURIComponent(need.project)}/activities/${encodeURIComponent(need.activity)}/resolve`,
                { revision: need.revision, result: result.trim() },
              )
              settled(`You decided: ${result.trim()}`, need.href)
            },
          },
          { label: 'Open the project', href: need.href },
          tomorrow(props),
        ]}
      />
    </Sheet>
  )
}
