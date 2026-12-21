import { sizeLabel } from '../attachments/keep.ts'

/** What the file's own name and the dialog's title have already said. */
const REPEATED = /^(?:Zoom transcript|Transcript|Video recording|Image|Text)(?: · |$)/

/** The line under the title: what was dropped, how big it is, and what sky read in it. */
export function subtitle({
  names,
  bytes,
  selection,
  summary,
}: {
  names: string[]
  bytes: number
  /** Text dragged onto the day, which has no name */
  selection: boolean
  summary: string
}): string {
  const size = sizeLabel(bytes)
  const read = summary.replace(REPEATED, '')
  const parts = selection
    ? ['Dropped text', size, read]
    : names.length > 1
      ? [read || `${names.length} files`, size]
      : [names[0], size, read]
  return parts.filter(Boolean).join(' · ')
}
