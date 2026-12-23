import type { IconName } from './activityPresentation.ts'

const paths: Record<IconName, string> = {
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0Zm-2 5.5 5 5',
  filter: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm6 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  right: 'm9 5 7 7-7 7',
  down: 'm5 9 7 7 7-7',
  back: 'm14 5-7 7 7 7',
  close: 'm6 6 12 12M6 18 18 6',
  warning: 'M12 8v5m0 3v.2M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z',
  clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z',
  send: 'M4 10 21 3l-7 18-3-8-7-3Zm7 3L21 3',
  message: 'M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4v-4.3a2 2 0 0 1-1-1.7V6a2 2 0 0 1 2-2Zm3 5h8m-8 4h4',
  read: 'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm-2 2 9 6 9-6',
  check: 'M4 12.5 9.5 18 20 6',
  blocked: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM6 6l12 12',
  policy: 'M12 3c2 1.5 5 2.5 8 3v5c0 4.8-3.4 8.4-8 10-4.6-1.6-8-5.2-8-10V6c3-.5 6-1.5 8-3Zm-3.5 9 2.5 2.5 4.5-5',
  linux: 'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm2 4 3 3-3 3m6 0h4',
  browser: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM3 9h18M7 6.5h.1',
  network: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18M12 3c-5 5-5 13 0 18 5-5 5-13 0-18Z',
  software: 'm12 2 9 5v10l-9 5-9-5V7l9-5ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5',
  work: 'M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Zm-2 5h18m-9-1v3',
  audit: 'M3 6h10M3 11h6M3 16h5m11-2a4 4 0 1 1-8 0 4 4 0 1 1 8 0Zm-1 3 3 3',
  monitor: 'M2 12h5l3-9 4 18 3-9h5',
}
export function ActivityIcon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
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
      <path d={paths[name]} />
    </svg>
  )
}
