import type { ReactNode } from 'react'

/** One mark per kind, drawn in the sidebar icons' hand: a 24px box, a 1.6px rounded stroke. */
const glyphs: Record<string, ReactNode> = {
  document: (
    <>
      <path d="M7 3.5h7l4 4V20.5H7Z" />
      <path d="M14 3.5v4h4M10 12.5h5M10 16h5" />
    </>
  ),
  pdf: (
    <>
      <path d="M7 3.5h7l4 4V20.5H7Z" />
      <path d="M14 3.5v4h4M10 12.5h5M10 16h2.5" />
    </>
  ),
  spreadsheet: (
    <>
      <rect x="4" y="4.5" width="16" height="15" rx="2" />
      <path d="M4 9.5h16M4 14.5h16M10 4.5v15" />
    </>
  ),
  slides: (
    <>
      <rect x="3" y="5" width="18" height="12" rx="2" />
      <path d="M9 21h6M12 17v4" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <circle cx="8.5" cy="10" r="1.5" />
      <path d="m4 17 5-4.5 3.5 3L16 12l4.5 4.5" />
    </>
  ),
  podcast: (
    <>
      <rect x="9" y="3.5" width="6" height="10.5" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5M8.5 20.5h7" />
    </>
  ),
  page: (
    <>
      <rect x="5" y="3.5" width="14" height="17" rx="2" />
      <path d="M9 8.5h6M9 12.5h6M9 16.5h3" />
    </>
  ),
  failed: <path d="M12 7.5v6M12 17v.2" strokeWidth="2" />,
}

export function KindGlyph({ kind }: { kind: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {glyphs[kind] ?? glyphs.document}
    </svg>
  )
}
