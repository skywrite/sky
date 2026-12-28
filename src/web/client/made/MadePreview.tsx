import { useState } from 'react'
import { fileHref, type MadeItem, previewHref } from './items.ts'
import { KindGlyph } from './KindGlyph.tsx'
import { isSkyAppUrl, kindFacts } from './kinds.ts'
import { MadeParts } from './MadeParts.tsx'
import { trackOf } from './player.ts'

/** An image run can save a handful; past this the Finder is the better place to look through them. */
const SHOWN_AT_MOST = 6

/**
 * A look at the thing: the images themselves, a picture of a PDF's first page, the parts a podcast
 * covers, or the kind's mark for a thing that lives outside this Mac, whose file is gone, or that
 * cannot be pictured here.
 * Mount it with the thing's id as its key, so one thing's missing picture is not held against the next.
 */
export function MadePreview({ item }: { item: MadeItem }) {
  const facts = kindFacts(item.kind, item.url)
  const shown = item.shown.slice(0, SHOWN_AT_MOST)
  const [unpictured, setUnpictured] = useState(false)
  const track = trackOf(item)
  if (track && track.parts.length > 0) {
    return (
      <div className="sky-made-preview" data-tint={facts.tint} data-shape="list">
        <MadeParts track={track} />
      </div>
    )
  }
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
        {isSkyAppUrl(item.url) && item.kind === 'slides'
          ? 'Interactive slides'
          : facts.home
            ? `Lives in ${facts.home}`
            : shown.length === 0
              ? 'Moved or deleted since Sky made it'
              : track
                ? 'Press Play to listen'
                : 'Open it to look at it'}
      </span>
    </div>
  )
}
