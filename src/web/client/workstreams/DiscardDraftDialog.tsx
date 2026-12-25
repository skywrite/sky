import { Button, Drawer, Modal } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useState } from 'react'

export function DiscardDraftDialog({
  title,
  busy,
  close,
  discard,
}: {
  title: string
  busy: boolean
  close: () => void
  discard: () => Promise<void>
}) {
  const phone = useMediaQuery('(max-width: 600px)')
  const [error, setError] = useState('')
  const confirm = async () => {
    setError('')
    try {
      await discard()
      close()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sky couldn’t discard this draft. Try again.')
    }
  }
  const props = {
    opened: true,
    title: `Discard “${title}”?`,
    onClose: () => {
      if (!busy) close()
    },
    withCloseButton: !busy,
    closeOnClickOutside: !busy,
    closeOnEscape: !busy,
  }
  const content = (
    <>
      <div>Saved drafts go to Trash. Your documents and collections won’t change.</div>
      {error && (
        <p className="sky-workstreams-error" role="alert">
          {error}
        </p>
      )}
      <div className="sky-dialog-actions">
        <Button data-autofocus disabled={busy} onClick={close}>
          Cancel
        </Button>
        <Button variant="danger" loading={busy} onClick={() => void confirm()}>
          Discard draft
        </Button>
      </div>
    </>
  )
  return phone ? (
    <Drawer {...props} position="bottom" size="auto">
      {content}
    </Drawer>
  ) : (
    <Modal {...props} size="md">
      {content}
    </Modal>
  )
}
