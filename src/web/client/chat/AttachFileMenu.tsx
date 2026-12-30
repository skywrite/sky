import { Button, Menu } from '@mantine/core'
import { useRef } from 'react'
import type { EmailFileRef } from '#lib/messaging/emailFiles.ts'
import { formatAttachmentSize } from './AttachmentChip.tsx'

const plusIcon = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M12 5v14M5 12h14" />
  </svg>
)

const clipIcon = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m21 11-8.5 8.5a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8L15 6" />
  </svg>
)

/** Shared "+ Attach" menu offering verified files from this chat plus local computer uploads. */
export function AttachFileMenu({
  label,
  icon = 'plus',
  variant = 'primary-quiet',
  attached,
  chatFiles,
  disabled = false,
  onAdd,
}: {
  label: string
  icon?: 'plus' | 'clip'
  variant?: 'primary-quiet' | 'subtle'
  attached: readonly (File | EmailFileRef)[]
  chatFiles: readonly EmailFileRef[]
  disabled?: boolean
  onAdd: (added: (File | EmailFileRef)[]) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const remaining = chatFiles.filter(
    (candidate) => !attached.some((file) => 'key' in file && file.key === candidate.key),
  )

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          const picked = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          if (picked.length) onAdd(picked)
        }}
      />
      <Menu position="bottom-end" width={290} radius="lg" shadow="md" withinPortal>
        <Menu.Target>
          <Button
            size="compact-sm"
            variant={variant}
            disabled={disabled}
            leftSection={icon === 'clip' ? clipIcon : plusIcon}
          >
            {label}
          </Button>
        </Menu.Target>
        <Menu.Dropdown className="sky-attach-menu">
          {remaining.length > 0 && (
            <>
              <Menu.Label>From this chat</Menu.Label>
              {remaining.map((file) => (
                <Menu.Item
                  key={file.key}
                  rightSection={<small className="sky-attach-menu-size">{formatAttachmentSize(file.size)}</small>}
                  onClick={() => onAdd([file])}
                >
                  <span className="sky-attach-menu-name" title={file.name}>
                    {file.name}
                  </span>
                </Menu.Item>
              ))}
              <Menu.Divider />
            </>
          )}
          <Menu.Item onClick={() => inputRef.current?.click()}>Upload from computer…</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </>
  )
}
