import { Menu, TextInput } from '@mantine/core'
import { useState } from 'react'
import { NEW } from './items.ts'
import './SubjectMenu.css'

/** The subject a reference file is under, and the way to change it. */
export function SubjectMenu({
  subject,
  subjects,
  onMove,
}: {
  /** Empty for one that has none yet */
  subject: string
  subjects: string[]
  onMove: (subject: string) => void
}) {
  const [opened, setOpened] = useState(false)
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const close = () => {
    setOpened(false)
    setNaming(false)
    setName('')
  }
  return (
    <Menu
      opened={opened}
      onChange={(open) => (open ? setOpened(true) : close())}
      position="bottom-start"
      shadow="md"
      radius="lg"
      offset={4}
    >
      <Menu.Target>
        <button type="button" className="sky-ref-subject-menu" aria-label={`Subject: ${subject || NEW}`}>
          {subject || NEW}
          <svg
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m3 4.5 3 3 3-3" />
          </svg>
        </button>
      </Menu.Target>
      <Menu.Dropdown>
        {subjects
          .filter((each) => each !== subject)
          .map((each) => (
            <Menu.Item key={each} onClick={() => onMove(each)}>
              {each}
            </Menu.Item>
          ))}
        {naming ? (
          <TextInput
            className="sky-ref-subject-new"
            // The menu would take the letters for a jump to the entry that starts with them.
            data-mantine-stop-propagation="true"
            aria-label="New subject"
            placeholder="New subject"
            value={name}
            autoFocus
            onChange={(event) => setName(event.currentTarget.value)}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === 'Escape') close()
              if (event.key !== 'Enter' || !name.trim()) return
              onMove(name.trim())
              close()
            }}
          />
        ) : (
          <Menu.Item closeMenuOnClick={false} onClick={() => setNaming(true)}>
            New subject…
          </Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  )
}
