import { Button, TextInput } from '@mantine/core'
import type { ReactNode } from 'react'
import { count, followUpSeparator, type QueryPlan } from '../../../service/handler/collections/types.ts'
import { ObjectHistory } from '../conversation/ObjectHistory.tsx'
import { QueryDetails } from './QueryDetails.tsx'
import type { Refinement } from './useCollectionQuery.ts'
import './CollectionConversation.css'

export function CollectionConversation({
  request,
  edits,
  plan,
  pending,
  failed,
  turn,
  type,
  refine,
  restore,
  retry,
  literal,
  filters,
  children,
}: {
  request: string
  edits: Refinement[]
  plan?: QueryPlan | null
  pending: boolean
  failed?: boolean
  turn: string
  type: (value: string) => void
  refine: (text: string, previous: QueryPlan) => void
  restore: (at: number) => void
  retry: () => void
  literal: () => void
  filters: () => void
  children: ReactNode
}) {
  const latest = edits.at(-1)
  const remaining = 500 - (plan?.rule[1].length ?? 0) - followUpSeparator.length
  return (
    <ObjectHistory
      kind="collection"
      id="search"
      summary={edits.length === 1 ? '1 earlier search' : edits.length + ' earlier searches'}
      header={
        latest && (
          <>
            <span className="skc-refinement">{latest.text}</span>
            <button type="button" className="skc-link" onClick={() => restore(edits.length - 1)}>
              {latest.previous ? 'Undo refinement' : 'Run previous search'}
            </button>
          </>
        )
      }
      snapshots={edits.map(({ previous, count: n }, at) => (
        <div className="skc-prior">
          <div className="skc-pair">
            <strong>{at ? edits[at - 1]?.text : request}</strong>
            <button type="button" className="skc-link" onClick={() => restore(at)}>
              {previous ? 'Restore search' : 'Run search'}
            </button>
          </div>
          {previous && <QueryDetails rule={previous.rule} label={previous.label} />}
          {n !== undefined && <small>{count(n)} at the time</small>}
        </div>
      ))}
    >
      {pending ? (
        <div className="skc-refine">
          <small role="status">{latest ? 'Updating the search…' : 'Searching notebook…'}</small>
          {!latest && (
            <button type="button" className="skc-link" onClick={literal}>
              Search as typed
            </button>
          )}
        </div>
      ) : plan ? (
        <div className="skc-refine" aria-label="Notebook query" role="group">
          <QueryDetails rule={plan.rule} label={plan.label}>
            <button type="button" className="skc-link" onClick={filters}>
              Add filter
            </button>
            {!latest && (
              <button type="button" className="skc-link" onClick={literal}>
                Search as typed
              </button>
            )}
          </QueryDetails>
        </div>
      ) : latest || failed ? (
        <div className="skc-refine">
          {latest ? (
            <small role="alert">
              Couldn’t apply that refinement. {latest.previous ? 'Showing your previous results. ' : ''}Retry or undo it
              before saving.
            </small>
          ) : (
            <small role="status">Couldn’t build a notebook query. Searching as typed.</small>
          )}
          <button type="button" className="skc-link" onClick={retry}>
            Retry
          </button>
        </div>
      ) : null}
      {plan && remaining > 0 && (
        <form
          className="skc-follow"
          onSubmit={(e) => {
            e.preventDefault()
            if (turn.trim() && turn.trim().length <= remaining) refine(turn.trim(), plan)
          }}
        >
          <TextInput
            aria-label="Refine this request"
            placeholder="Refine, e.g. only last quarter"
            value={turn}
            maxLength={remaining}
            onChange={(e) => type(e.target.value)}
          />
          <Button type="submit" disabled={!turn.trim()}>
            Refine
          </Button>
        </form>
      )}
      {children}
    </ObjectHistory>
  )
}
