import { Drawer, Modal } from '@mantine/core'
import type { ReactNode } from 'react'
import { useNarrowLayout } from '../../shell/useNarrowLayout.ts'

export function SettingsSheet({
  opened,
  title,
  size = 'lg',
  onClose,
  children,
}: {
  opened: boolean
  title: string
  size?: 'md' | 'lg' | 'xl'
  onClose: () => void
  children: ReactNode
}) {
  const phone = useNarrowLayout()
  if (phone) {
    return (
      <Drawer opened={opened} onClose={onClose} title={title} position="bottom" size="auto">
        {children}
      </Drawer>
    )
  }
  return (
    <Modal opened={opened} onClose={onClose} title={title} size={size} centered>
      {children}
    </Modal>
  )
}
