import { Button, FileInput, NativeSelect, Textarea, TextInput } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { Column, Receipt } from '#lib/datasets/protocol.ts'
import { datasetRequest, message } from './api.ts'
import { ColumnFields } from './ColumnFields.tsx'
import { datasetHref } from './routes.ts'

const sources = [
  { value: 'sqlite', label: 'SQLite table' },
  { value: 'csv', label: 'CSV table' },
  { value: 'link', label: 'Connect a notebook CSV' },
  { value: 'copy', label: 'Import a CSV copy' },
]
export function NewDataset({ navigate }: { navigate: (to: string) => void }) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [provider, setProvider] = useState('sqlite')
  const [storage, setStorage] = useState('data')
  const [columns, setColumns] = useState<Column[]>([
    { name: 'date', type: 'date' },
    { name: '', type: 'number' },
  ])
  const [file, setFile] = useState('')
  const [files, setFiles] = useState<string[]>([])
  useEffect(() => {
    if (provider !== 'link') return
    const controller = new AbortController()
    datasetRequest<string[]>('/files', undefined, controller.signal)
      .then(setFiles)
      .catch(() => {})
    return () => controller.abort()
  }, [provider])
  const [upload, setUpload] = useState<File | null>(null)
  const [csv, setCsv] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [operationId, setOperationId] = useState(() => crypto.randomUUID())
  async function save() {
    setBusy(true)
    setError('')
    try {
      const base = { name, description, operationId }
      const link = provider === 'link',
        copy = provider === 'copy'
      const body = link
        ? { file: file.trim() }
        : copy
          ? { csv: upload ? await upload.text() : csv }
          : { op: 'create', provider, columns, storage: provider === 'sqlite' ? storage : 'data' }
      const result = await datasetRequest<Receipt>(link || copy ? '/import' : '/execute', { ...base, ...body })
      navigate(datasetHref(result.id))
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return (
    <form
      className="sky-ds-form"
      onChange={() => setOperationId(crypto.randomUUID())}
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <fieldset disabled={busy}>
        <TextInput
          label="Dataset name"
          required
          autoFocus
          placeholder="Survey results"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <Textarea
          label="Description"
          description="Help agents understand what each row represents."
          autosize
          minRows={2}
          value={description}
          onChange={(e) => setDescription(e.currentTarget.value)}
        />
        <NativeSelect
          label="Source"
          value={provider}
          data={sources}
          onChange={(e) => setProvider(e.currentTarget.value)}
        />
        {provider === 'sqlite' && (
          <NativeSelect
            label="Storage"
            value={storage}
            data={[
              { value: 'data', label: 'User data · datasets/' },
              { value: 'state', label: 'Durable state · state/datasets/' },
            ]}
            onChange={(e) => setStorage(e.currentTarget.value)}
            description="Both locations are outside your notebook. The dataset definition stays in your notebook."
          />
        )}
        {provider === 'csv' && <p>Records go in your notebook under data/datasets/.</p>}
        {provider === 'link' ? (
          <>
            <TextInput
              list="sky-ds-files"
              label="Path inside data/"
              required
              description="Enter the relative path. Edits change this file directly. Tracking appears automatically."
              placeholder="survey.csv"
              value={file}
              onChange={(e) => setFile(e.currentTarget.value)}
            />
            <datalist id="sky-ds-files">
              {files.map((path) => (
                <option key={path} value={path} />
              ))}
            </datalist>
          </>
        ) : provider === 'copy' ? (
          <>
            <FileInput
              label="CSV file"
              accept=".csv,text/csv"
              description="Include a header row. Sky infers column types and keeps the original file unchanged."
              clearable
              value={upload}
              onChange={(value) => {
                setUpload(value)
                setOperationId(crypto.randomUUID())
              }}
            />
            {!upload && (
              <Textarea
                label="Or paste CSV"
                minRows={5}
                required
                value={csv}
                onChange={(e) => setCsv(e.currentTarget.value)}
                placeholder={'date,score\n2030-01-01,8'}
              />
            )}
          </>
        ) : (
          <>
            <h2>Columns</h2>
            {columns.map((column, i) => (
              <ColumnFields
                key={i}
                column={column}
                change={(next) => setColumns(columns.map((item, n) => (i === n ? next : item)))}
                remove={columns.length > 1 ? () => setColumns(columns.filter((_, n) => i !== n)) : undefined}
              />
            ))}
            <Button
              variant="subtle"
              type="button"
              disabled={columns.length >= 100}
              onClick={() => setColumns([...columns, { name: '', type: 'text' }])}
            >
              + Add column
            </Button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div>
          <Button type="submit" variant="primary" loading={busy}>
            {provider === 'link' ? 'Connect CSV' : provider === 'copy' ? 'Import CSV' : 'Create dataset'}
          </Button>
        </div>
      </fieldset>
    </form>
  )
}
