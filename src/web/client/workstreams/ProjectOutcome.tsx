import { Button } from '@mantine/core'
import { useState } from 'react'
import { Prose } from './Prose.tsx'
import { useWorkstreamDetail } from './WorkstreamDetailContext.ts'

export function ProjectOutcome() {
  const { item, openEditor } = useWorkstreamDetail()
  return (
    <section className="sky-workstream-outcome">
      <div className="sky-workstream-section-head">
        <h3>What success looks like</h3>
        <Button size="xs" onClick={() => openEditor('overview')}>
          Edit
        </Button>
      </div>
      <BriefOutcome
        text={
          item.outcome ||
          item.intent ||
          'Describe what you want to accomplish. The outcome can become clearer as you go.'
        }
      />
      {item.due && <span className="sky-workstream-date">By {item.due}</span>}
      {item.state !== 'active' && <span className="sky-workstream-date">{item.state}</span>}
    </section>
  )
}

function BriefOutcome({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  // An outcome copied from a hand-written overview is often a Markdown list; show it as one.
  const list = text.includes('\n')
  const long = text.length > 300 || text.split('\n').length > 3
  const folded = long && !expanded ? 'sky-workstream-brief-clamped' : undefined
  return (
    <div className="sky-workstream-brief-outcome-text">
      {list ? (
        <div className={folded}>
          <Prose text={text} />
        </div>
      ) : (
        <p className={folded}>{text}</p>
      )}
      {long && (
        <Button size="xs" variant="primary-quiet" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show less' : 'Read full outcome'}
        </Button>
      )}
    </div>
  )
}
