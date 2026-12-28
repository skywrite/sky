import type { AsideReason, Need, NeedSentence } from '../../../service/handler/needsYou/types.ts'
import type { Act } from './Actions.tsx'

/** What a row becomes once it is settled here, where it stood. */
export interface Settled {
  says: NeedSentence
  /** Put away, for now or for good, rather than done: no tick */
  away?: boolean
  /** The way back, where there is one. What was sent or recorded has none. */
  undo?: { label: string; run: () => Promise<void> }
  /** Where what was recorded can be seen */
  href?: string
}

export interface DialogProps<T extends Need['type']> {
  need: Extract<Need, { type: T }>
  /** The notebook's day */
  today: string
  /** The answer pressed on the row, or null when the row itself was */
  picked: number | null
  close: () => void
  navigate: (path: string) => void
  /** The work was done through its own page's route: say so on the row, and read the list again */
  settled: (says: string, href?: string, undo?: () => Promise<unknown>) => void
  /** Take it off the page, with a way back. `undo` first takes back what was done along the way. */
  setAside: (how: AsideReason, says: string, undo?: () => Promise<unknown>) => Promise<void>
}

/** Every kind can wait until tomorrow. A decision's row may be its bare title, so it gets its period here. */
export const tomorrow = ({ setAside, need }: Pick<DialogProps<Need['type']>, 'setAside' | 'need'>): Act => ({
  label: 'Tomorrow',
  run: () => setAside('later', `${need.line.text.replace(/[^.?!…]$/, '$&.')} Comes back tomorrow.`),
})
