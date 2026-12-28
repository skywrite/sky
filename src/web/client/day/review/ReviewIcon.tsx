const icons = {
  check: <path d="M5 12.5 9.8 17.2 19 7.5" />,
  'arrow-right': <path d="M5 12h14m-5.5-5.5L19 12l-5.5 5.5" />,
  'arrow-up-right': <path d="M7 17 17 7M8.5 7H17v8.5" />,
  'chevron-down': <path d="m6.5 9.5 5.5 5.5 5.5-5.5" />,
  alert: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v4.5M12 16.2h.01" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 7.8h.01" />
    </>
  ),
  compass: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m15.8 8.2-2.2 5.4-5.4 2.2 2.2-5.4 5.4-2.2Z" />
    </>
  ),
  streak: (
    <path d="M12.6 3.5c.6 3.1-1.9 4.7-1.9 7.2 0 1.4 1 2.4 2.3 2.4 1.5 0 2.5-1.2 2.7-2.9 1.7 1.3 2.8 3.3 2.8 5.4A6.5 6.5 0 0 1 5.5 15.6c0-4.4 3.4-7.2 7.1-12.1Z" />
  ),
  meeting: (
    <>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
      <path d="M8 3v4M16 3v4M3.5 10h17" />
    </>
  ),
  chat: (
    <>
      <path d="M7 4.5h10a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4H9.2L5 21v-3.7A4 4 0 0 1 3 14.5v-6a4 4 0 0 1 4-4Z" />
      <path d="M8 9.8h8M8 13.5h5" />
    </>
  ),
  note: (
    <>
      <path d="M4.5 19.5h4l10.2-10.2a2.1 2.1 0 0 0-3-3L5.5 16.5l-1 3Z" />
      <path d="m13.5 8.5 3 3" />
    </>
  ),
  upload: <path d="M12 15.5V5m0 0L8 9m4-4 4 4M4.5 16.5v2a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-2" />,
  sparkle: <path d="M12 3.5 14 9l5.5 2-5.5 2-2 5.5-2-5.5L4.5 11 10 9l2-5.5Z" />,
}

export type ReviewIconName = keyof typeof icons

export function ReviewIcon({ name, size = 16 }: { name: ReviewIconName; size?: number }) {
  return (
    <svg
      className="sky-review-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {icons[name]}
    </svg>
  )
}
