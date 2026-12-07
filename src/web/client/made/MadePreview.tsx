import { useState } from 'react'
import { fileHref, type MadeItem, previewHref } from './items.ts'
import { KindGlyph } from './KindGlyph.tsx'
import { kindFacts } from './kinds.ts'

/** An image run can save a handful; past this the Finder is the better place to look through them. */
const SHOWN_AT_MOST = 6

/**
 * A look at the thing: the images themselves, a picture of a PDF's first page, or the kind's mark
 * for a thing that lives outside this Mac, whose file is gone, or that cannot be pictured here.
 * Mount it with the thing's id as its key, so one thing's missing picture is not held against the next.
 */
export function MadePreview({ item }: { item: MadeItem }) {
  const facts = kindFacts(item.kind)
  const shown = item.shown.slice(0, SHOWN_AT_MOST)
  const [unpictured, setUnpictured] = useState(false)
  if (item.kind === 'image' && shown.length > 0) {
    return (
      <div className="sky-made-preview" data-tint={facts.tint}>
        {shown.map((index, position) => (
          <img
            key={index}
            src={fileHref(item.id, index)}
            alt={shown.length > 1 ? `${item.title}, image ${position + 1} of ${shown.length}` : item.title}
            loading="lazy"
          />
        ))}
      </div>
    )
  }
  if (item.kind === 'pdf' && shown.length > 0 && !unpictured) {
    return (
      <div className="sky-made-preview" data-tint={facts.tint}>
        <img
          className="sky-made-page"
          src={previewHref(item.id)}
          alt={`${item.title}, first page`}
          onError={() => setUnpictured(true)}
        />
      </div>
    )
  }
  return (
    <div className="sky-made-preview" data-tint={facts.tint}>
      <KindGlyph kind={item.kind} />
      <span className="sky-made-preview-note">
        {facts.home
          ? `Lives in ${facts.home}`
          : shown.length > 0
            ? 'Open it to look at it'
            : 'Moved or deleted since Sky made it'}
      </span>
    </div>
  )
}
