import { Checkbox, Select } from '@mantine/core'
import type { LocatedSourceFile } from '../../../service/handler/import/sourceFiles.ts'

export interface LocatedImportFile {
  name: string
  originalName?: string
  source?: LocatedSourceFile
  ambiguousSources?: LocatedSourceFile[]
}

/** Shorten `/Users/<name>/...` to `~/...` so ambiguous copies in same-named folders stay distinguishable. */
function compactPath(filePath: string): string {
  return filePath.replace(/^\/Users\/[^/]+\//, '~/')
}

export function SourceTrashOption({
  files,
  copiesAttachment,
  checked,
  onCheckedChange,
  selectedPaths,
  onSelectPath,
  disabled = false,
}: {
  files: LocatedImportFile[]
  copiesAttachment: boolean
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  selectedPaths: Record<string, string>
  onSelectPath: (fileName: string, chosenPath: string) => void
  disabled?: boolean
}) {
  const unambiguous = files.filter((file) => Boolean(file.source))
  const ambiguous = files.filter((file) => !file.source && Boolean(file.ambiguousSources?.length))
  const total = unambiguous.length + ambiguous.length
  if (total === 0) return null

  const after = copiesAttachment ? 'after copying' : 'after importing'
  const single = total === 1 ? (unambiguous[0] ?? ambiguous[0]) : null
  const label = single
    ? files.length === 1
      ? `Move original file to Trash ${after}`
      : `Move “${single.originalName ?? single.name}” to Trash ${after}`
    : `Move ${total} original files to Trash ${after}`

  let description: string
  if (ambiguous.length > 0) {
    const folders = [...new Set(ambiguous.flatMap((file) => file.ambiguousSources!.map((item) => item.where)))]
    description = `Found identical copies in ${folders.join(', ')} — choose which copy to move to Trash.`
  } else if (copiesAttachment) {
    const folders = [...new Set(unambiguous.map((file) => file.source!.where))]
    const noun = total === 1 ? 'the copy is' : 'the copies are'
    description = `From ${folders.join(', ')} · Only after ${noun} saved in the day’s attachments.`
  } else {
    const folders = [...new Set(unambiguous.map((file) => file.source!.where))]
    description = `From ${folders.join(', ')} · Only after the import is saved (audio isn’t kept in attachments).`
  }

  return (
    <div className="sky-source-trash">
      <Checkbox
        label={label}
        description={description}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onCheckedChange(event.currentTarget.checked)}
      />
      {checked && ambiguous.length > 0 && (
        <div className="sky-source-trash-picks">
          {ambiguous.map((file) => {
            const displayName = file.originalName ?? file.name
            const candidates = file.ambiguousSources ?? []
            return (
              <Select
                key={file.name}
                label={ambiguous.length === 1 ? 'Copy to move to Trash' : `Copy of ${displayName} to move to Trash`}
                placeholder="Choose a folder"
                value={selectedPaths[file.name] ?? null}
                disabled={disabled}
                allowDeselect={false}
                data={candidates.map((candidate) => ({
                  value: candidate.path,
                  label: `${candidate.where} — ${compactPath(candidate.path)}`,
                }))}
                onChange={(value) => {
                  if (value) onSelectPath(file.name, value)
                }}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}
