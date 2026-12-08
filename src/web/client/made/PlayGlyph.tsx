/** The mark on a play control: a triangle to start, two bars to pause. Drawn in the sidebar icons' 24px box. */
export function PlayGlyph({ playing }: { playing: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      {playing ? (
        <>
          <rect x="6.5" y="5" width="4" height="14" rx="1.4" />
          <rect x="13.5" y="5" width="4" height="14" rx="1.4" />
        </>
      ) : (
        <path d="M8.6 5.1a1 1 0 0 1 1.5-.86l10.2 6.9a1 1 0 0 1 0 1.72l-10.2 6.9a1 1 0 0 1-1.5-.86Z" />
      )}
    </svg>
  )
}
