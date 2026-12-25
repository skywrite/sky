const paths = {
  pencil: 'M4 16.5V20h3.5L20 7.5a2.5 2.5 0 0 0-3.5-3.5ZM14.5 6l3.5 3.5',
  search: 'M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  segment: 'M5 17 19 7M2 17a2 2 0 1 0 4 0 2 2 0 0 0-4 0M18 7a2 2 0 1 0 4 0 2 2 0 0 0-4 0',
  diagonal: 'M4 20 20 4M9 4h11v11',
  plus: 'M4 12h16M12 4v16',
  swap: 'M3 7h17m-5-5 5 5-5 5M21 17H4m5 5-5-5 5-5',
  left: 'm14.5 6-6 6 6 6',
  right: 'm9 6 6 6-6 6',
  close: 'M6 6l12 12M6 18 18 6',
  send: 'M12 20V4m-7 7 7-7 7 7',
  undo: 'M9 5 4 10l5 5M4 10h10a6 6 0 0 1 6 6v2',
  redo: 'm15 5 5 5-5 5m5-5H10a6 6 0 0 0-6 6v2',
  play: 'M6 4.8q0-1.5 1.3-.8l12 7.1q1.4.9 0 1.8L7.3 20q-1.3.7-1.3-.8Z',
  wave: 'M3 10v4M7.5 6v12M12 3v18M16.5 8v8M21 10v4',
  list: 'M4 6h.4M4 12h.4M4 18h.4M9 6h11M9 12h11M9 18h11',
  map: 'M9 3h6v5H9zM3 16h6v5H3zm12 0h6v5h-6zM6 16v-4h12v4M12 8v4',
  dot: 'M5 12h.01M12 12h.01M19 12h.01',
  people: 'M15 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM3 21a8 8 0 0 1 16 0M20 6v6m-3-3h6',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM9.2 9a2.9 2.9 0 1 1 4 2.7Q12 12.2 12 14m0 3h.1',
}
export function CanvasIcon({ n, s = 19 }: { n: keyof typeof paths; s?: number }) {
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 24 24"
      stroke="currentColor"
      fill={n === 'play' ? 'currentColor' : 'none'}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={n === 'dot' ? 3.6 : 1.8}
      aria-hidden="true"
    >
      <path d={paths[n]} />
    </svg>
  )
}
