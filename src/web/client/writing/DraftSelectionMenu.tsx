import { UnstyledButton } from '@mantine/core'

export interface DraftSelectionAnchor {
  text: string
  x: number
  y: number
}

export function DraftSelectionMenu({
  anchor,
  onRevise,
  onShorten,
}: {
  anchor: DraftSelectionAnchor
  onRevise: (text: string) => void
  onShorten: (text: string) => void
}) {
  return (
    <div
      className="sky-writing-selection-menu"
      role="toolbar"
      aria-label="Revise selected text"
      style={{ left: `${anchor.x}px`, top: `${anchor.y}px` }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <UnstyledButton type="button" onClick={() => onRevise(anchor.text)}>
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m12 3 1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3Z" />
          <path d="M19 16l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z" />
        </svg>
        <span>Revise selection</span>
      </UnstyledButton>
      <span className="sky-writing-selection-sep" aria-hidden="true" />
      <UnstyledButton type="button" onClick={() => onShorten(anchor.text)}>
        Shorten
      </UnstyledButton>
    </div>
  )
}
