import { useMemo } from 'react'
import { parseDocument } from '../editor/wysiwyg/parser.ts'
import { contextFor, renderExport } from '../editor/wysiwyg/render.ts'
import { RenderedHtml } from '../lib/renderedHtml.tsx'

/** Render formatting only. Pictures from the registered guest use the checked image endpoint separately. */
export function AgentMarkdown({ text, className = '' }: { text: string; className?: string }) {
  const html = useMemo(() => {
    const doc = parseDocument(text)
    return renderExport(doc.blocks, { ...contextFor(doc), rawAsText: true, inertLinks: true })
  }, [text])
  return <RenderedHtml className={'sky-agent-prose sky-rendered ' + className} html={html} />
}
