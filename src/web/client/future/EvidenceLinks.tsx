import type { DecisionSuggestion } from '../../../service/handler/future/types.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { niceDate } from './dates.ts'

export function EvidenceLinks({ sources, today }: { sources: DecisionSuggestion['sources']; today: string }) {
  return (
    <div className="sky-record-evidence">
      {sources.map(({ file, day, kind, quote }) => (
        <div key={file + quote}>
          <a href={fileHref(file)} target="_blank" rel="noopener noreferrer">
            {niceDate(day, today)} · {kind}
          </a>
          <span>“{quote}”</span>
        </div>
      ))}
    </div>
  )
}
