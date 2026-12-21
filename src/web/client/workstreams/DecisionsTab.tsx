import { Button } from '@mantine/core'
import { ActivitySchema } from '#lib/workstreams/types.ts'
import { ActivityRow } from './ActivityRow.tsx'
import { complete, useWorkstreamDetail } from './WorkstreamDetailContext.ts'

export function DecisionsTab() {
  const { item, activityActions, busy } = useWorkstreamDetail()
  const decisions = item.activities.filter((a) => a.kind === 'decision' && !a.subworkstreamId)
  const past = decisions.filter(complete)
  const open = decisions.filter((a) => !complete(a))
  return (
    <>
      <section className="sky-workstream-section">
        <div className="sky-workstream-section-head">
          <h3>Open decisions</h3>
          <Button
            disabled={busy}
            onClick={() =>
              activityActions.edit(
                ActivitySchema.parse({
                  id: crypto.randomUUID(),
                  title: 'New decision',
                  kind: 'decision',
                }),
              )
            }
          >
            ＋ Add decision
          </Button>
        </div>
        {!open.length && (
          <p className="sky-workstream-hint">No open decisions. Add a question when the project needs a choice.</p>
        )}
        {open.map((a) => (
          <ActivityRow key={a.id} activity={a} />
        ))}
      </section>
      {!!past.length && (
        <section className="sky-workstream-section">
          <h3>Decision history</h3>
          {past.map((a) => (
            <ActivityRow key={a.id} activity={a} />
          ))}
        </section>
      )}
    </>
  )
}
