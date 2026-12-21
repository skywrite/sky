import type { ResearchSource } from '#lib/decisionWizard/guidance.ts'
import { fileHref } from '../explorer/explorer.tsx'
import { niceDate } from './dates.ts'

export function EvidenceLinks({ sources, today }: { sources: ResearchSource[]; today: string }) {
  return (
    <div className="sky-record-evidence">
      {sources.map(({ file, day, kind, quote }) => (
        <div key={file + quote}>
          <a href={fileHref(file)} target="_blank" rel="noopener noreferrer">
            {day ? niceDate(day, today) : file.split('/').at(-1)} · {kind}
          </a>
          <span>“{quote}”</span>
        </div>
      ))}
    </div>
  )
}
