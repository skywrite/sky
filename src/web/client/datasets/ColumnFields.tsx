import { NativeSelect, TextInput } from '@mantine/core'
import type { Column } from '#lib/datasets/protocol.ts'

export function ColumnFields({
  column,
  change,
  remove,
}: {
  column: Column
  change: (next: Column) => void
  remove?: () => void
}) {
  return (
    <div className="sky-ds-column">
      <TextInput
        required
        label="Column name"
        value={column.name}
        onChange={(e) => change({ ...column, name: e.currentTarget.value })}
      />
      <NativeSelect
        label="Type"
        value={column.type}
        data={[
          { value: 'text', label: 'Text' },
          { value: 'number', label: 'Number' },
          { value: 'date', label: 'Date' },
        ]}
        onChange={(e) => change({ ...column, type: e.currentTarget.value as Column['type'] })}
      />
      <TextInput
        label="Unit"
        placeholder="Optional"
        value={column.unit ?? ''}
        onChange={(e) => change({ ...column, unit: e.currentTarget.value || undefined })}
      />
      {remove && (
        <button onClick={remove} type="button" aria-label={'Remove column ' + column.name}>
          ×
        </button>
      )}
    </div>
  )
}
