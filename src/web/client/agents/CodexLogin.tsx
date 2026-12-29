import { Button, Group, Loader, Modal, Stack } from '@mantine/core'
import type { LoginProgress } from '#lib/agents/inference/codexLogin.ts'

const steps = {
  checking: 'Checking for a ChatGPT sign-in on the Mac…',
  installing: 'Downloading and verifying Codex on the Mac…',
  authorizing: 'Finish signing in to ChatGPT in the browser on the Mac. Sky will continue automatically.',
  verifying: 'Verifying the ChatGPT sign-in…',
}

export function CodexLogin({ step, cancel }: { step?: LoginProgress; cancel: () => void }) {
  if (!step) return null
  return (
    <Modal opened centered onClose={cancel} title="Connect Codex" closeOnClickOutside={false}>
      <Stack>
        <Group wrap="nowrap" role="status">
          <Loader size="sm" />
          <span>{steps[step]}</span>
        </Group>
        <Group justify="end">
          <Button onClick={cancel}>Cancel</Button>
        </Group>
      </Stack>
    </Modal>
  )
}
