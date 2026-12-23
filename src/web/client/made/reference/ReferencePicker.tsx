import { Modal } from '@mantine/core'
import { useNarrowLayout } from '../../shell/useNarrowLayout.ts'
import type { ReferenceItem } from './items.ts'
import { Wall } from './Wall.tsx'
import './ReferencePicker.css'

/** Choose one of the reference files by its picture. */
export function ReferencePicker({
  opened,
  items,
  onClose,
  onPick,
}: {
  opened: boolean
  items: readonly ReferenceItem[]
  onClose: () => void
  onPick: (item: ReferenceItem) => void
}) {
  const narrow = useNarrowLayout()
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="Reference Files"
      size={700}
      fullScreen={narrow}
      // The caret goes to the message box, not back to the button that opened this.
      returnFocus={false}
      closeButtonProps={{ 'aria-label': 'Close' }}
    >
      <div className="sky-ref-choose">
        <Wall items={items} verb="Attach" onPick={onPick} />
      </div>
    </Modal>
  )
}
