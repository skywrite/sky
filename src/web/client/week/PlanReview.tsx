import { Button, Textarea } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import { type EditorHandle, mountEditor } from '../editor/wysiwyg/mod.ts'
import type { PlanFlow } from './usePlanFlow.ts'

/** The plan in the app's own editor, so it is typed in, and proofread, like any other document. */
function PlanDocument({
  body,
  disabled,
  handle,
  onChange,
}: {
  key?: number
  body: string
  disabled: boolean
  handle: { current: EditorHandle | null }
  onChange: (body: string) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const initial = useRef(body)
  const notify = useRef(onChange)
  notify.current = onChange
  useEffect(() => {
    if (!root.current) return
    const mounted = mountEditor(
      root.current,
      {
        apiPath: '',
        content: initial.current,
        version: 0,
        local: true,
        hideFrontmatter: true,
        resolveImage: () => '',
      },
      { onStatus: () => {}, onConflict: () => {}, onChange: (content) => notify.current(content) },
    )
    root.current.setAttribute('aria-label', 'The week’s plan')
    root.current.setAttribute('role', 'textbox')
    root.current.setAttribute('aria-multiline', 'true')
    handle.current = mounted
    return () => {
      handle.current = null
      mounted.destroy()
    }
  }, [handle])
  useEffect(() => {
    root.current?.setAttribute('contenteditable', String(!disabled))
  }, [disabled])
  return <div ref={root} className="sky-doc-body sky-wysiwyg sky-wplan-document" />
}

/** Step three: the plan as it will be saved. It is edited directly, or changed by asking Sky. */
export function PlanReview({
  flow,
  locked,
  editor,
}: {
  flow: PlanFlow
  locked: boolean
  /** The editor showing the plan, for whoever needs its words as they stand */
  editor: { current: EditorHandle | null }
}) {
  const [refining, setRefining] = useState(false)
  const [feedback, setFeedback] = useState('')
  const plan = flow.state.plan
  if (!plan) return null
  const refine = async () => {
    if (!(await flow.revise(feedback.trim(), editor.current?.content()))) return
    setFeedback('')
    setRefining(false)
  }
  return (
    <>
      <div className="sky-wplan-ask">
        <h2>Your week, as it will be saved</h2>
        <p>Change anything by typing in it.</p>
      </div>
      <PlanDocument key={flow.written} body={plan.body} disabled={locked} handle={editor} onChange={flow.setBody} />
      <div className="sky-mi-refinement">
        <div className="sky-mi-review-tools">
          <Button
            variant="secondary"
            aria-expanded={refining}
            aria-controls="sky-wplan-refine"
            disabled={locked}
            onClick={() => setRefining((open) => !open)}
          >
            Refine with Sky
          </Button>
        </div>
        {refining && (
          <div id="sky-wplan-refine" className="sky-mi-refine-fields">
            <Textarea
              aria-label="Refine with Sky"
              placeholder="What should change?"
              autoFocus
              autosize
              minRows={2}
              maxRows={6}
              maxLength={4000}
              value={feedback}
              disabled={locked}
              onChange={(event) => setFeedback(event.currentTarget.value)}
            />
            <Button
              variant="secondary"
              loading={flow.busy?.action === 'revise'}
              disabled={locked || !feedback.trim()}
              onClick={() => void refine()}
            >
              Refine plan
            </Button>
          </div>
        )}
      </div>
    </>
  )
}
