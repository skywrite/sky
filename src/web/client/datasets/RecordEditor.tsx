import { Button, Modal, Textarea, TextInput } from '@mantine/core'
import { useState } from 'react'
import { mutationLabel, type Column, type Page, type Row } from '#lib/datasets/protocol.ts'
import { datasetRequest, message } from './api.ts'
import { ColumnFields } from './ColumnFields.tsx'

export type Editing = { op: 'append' | 'schema' } | { op: 'update' | 'delete'; row: Row }
export function RecordEditor({
  edit,
  page,
  close,
  saved,
}: {
  edit: Editing
  page: Page
  close: () => void
  saved: () => void
}) {
  const row = 'row' in edit ? edit.row : undefined
  const [values, setValues] = useState(row?.values ?? {})
  const [column, setColumn] = useState<Column>({ name: '', type: 'text' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [operationId, setOperationId] = useState(() => crypto.randomUUID())
  const title = mutationLabel[edit.op]
  async function submit() {
    setError('')
    setBusy(true)
    const body =
      edit.op === 'schema' ? { column } : edit.op === 'delete' ? { key: edit.row.key } : { values, key: row?.key }
    try {
      await datasetRequest('/execute', {
        ...body,
        op: edit.op,
        id: page.dataset.id,
        revision: page.revision,
        operationId,
      })
      saved()
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return (
    <Modal
      opened
      title={title + ' · ' + page.dataset.name}
      onClose={() => {
        if (!busy) close()
      }}
    >
      <form
        className="sky-ds-form"
        onChange={() => setOperationId(crypto.randomUUID())}
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <fieldset disabled={busy}>
          {edit.op === 'schema' ? (
            <ColumnFields column={column} change={setColumn} />
          ) : edit.op === 'delete' ? (
            <>
              <p>Delete this record? You can undo it in History until the next change.</p>
              <dl>
                {Object.entries(edit.row.values).map(([name, value]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{value ?? '—'}</dd>
                  </div>
                ))}
              </dl>
            </>
          ) : (
            page.columns.map((c) => {
              const props = { label: c.name + (c.unit ? ' (' + c.unit + ')' : ''), value: String(values[c.name] ?? '') }
              const change = (value: string) => setValues({ ...values, [c.name]: value === '' ? null : value })
              return c.type === 'text' ? (
                <Textarea
                  key={c.name}
                  autosize
                  maxRows={6}
                  {...props}
                  onChange={(e) => change(e.currentTarget.value)}
                />
              ) : (
                <TextInput
                  key={c.name}
                  type={c.type}
                  step="any"
                  {...props}
                  onChange={(e) => change(e.currentTarget.value)}
                />
              )
            })
          )}
          {error && <p role="alert">{error}</p>}
          <div className="sky-ds-line">
            <Button type="submit" loading={busy} variant="primary" color={edit.op === 'delete' ? 'red' : undefined}>
              {edit.op === 'delete' ? 'Delete row' : edit.op === 'schema' ? 'Add column' : 'Save row'}
            </Button>
            <Button type="button" onClick={close} variant="subtle">
              Cancel
            </Button>
          </div>
        </fieldset>
      </form>
    </Modal>
  )
}
