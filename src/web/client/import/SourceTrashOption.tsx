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
  configured,
  checked,
  keepDuplicates,
  onCheckedChange,
  onKeepDuplicates,
  selectedPaths,
  onSelectPath,
  disabled = false,
}: {
  files: LocatedImportFile[]
  copiesAttachment: boolean
  /** True once the person has confirmed their default preference (then lives in Settings → Files & Folders). */
  configured: boolean
  checked: boolean
  /** True when the person explicitly chose to keep all duplicate copies for this import. */
  keepDuplicates: boolean
  onCheckedChange: (checked: boolean) => void
  onKeepDuplicates: () => void
  selectedPaths: Record<string, string>
  onSelectPath: (fileName: string, chosenPath: string) => void
  disabled?: boolean
}) {
  const unambiguous = files.filter((file) => Boolean(file.source))
  const ambiguous = files.filter((file) => !file.source && Boolean(file.ambiguousSources?.length))
  const total = unambiguous.length + ambiguous.length
  if (total === 0) return null

  // Once the preference is configured, stay completely out of the way unless duplicate copies need disambiguation.
  if (configured && ambiguous.length === 0) return null
  if (configured && !checked && !keepDuplicates) return null

  if (ambiguous.length > 0) {
    return (
      <div className="sky-need-card" role="group" aria-label="Duplicate original copies">
        <div className="sky-need-head">
          <span className="sky-need-title">
            <span className="sky-need-dot" aria-hidden="true" />
            {ambiguous.length === 1 ? 'Found duplicate copies' : 'Found duplicate copies for multiple files'}
          </span>
          <span className="sky-need-sub">Which should go to Trash?</span>
        </div>
        {ambiguous.map((file) => {
          const displayName = file.originalName ?? file.name
          const candidates = file.ambiguousSources ?? []
          return (
            <div key={file.name} className="sky-need-group">
              {ambiguous.length > 1 && <div className="sky-need-file">{displayName}</div>}
              <div className="sky-need-choices sky-need-choices-stack">
                {candidates.map((candidate) => {
                  const selected = checked && !keepDuplicates && selectedPaths[file.name] === candidate.path
                  return (
                    <button
                      key={candidate.path}
                      type="button"
                      className="sky-need-choice"
                      data-selected={selected}
                      aria-pressed={selected}
                      disabled={disabled}
                      onClick={() => onSelectPath(file.name, candidate.path)}
                    >
                      <span>Trash {candidate.where} copy</span>
                      <span className="sky-need-lean">{compactPath(candidate.path)}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
        <button
          type="button"
          className="sky-need-choice"
          data-selected={keepDuplicates}
          aria-pressed={keepDuplicates}
          disabled={disabled}
          onClick={onKeepDuplicates}
        >
          <span>Keep all copies</span>
          <span className="sky-need-lean">Don’t move to Trash</span>
        </button>
      </div>
    )
  }

  const folders = [...new Set(unambiguous.map((file) => file.source!.where))]
  const place = folders.length === 1 ? `the ${folders[0]} copy` : `copies from ${folders.join(', ')}`
  const detail = copiesAttachment
    ? `Sky moves ${place} to Trash after it’s saved in your notebook (with Put back).`
    : `Sky moves ${place} to Trash after importing (audio isn’t kept in attachments, with Put back).`

  return (
    <div className="sky-first-trash">
      <div className="sky-first-trash-text">
        <div className="sky-first-trash-title">Move imported originals to Trash</div>
        <div className="sky-first-trash-desc">
          {detail}{' '}
          <span>
            Change anytime in{' '}
            <a href="/settings/notebook/files-folders" target="_blank" rel="noreferrer">
              Settings → Files &amp; Folders
            </a>
            .
          </span>
        </div>
      </div>
      <button
        type="button"
        role="switch"
        className="sky-switch"
        aria-checked={checked}
        aria-label="Move imported originals to Trash"
        disabled={disabled}
        onClick={() => onCheckedChange(!checked)}
      />
    </div>
  )
}
