import { Textarea } from '@mantine/core'
import { useState } from 'react'
import { futureRequest } from '../future/request.ts'
import { Actions } from './Actions.tsx'
import { type DialogProps, tomorrow } from './dialog.ts'
import { Options } from './Options.tsx'
import { Sheet } from './Sheet.tsx'

/** An open decision: its options as the decision wizard laid them out, or the person's own words. */
export function DecisionDialog(props: DialogProps<'decision'>) {
  const { need, picked, close, navigate, settled } = props
  const { options } = need
  const [chosen, setChosen] = useState(picked)
  const [own, setOwn] = useState(options.length === 0)
  const [call, setCall] = useState('')
  const [why, setWhy] = useState('')
  const option = !own && chosen !== null ? options[chosen] : undefined
  const decision = own ? call.trim() : (option?.title ?? '')
  return (
    <Sheet need={need} close={close} navigate={navigate}>
      {options.length > 0 && (
        <Options
          options={options.map(({ title, why: detail, suggested }) => ({ label: title, detail, suggested }))}
          chosen={own ? null : chosen}
          carried={picked}
          choose={(at) => {
            setChosen(at)
            setOwn(false)
          }}
        />
      )}
      {own && (
        <Textarea
          className="sky-ny-draft"
          label="What did you decide?"
          autosize
          minRows={1}
          autoFocus
          maxLength={4000}
          value={call}
          onChange={(event) => setCall(event.currentTarget.value)}
        />
      )}
      {(own || option) && (
        <Textarea
          className="sky-ny-draft"
          label="Why? (optional)"
          autosize
          minRows={1}
          maxLength={4000}
          value={why}
          onChange={(event) => setWhy(event.currentTarget.value)}
        />
      )}
      <Actions
        navigate={navigate}
        ready={decision !== ''}
        acts={[
          ...(own || option
            ? [
                {
                  label: 'Save decision',
                  effect: 'Sky keeps it with your decisions, dated today.',
                  primary: true,
                  run: async () => {
                    await futureRequest(`/decision/${encodeURIComponent(need.name)}/decide`, {
                      revision: need.revision,
                      decision,
                      when: need.day,
                      why: why.trim(),
                      inForce: false,
                    })
                    settled(`You decided: ${decision}`, need.href)
                  },
                },
              ]
            : []),
          ...(own ? [] : [{ label: 'Something else', run: async () => setOwn(true) }]),
          { label: options.length > 0 ? 'See how it was weighed' : 'Weigh it with Sky', href: need.href },
          tomorrow(props),
        ]}
      />
    </Sheet>
  )
}
