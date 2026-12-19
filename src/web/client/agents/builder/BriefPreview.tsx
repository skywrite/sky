import { useState } from 'react'
import { MarkdownField } from '../../editor/markdownEditor.tsx'
import { renderStatic } from '../../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../../lib/renderedHtml.tsx'
import { sections, type Section, type Plan } from './brief.ts'

export function BriefPreview({
  plan,
  approvalOnly,
  change,
  busy,
}: {
  plan: Plan
  approvalOnly: boolean
  change: (section: Section, text: string) => void
  busy: boolean
}) {
  const [editing, edit] = useState<{ key: Section; original: string }>()
  return (
    <div className="builder-preview">
      {(Object.keys(sections) as Section[])
        .filter((key) => !approvalOnly || key === 'approach')
        .map((key) => {
          const value = plan.fields[key]
          const label = sections[key]
          const active = editing?.key === key
          return (
            <section key={key}>
              <div className="builder-pair">
                <h2>{label}</h2>
                {active ? (
                  <div className="builder-links">
                    <button
                      className="builder-link"
                      disabled={busy}
                      onClick={() => {
                        change(key, editing.original)
                        edit(undefined)
                      }}
                    >
                      Cancel
                    </button>
                    <button className="builder-link" disabled={busy} onClick={() => edit(undefined)}>
                      Done
                    </button>
                  </div>
                ) : (
                  <button
                    className="builder-link"
                    aria-label={'Edit ' + label.toLowerCase()}
                    disabled={busy}
                    onClick={() => edit({ key, original: value })}
                  >
                    Edit
                  </button>
                )}
              </div>
              {active ? (
                <div className="sky-agent-input">
                  <MarkdownField label={label} initial={value} disabled={busy} onChange={(text) => change(key, text)} />
                </div>
              ) : (
                <RenderedHtml className="sky-body sky-rendered" html={renderStatic(value || 'Add details…')} />
              )}
            </section>
          )
        })}
    </div>
  )
}
