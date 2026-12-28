import type { JSX } from 'react'

export type ConnectionIconKind =
  | 'slack'
  | 'beeper'
  | 'mac-messages'
  | 'notion'
  | 'google'
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'cerebras'
  | 'openrouter'
  | 'subq'
  | 'xai'
  | 'typesafe'
  | 'privacy'
  | 'extension'
  | 'agent'
  | 'folder'
  | 'memory'

type Tone = 'blue' | 'mint' | 'violet' | 'orange' | 'green' | 'quiet'

const META: Record<ConnectionIconKind, { tone: Tone; svg: JSX.Element }> = {
  slack: {
    tone: 'violet',
    svg: <path d="M9 4v16M15 4v16M4 9h16M4 15h16" />,
  },
  beeper: {
    tone: 'blue',
    svg: (
      <>
        <path d="M6.5 5h11A3.5 3.5 0 0 1 21 8.5v6A3.5 3.5 0 0 1 17.5 18H10l-4.5 3v-3.5A3.5 3.5 0 0 1 3 14.5v-6A3.5 3.5 0 0 1 6.5 5Z" />
        <path d="M8.5 10.5h7M8.5 13.5h4.5" />
      </>
    ),
  },
  'mac-messages': {
    tone: 'green',
    svg: (
      <>
        <path d="M12 4.5c4.7 0 8.5 3.1 8.5 7s-3.8 7-8.5 7c-1.2 0-2.4-.2-3.5-.6L4.5 19.5l1.3-3.1A6.4 6.4 0 0 1 3.5 11.5c0-3.9 3.8-7 8.5-7Z" />
      </>
    ),
  },
  notion: {
    tone: 'quiet',
    svg: (
      <>
        <rect x="4.5" y="4" width="15" height="16" rx="2.5" />
        <path d="M8.5 15.5v-7l7 7v-7" />
      </>
    ),
  },
  google: {
    tone: 'blue',
    svg: (
      <>
        <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
        <path d="m4.5 7 7.5 5.5L19.5 7" />
      </>
    ),
  },
  anthropic: {
    tone: 'orange',
    svg: <path d="M5.5 19 10.7 5h2.6L18.5 19M8 14h8" />,
  },
  openai: {
    tone: 'mint',
    svg: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M12 3.5v5.5m0 6v5.5M4.6 7.8l4.8 2.7m5.2 3 4.8 2.7M19.4 7.8l-4.8 2.7m-5.2 3-4.8 2.7" />
      </>
    ),
  },
  gemini: {
    tone: 'blue',
    svg: <path d="M12 3c.7 5 4 8.3 9 9-5 .7-8.3 4-9 9-.7-5-4-8.3-9-9 5-.7 8.3-4 9-9Z" />,
  },
  cerebras: {
    tone: 'violet',
    svg: <path d="m13.2 2.5-8.2 10.5h6.5L10.3 21.5l8.7-10.8h-6.4l.6-8.2Z" />,
  },
  openrouter: {
    tone: 'blue',
    svg: (
      <>
        <circle cx="6" cy="12" r="2.2" />
        <circle cx="18" cy="6.5" r="2.2" />
        <circle cx="18" cy="17.5" r="2.2" />
        <path d="M8.2 11.2 15.8 7.3M8.2 12.8l7.6 3.9" />
      </>
    ),
  },
  subq: {
    tone: 'mint',
    svg: <path d="m12 3.5 8.5 5-8.5 5-8.5-5 8.5-5Zm-8.5 9.2 8.5 5 8.5-5" />,
  },
  xai: {
    tone: 'quiet',
    svg: <path d="m5 19 6-7-5.5-7h3l4 5.2L17 5h2l-5.5 6.8L19.5 19h-3l-4.5-5.8L7.2 19H5Z" />,
  },
  typesafe: {
    tone: 'mint',
    svg: <path d="M4 12h5a4 4 0 0 0 4-4V6h7M9 12a4 4 0 0 1 4 4v2h7m-3-15 3 3-3 3m0 6 3 3-3 3" />,
  },
  privacy: {
    tone: 'green',
    svg: (
      <>
        <rect x="3.5" y="6" width="17" height="12" rx="2.5" />
        <path d="M3.5 10h17M14.5 14h3" />
      </>
    ),
  },
  extension: {
    tone: 'violet',
    svg: <path d="M4.5 4.5h5.5a2.3 2.3 0 1 1 4 0h5.5V10a2.3 2.3 0 1 0 0 4v5.5H14a2.3 2.3 0 1 0-4 0H4.5Z" />,
  },
  agent: {
    tone: 'blue',
    svg: (
      <>
        <rect x="3.5" y="6.5" width="15" height="13.5" rx="2.5" />
        <circle cx="11" cy="11.5" r="2" />
        <path d="M7.5 17c.6-2.5 6.4-2.5 7 0" />
      </>
    ),
  },
  folder: {
    tone: 'blue',
    svg: <path d="M3.5 7.5V6a2 2 0 0 1 2-2h4.2l2.3 2.5h6.5a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7.5Z" />,
  },
  memory: {
    tone: 'violet',
    svg: (
      <>
        <path d="M4.5 6.5A2.5 2.5 0 0 1 7 4h11.5v15H7a2.5 2.5 0 0 0-2.5 2V6.5Z" />
        <path d="M4.5 18.5A2.5 2.5 0 0 1 7 16h11.5M9 8.5h6M9 12h4.5" />
      </>
    ),
  },
}

export function ConnectionIcon({ kind }: { kind: ConnectionIconKind }) {
  const { tone, svg } = META[kind]
  return (
    <span className="sky-set-icon-badge" data-tone={tone} aria-hidden="true">
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
      >
        {svg}
      </svg>
    </span>
  )
}
