import { Fragment, useMemo } from 'react'
import { RenderedHtml } from '../lib/renderedHtml.tsx'
import { diffMarkdownBlocks, type MarkdownDiffBlock } from './rulesDiff.ts'

function DiffBlock({ block }: { block: MarkdownDiffBlock }) {
  const prefix = block.kind === 'h2' ? '## ' : block.kind === 'li' ? '• ' : ''
  const content =
    prefix && block.status !== 'eq' ? `${prefix}${block.html}` : block.kind === 'li' ? `• ${block.html}` : block.html

  if (block.status === 'del') {
    return (
      <div className="sky-writing-redline-block sky-writing-redline-removed">
        <RenderedHtml className="sky-writing-redline-inline" html={content} />
      </div>
    )
  }
  if (block.status === 'ins') {
    return (
      <div className="sky-writing-redline-block sky-writing-redline-added">
        <RenderedHtml className="sky-writing-redline-inline" html={content} />
      </div>
    )
  }
  if (block.status === 'mod') {
    return (
      <div className="sky-writing-redline-block sky-writing-redline-mod">
        <RenderedHtml className="sky-writing-redline-inline" html={content} />
      </div>
    )
  }
  if (block.kind === 'h1') {
    return (
      <h3 className="sky-writing-redline-h1 sky-writing-redline-eq">
        <RenderedHtml className="sky-writing-redline-inline" html={block.html} />
      </h3>
    )
  }
  if (block.kind === 'h2') {
    return (
      <h4 className="sky-writing-redline-h2 sky-writing-redline-eq">
        <RenderedHtml className="sky-writing-redline-inline" html={block.html} />
      </h4>
    )
  }
  return (
    <div className="sky-writing-redline-eq">
      <RenderedHtml className="sky-writing-redline-inline" html={content} />
    </div>
  )
}

/**
 * Rendered block-aware word + character Markdown diff.
 * Collapses long unchanged spans when `changesOnly` is true so edits appear immediately above the fold.
 */
export function MarkdownDiffView({
  fromText,
  toText,
  changesOnly = false,
  onShowFull,
}: {
  fromText: string
  toText: string
  changesOnly?: boolean
  onShowFull?: () => void
}) {
  const blocks = useMemo(() => diffMarkdownBlocks(fromText, toText), [fromText, toText])
  const hasChanges = blocks.some((block) => block.status !== 'eq')

  if (!hasChanges) {
    return <p className="sky-set-note">No wording differences between these two versions.</p>
  }

  if (!changesOnly) {
    return (
      <div className="sky-writing-redline sky-writing-diff-rich">
        {blocks.map((block, index) => (
          <DiffBlock key={index} block={block} />
        ))}
      </div>
    )
  }

  const chunks: Array<
    { kind: 'block'; block: MarkdownDiffBlock; key: number } | { kind: 'collapse'; count: number; key: number }
  > = []
  let i = 0
  while (i < blocks.length) {
    if (blocks[i]!.status !== 'eq') {
      chunks.push({ kind: 'block', block: blocks[i]!, key: i })
      i++
      continue
    }
    const start = i
    while (i < blocks.length && blocks[i]!.status === 'eq') i++
    const run = blocks.slice(start, i)
    if (run.length <= 2) {
      for (let k = 0; k < run.length; k++) chunks.push({ kind: 'block', block: run[k]!, key: start + k })
    } else {
      const leading = start === 0 ? 0 : 1
      const trailing = i === blocks.length ? 0 : 1
      if (leading) chunks.push({ kind: 'block', block: run[0]!, key: start })
      const hidden = run.length - leading - trailing
      if (hidden > 0) chunks.push({ kind: 'collapse', count: hidden, key: start + 1 })
      if (trailing) chunks.push({ kind: 'block', block: run.at(-1)!, key: i - 1 })
    }
  }

  return (
    <div className="sky-writing-redline sky-writing-diff-rich">
      {chunks.map((chunk) =>
        chunk.kind === 'block' ? (
          <DiffBlock key={chunk.key} block={chunk.block} />
        ) : (
          <Fragment key={chunk.key}>
            <button type="button" className="sky-writing-redline-collapse" onClick={onShowFull} disabled={!onShowFull}>
              ··· {chunk.count} unchanged {chunk.count === 1 ? 'section' : 'sections / rules'} · Show full guide
            </button>
          </Fragment>
        ),
      )}
    </div>
  )
}
