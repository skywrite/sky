import { Button, Modal, TextInput } from '@mantine/core'
import { useState } from 'react'
import { blank, count, type Filter } from '../../../service/handler/collections/types.ts'
import { DocumentRows } from '../collections/DocumentRows.tsx'
import { IncludedCollections } from '../collections/IncludedCollections.tsx'
import { useMatches } from '../collections/useMatches.ts'

export function ProjectDocumentsPicker({
  value,
  project,
  change,
  disabled,
}: {
  value: Filter
  project: string
  change: (filter: Filter) => void
  disabled: boolean
}) {
  const [picking, open] = useState(false)
  const hasSelection = !!(value.include.length || value.children?.length)
  return (
    <section className="skc-select sky-project-documents">
      <div className="skc-pair">
        <h3>Project documents</h3>
        <Button disabled={disabled} onClick={() => open(true)}>
          Choose sources
        </Button>
      </div>
      {hasSelection ? (
        <Selection value={value} />
      ) : (
        <p className="sky-workstream-capture-hint">
          Your project gets a private collection. You can add documents now or later.
        </p>
      )}
      {picking && <Picker project={project} value={value} apply={change} close={() => open(false)} />}
    </section>
  )
}

function Selection({ value }: { value: Filter }) {
  const { data, issue, more } = useMatches(value, '')
  if (issue) return <p role="alert">{issue}</p>
  if (!data) return <p>Checking your selection…</p>
  return (
    <details>
      <summary>{count(data.count)} selected · Review</summary>
      <DocumentRows rows={data.rows.filter((d) => !value.exclude.includes(d.id))} />
      {data.total > data.rows.length && <Button onClick={more}>Show more</Button>}
    </details>
  )
}

function Picker({
  value,
  apply,
  close,
  project,
}: {
  value: Filter
  project: string
  apply: (selection: Filter) => void
  close: () => void
}) {
  const [draft, set] = useState(value)
  const [query, search] = useState('')
  const [browse, show] = useState(false)
  const selected = useMatches(draft, '', undefined, false, undefined, project.trim())
  const results = useMatches(blank, query, undefined, true)
  const list = browse ? results : selected
  const chosen = new Set(selected.data?.rows.map((row) => row.id))
  const checked = (id: string) => !draft.exclude.includes(id) && (draft.include.includes(id) || chosen.has(id))
  const toggle = (id: string) => {
    const include = draft.include.filter((v) => v !== id)
    const exclude = draft.exclude.filter((v) => v !== id)
    if (checked(id)) {
      if (draft.children?.length) exclude.push(id)
    } else include.push(id)
    set({ ...draft, include, exclude })
  }
  return (
    <Modal opened title="Choose project documents" onClose={close} size="lg">
      <div className="skc-select sky-project-documents">
        <IncludedCollections value={draft.children ?? []} change={(children) => set({ ...draft, children })} />
        <TextInput
          aria-label="Search documents"
          placeholder="Find a document…"
          value={query}
          onFocus={() => show(true)}
          onChange={(e) => {
            search(e.target.value)
            show(true)
          }}
        />
        <div className="skc-actions">
          <Button aria-pressed={browse} onClick={() => show(true)}>
            Browse
          </Button>
          <Button aria-pressed={!browse} onClick={() => show(false)}>
            Selected {selected.data ? '· ' + selected.data.count : ''}
          </Button>
        </div>
        <div className="skc-picks">
          {list.issue ? (
            <p role="alert">
              {list.issue} <Button onClick={list.retry}>Retry</Button>
            </p>
          ) : list.data ? (
            <>
              <DocumentRows rows={list.data.rows} term={browse ? query : ''} checked={checked} toggle={toggle} />
              {!browse && !!list.data.related?.length && (
                <>
                  <h3>Suggested for this project</h3>
                  <DocumentRows rows={list.data.related} checked={checked} toggle={toggle} />
                </>
              )}
              {!list.data.rows.length && !list.data.related?.length && (
                <p>
                  {browse
                    ? 'No documents found. Try another search.'
                    : 'Choose a collection above or browse individual documents.'}
                </p>
              )}
              {list.data.total > list.data.rows.length && <Button onClick={list.more}>Show more</Button>}
            </>
          ) : (
            <p>Checking documents…</p>
          )}
        </div>
        <div className="sky-dialog-actions">
          <Button onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!selected.data}
            onClick={() => {
              apply(draft)
              close()
            }}
          >
            Use selection
          </Button>
        </div>
      </div>
    </Modal>
  )
}
