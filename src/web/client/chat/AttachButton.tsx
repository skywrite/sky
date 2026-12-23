import { ActionIcon, Menu } from '@mantine/core'
import { useState } from 'react'
import { coverOf, type ReferenceItem } from '../made/reference/items.ts'
import { ReferencePicker } from '../made/reference/ReferencePicker.tsx'
import { useReferences } from '../made/reference/useReferences.ts'
import { Paperclip } from './chatFiles.tsx'

/** The paperclip: a file from this computer, or one of the reference files once there are any. */
export function AttachButton({
  disabled,
  onComputer,
  onReference,
}: {
  disabled: boolean
  /** Open the computer's own file picker */
  onComputer: () => void
  /** Absent where a message cannot carry one */
  onReference?: (item: ReferenceItem) => void
}) {
  const items = useReferences(false).items?.filter((item) => item.usable) ?? []
  const [choosing, setChoosing] = useState(false)
  const words = { 'aria-label': 'Add a file', title: 'Add a file' }
  if (!onReference || items.length === 0)
    return (
      <ActionIcon {...words} disabled={disabled} onClick={onComputer}>
        <Paperclip />
      </ActionIcon>
    )
  const here = window.matchMedia('(hover: none)').matches ? 'From this device' : 'From this computer'
  // The pictures are fetched as the menu opens, so the picker does not open on blank ones.
  const fetchCovers = () => {
    for (const item of items) new Image().src = coverOf(item)?.small ?? ''
  }
  return (
    <>
      <Menu position="top-start" withinPortal shadow="md" radius="lg" offset={10} onOpen={fetchCovers}>
        <Menu.Target>
          <ActionIcon {...words} disabled={disabled}>
            <Paperclip />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item onClick={onComputer}>{here}</Menu.Item>
          <Menu.Item onClick={() => setChoosing(true)}>From Reference Files</Menu.Item>
        </Menu.Dropdown>
      </Menu>
      <ReferencePicker
        opened={choosing}
        items={items}
        onClose={() => setChoosing(false)}
        onPick={(item) => {
          setChoosing(false)
          onReference(item)
        }}
      />
    </>
  )
}
