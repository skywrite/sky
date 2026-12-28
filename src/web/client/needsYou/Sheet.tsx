import { Modal } from '@mantine/core'
import type { ReactNode } from 'react'
import type { NeedDue, NeedSentence, NeedTime } from '../../../service/handler/needsYou/types.ts'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import { useNarrowLayout } from '../shell/useNarrowLayout.ts'
import { Due } from './Due.tsx'
import { Names } from './Names.tsx'
import { RequestTime } from './RequestTime.tsx'

/** Every row opens in the same dialog, under what the row said. On a phone it fills the screen. */
export function Sheet({
  need,
  line = need.line,
  why,
  wide = false,
  close,
  navigate,
  children,
}: {
  need: { line: NeedSentence; due?: NeedDue; time?: NeedTime }
  /** The row's sentence, or the same thing at more length */
  line?: NeedSentence
  /** Where it belongs, such as its project, beside when it is needed by */
  why?: ReactNode
  /** Widen the desktop dialog when an interactive agent view is shown. */
  wide?: boolean
  close: () => void
  navigate: (path: string) => void
  children: ReactNode
}) {
  const narrow = useNarrowLayout()
  useDialogTitle(`sky · ${need.line.text}`)
  return (
    <Modal
      opened
      onClose={() => {
        if (document.querySelector('[data-sky-view-inspector="open"]')) return
        close()
      }}
      title={<Names line={line} navigate={navigate} />}
      size={wide ? 920 : 720}
      fullScreen={narrow}
      centered
    >
      <div className="sky-ny-dialog" data-autofocus tabIndex={-1}>
        {(need.time || need.due || why) && (
          <p className="sky-ny-dialog-when">
            {need.time && <RequestTime time={need.time} />}
            {need.due && <Due due={need.due} />}
            {why}
          </p>
        )}
        {children}
      </div>
    </Modal>
  )
}
