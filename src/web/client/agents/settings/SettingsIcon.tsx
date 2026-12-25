export type SettingsIconName =
  | 'user'
  | 'mail'
  | 'wallet'
  | 'folder'
  | 'spark'
  | 'cpu'
  | 'shield'
  | 'box'
  | 'trash'
  | 'chevron'

export function SettingsIcon({ name, size = 19 }: { name: SettingsIconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: name === 'chevron' ? '0 0 16 16' : '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: name === 'chevron' ? 1.7 : 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
  }
  switch (name) {
    case 'user':
      return (
        <svg {...common}>
          <circle cx="12" cy="8" r="4" />
          <path d="M4 20a8 8 0 0 1 16 0" />
        </svg>
      )
    case 'mail':
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="m3 7 9 6 9-6" />
        </svg>
      )
    case 'wallet':
      return (
        <svg {...common}>
          <rect x="3" y="6" width="18" height="12" rx="2.5" />
          <path d="M3 10.2h18M15 14h3" />
        </svg>
      )
    case 'folder':
      return (
        <svg {...common}>
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
        </svg>
      )
    case 'spark':
      return (
        <svg {...common}>
          <path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z" />
          <path d="M5 3v4M3 5h4" />
        </svg>
      )
    case 'cpu':
      return (
        <svg {...common}>
          <rect x="6" y="6" width="12" height="12" rx="2" />
          <rect x="10" y="10" width="4" height="4" />
          <path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" />
        </svg>
      )
    case 'shield':
      return (
        <svg {...common}>
          <path d="M12 3 4 6v6c0 5 3.4 8.5 8 10 4.6-1.5 8-5 8-10V6Z" />
        </svg>
      )
    case 'box':
      return (
        <svg {...common}>
          <path d="M12 3 3 7.5 12 12l9-4.5Z" />
          <path d="M3 7.5V16.5L12 21l9-4.5V7.5" />
          <path d="M12 12v9" />
        </svg>
      )
    case 'trash':
      return (
        <svg {...common}>
          <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
        </svg>
      )
    case 'chevron':
      return (
        <svg {...common} className="sky-as-chevron">
          <path d="m6 3.5 4.5 4.5L6 12.5" />
        </svg>
      )
  }
}
