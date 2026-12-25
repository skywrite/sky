import { ActionIcon, Button, Checkbox, Modal, TextInput } from '@mantine/core'
import { useRef, useState } from 'react'
import { blank, count, type Filter } from '../../../service/handler/collections/types.ts'
import { Paperclip } from '../chat/chatFiles.tsx'
import { DocumentRows } from '../collections/DocumentRows.tsx'
import { IncludedCollections } from '../collections/IncludedCollections.tsx'
import { PurposeEditor } from '../collections/PurposeEditor.tsx'
import { useMatches } from '../collections/useMatches.ts'
import type { CaptureFlow } from './useCaptureFlow.ts'

async function copyFiles(value: Filter, files: File[]) {
  let next = value
  const errors: string[] = []
  for (const entry of files) {
    const body = new FormData()
    body.set('file', entry)
    try {
      const response = await fetch('/collections/_api/project/file', { method: 'POST', body })
      const result = await response.json()
      if (!response.ok || !result.id) throw new Error(result.message || 'Copy failed. Try again.')
      next = toggle(next, result.id, false)
    } catch (e) {
      errors.push(entry.name + ' · ' + (e instanceof Error ? e.message : 'Could not copy. Try again.'))
    }
  }
  return { next, errors }
}

export function ProjectDocumentsPicker({
  flow,
  placement = 'review',
  inactive,
  pasted,
  clearPaste,
}: {
  flow: CaptureFlow
  placement?: 'composer' | 'conversation' | 'review'
  inactive?: boolean
  pasted?: File[]
  clearPaste?: () => void
}) {
  const [picking, open] = useState(false)
  const [issue, fail] = useState('')
  async function attach() {
    if (!pasted?.length || disabled) return
    fail('')
    flow.prepare(true)
    try {
      const { next, errors } = await copyFiles(value, pasted)
      apply(next)
      fail(errors.join(' '))
      clearPaste?.()
    } finally {
      flow.prepare(false)
    }
  }
  const { data, disabled, update } = flow
  const value = { ...blank, ...data.documents }
  function apply({ include, exclude, children, searchFiles, purpose, findings }: Filter) {
    const inputs = (v: typeof data.documents) =>
      JSON.stringify([v.include, v.exclude, v.children ?? [], !!v.searchFiles])
    const documents = { include, exclude, children, searchFiles, purpose, findings }
    const changed = data.response && inputs(data.documents) !== inputs(documents)
    update(
      { documents, ...(changed && { documentsChanged: true }) },
      purpose !== data.documents.purpose ? ['purpose'] : [],
    )
  }
  const selected = !!(value.include.length || value.children?.length || value.findings?.length)
  const dialog = picking && (
    <Picker value={value} apply={apply} close={() => open(false)} selectedOnly={placement === 'review'} />
  )
  const attachments = value.include.length + (value.children?.length ?? 0)
  const label = attachments
    ? [
        value.include.length ? count(value.include.length) : '',
        value.children?.length ? count(value.children.length, 'collection') : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : 'Add documents or collections'
  if (placement === 'composer')
    return (
      <>
        {!!pasted?.length && (
          <div className="project-paste">
            <span>
              Copy {pasted.length === 1 ? pasted[0]!.name : pasted.length + ' files'} to Library and attach to this
              project? Copies stay in Library if you leave the draft. Existing sharing rules apply.
            </span>
            <button className="builder-link" disabled={disabled} onClick={clearPaste}>
              Cancel
            </button>
            <Button disabled={disabled} onClick={() => void attach()}>
              {flow.preparing ? 'Copying…' : 'Copy and attach'}
            </Button>
          </div>
        )}
        {issue && (
          <div className="project-paste" role="alert">
            {issue}{' '}
            <button className="builder-link" onClick={() => fail('')}>
              Dismiss
            </button>
          </div>
        )}
        <ActionIcon
          aria-label={label}
          title={label}
          variant="subtle"
          className="project-attach"
          disabled={disabled || inactive || !!pasted?.length}
          onClick={() => open(true)}
        >
          <Paperclip />
          {attachments > 0 && <span className="project-attach-count">{attachments}</span>}
        </ActionIcon>
        {dialog}
      </>
    )
  if (placement === 'conversation')
    return (
      <>
        <Button
          variant="secondary"
          leftSection={<Paperclip />}
          disabled={disabled || inactive}
          onClick={() => open(true)}
        >
          {data.documentsChanged ? 'Change documents' : 'Add documents'}
        </Button>
        {dialog}
      </>
    )
  return (
    <div className="skc-select project-choose">
      <div className="builder-pair">
        <h2>Documents</h2>
        <button type="button" className="builder-link" disabled={disabled} onClick={() => open(true)}>
          Choose sources
        </button>
      </div>
      <p>Sky will create a private collection for this project.</p>
      {selected && <Selection value={value} change={apply} disabled={disabled} />}
      {value.exclude.length > 0 && (
        <details>
          <summary>Excluded ({value.exclude.length})</summary>
          {value.exclude.map((id) => (
            <div className="builder-pair" key={id}>
              <span>{id.split('/').at(-1)}</span>
              <button
                className="builder-link"
                disabled={disabled}
                onClick={() => apply({ ...value, exclude: value.exclude.filter((p) => p !== id) })}
              >
                Undo exclusion
              </button>
            </div>
          ))}
        </details>
      )}
      <PurposeEditor filter={value} change={apply} disabled={disabled} prepare={flow.prepare} />
      {data.response?.contextLimited && (
        <small>Sky reviewed a selection of excerpts. Check the originals for anything important.</small>
      )}
      {dialog}
    </div>
  )
}
function toggle(value: Filter, id: string, selected: boolean) {
  const include = value.include.filter((v) => v !== id)
  const exclude = value.exclude.filter((v) => v !== id)
  if (!selected) include.push(id)
  else exclude.push(id)
  return { ...value, include, exclude }
}
function Selection({ value, change, disabled }: { value: Filter; change: (v: Filter) => void; disabled: boolean }) {
  const { data: result, issue, more } = useMatches(value, '')
  // Keep the disclosure open while exclusions and pagination update the membership.
  const previous = useRef(result)
  if (result) previous.current = result
  const data = result ?? previous.current
  if (issue) return <p role="alert">{issue}</p>
  if (!data) return <small>Checking selection…</small>
  const rows = data.rows.filter((d) => !value.exclude.includes(d.id))
  return (
    <details>
      <summary>Review {count(data.count)}</summary>
      <DocumentRows
        rows={rows}
        checked={() => true}
        toggle={(id) => {
          if (!disabled) change(toggle(value, id, true))
        }}
      />
      {data.total > data.rows.length && <Button onClick={more}>Show more</Button>}
      {data.missing.map((id) => (
        <p key={id} role="alert">
          Unavailable · {id.split('/').at(-1)} <Button onClick={() => change(toggle(value, id, true))}>Remove</Button>
        </p>
      ))}
    </details>
  )
}
function Browse({
  value,
  change,
  disabled,
  prepare,
  selectedOnly = false,
}: {
  value: Filter
  change: (v: Filter) => void
  disabled: boolean
  prepare: (active: boolean) => void
  selectedOnly?: boolean
}) {
  const [q, search] = useState('')
  const [browse, show] = useState(!selectedOnly)
  const [copying, copy] = useState(false)
  const [issue, fail] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const selected = useMatches(value, '')
  const results = useMatches(blank, q, undefined, true)
  const chosen = new Set(selected.data?.rows.map((row) => row.id))
  const checked = (id: string) => !value.exclude.includes(id) && (value.include.includes(id) || chosen.has(id))
  const list = browse ? results : selected
  async function upload(files: File[]) {
    prepare(true)
    copy(true)
    fail('')
    const { next, errors } = await copyFiles(value, files)
    change(next)
    prepare(false)
    copy(false)
    fail(errors.join(' '))
  }
  return (
    <>
      <IncludedCollections
        value={value.children ?? []}
        disabled={disabled || copying}
        change={(children) => change({ ...value, children })}
      />
      <TextInput
        aria-label="Search documents"
        placeholder="Find a document, meeting or message…"
        value={q}
        onFocus={() => show(true)}
        onChange={(e) => {
          search(e.currentTarget.value)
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
        <button
          className="builder-link"
          type="button"
          disabled={copying || disabled}
          onClick={() => file.current?.click()}
        >
          {copying ? 'Copying…' : 'Copy files to Library'}
        </button>
        <input
          hidden
          type="file"
          ref={file}
          multiple
          accept=".md,.txt,.docx,.pdf,.csv,.xls,.xlsx"
          onChange={(e) => {
            void upload(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
      </div>
      <small>Copied files stay in Library even if you leave this draft. Existing Library sharing rules apply.</small>
      {issue && <p role="alert">{issue}</p>}
      <Checkbox
        label="Search inside other supported files for matches"
        description="Sky can read files attached to the documents you select."
        disabled={disabled || copying}
        checked={!!value.searchFiles}
        onChange={(e) => change({ ...value, searchFiles: e.currentTarget.checked, findings: undefined })}
      />
      <div className="skc-picks">
        {list.issue ? (
          <p role="alert">
            {list.issue}
            <Button onClick={list.retry}>Retry</Button>
          </p>
        ) : (
          <>
            <DocumentRows
              rows={list.data?.rows ?? []}
              term={browse ? q : ''}
              checked={checked}
              toggle={(id) => {
                if (!disabled && !copying) change(toggle(value, id, checked(id)))
              }}
            />
            {list.data ? (
              <>
                {!list.data.rows.length && (
                  <p>
                    {browse
                      ? 'No documents found. Try a different search.'
                      : 'Browse documents or include a collection to start.'}
                  </p>
                )}
                {list.data.total > list.data.rows.length && <Button onClick={list.more}>Show more</Button>}
              </>
            ) : (
              <p>Checking documents…</p>
            )}
          </>
        )}
      </div>
    </>
  )
}
function Picker({
  value,
  apply,
  close,
  selectedOnly,
}: {
  value: Filter
  apply: (draft: Filter) => void
  close: () => void
  selectedOnly: boolean
}) {
  const [draft, set] = useState(value)
  const [copying, prepare] = useState(false)
  return (
    <Modal
      opened
      onClose={() => {
        if (!copying) close()
      }}
      withCloseButton={!copying}
      title="Choose project documents"
      size="lg"
    >
      <div className="skc-dialog project-choose">
        <Browse value={draft} change={set} disabled={copying} prepare={prepare} selectedOnly={selectedOnly} />
        <div className="sky-dialog-actions">
          <Button disabled={copying} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={copying}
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
