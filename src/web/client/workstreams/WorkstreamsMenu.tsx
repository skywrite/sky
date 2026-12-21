import { Button, Drawer, Menu, Portal } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { type KeyboardEvent, type MouseEvent, useCallback, useEffect, useRef } from 'react'
import type { WorkstreamColor } from '#lib/workstreams/colors.ts'
import type { WorkstreamRecord } from '#lib/workstreams/types.ts'
import { statusGroup } from './projectStatus.ts'
import { WorkstreamColorPicker } from './WorkstreamColorPicker.tsx'

export type WorkstreamMenuTarget = {
  workstreamId: string
  title: string
  x: number
  y: number
  trigger: HTMLElement
}

export function openWorkstreamMenu(
  event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
  workstreamId: string,
  title: string,
  onMenu: (target: WorkstreamMenuTarget) => void,
) {
  event.preventDefault()
  event.stopPropagation()
  const origin = event.currentTarget
  const clicked = event.target instanceof Element ? event.target.closest<HTMLElement>('button, [tabindex]') : null
  const trigger =
    clicked && origin.contains(clicked)
      ? clicked
      : origin.matches('button, [tabindex]')
        ? origin
        : (origin.querySelector<HTMLElement>('button') ?? origin)
  const bounds = trigger.getBoundingClientRect()
  const pointer = event.type === 'contextmenu' && 'clientX' in event && (event.clientX !== 0 || event.clientY !== 0)
  onMenu({
    workstreamId,
    title,
    trigger,
    x: pointer ? event.clientX : bounds.left,
    y: pointer ? event.clientY : bounds.bottom,
  })
}

export function WorkstreamsMenu({
  target,
  onClose,
  onOpen,
  onDelete,
  state,
  onStatus,
  onRelate,
  color,
  onColor,
  canDelete = true,
  busy = false,
}: {
  target: WorkstreamMenuTarget | null
  onClose: () => void
  onOpen: (id: string) => void
  onDelete: (id: string) => void
  state?: WorkstreamRecord['state']
  onStatus: (action: 'close' | 'reopen') => void
  onRelate: (id: string) => void
  color?: WorkstreamColor
  onColor: (id: string, color: WorkstreamColor) => void
  /** A project that is a folder in the notebook is removed there, not here. */
  canDelete?: boolean
  busy?: boolean
}) {
  const phone = useMediaQuery('(max-width: 900px)') ?? false
  const dropdown = useRef<HTMLDivElement>(null)
  // The dropdown mounts a render after the menu opens (its portal attaches in an
  // effect), so a frame scheduled at open can run before it exists. Focus the
  // first item when the element attaches instead, and once more a frame later in
  // case the renders that follow the open moved focus.
  const attachDropdown = useCallback(
    (node: HTMLDivElement | null) => {
      dropdown.current = node
      if (!node || phone) return
      const focusFirst = () =>
        node.querySelector<HTMLButtonElement>('[data-menu-item]:not(:disabled)')?.focus({ preventScroll: true })
      focusFirst()
      requestAnimationFrame(() => {
        if (node.isConnected && !node.contains(document.activeElement)) focusFirst()
      })
    },
    [phone],
  )
  const close = useCallback(() => {
    if (!target) return
    const closingMenu = dropdown.current
    onClose()
    requestAnimationFrame(() => {
      const active = document.activeElement
      // Outside clicks keep focus on their destination; Escape returns it to the menu trigger.
      if (active instanceof HTMLElement && active !== document.body && !closingMenu?.contains(active)) return
      const trigger = target.trigger.isConnected
        ? target.trigger
        : document.querySelector<HTMLElement>('.sky-workstreams-canvas')
      trigger?.focus({ preventScroll: true })
    })
  }, [target, onClose])
  useEffect(() => {
    if (!target || phone) return
    const outside = (event: Event) => {
      if (dropdown.current && !event.composedPath().includes(dropdown.current)) close()
    }
    // Capture before canvas/controls consume the event. Click also covers activation without a pointer.
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('click', outside, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('click', outside, true)
    }
  }, [target, phone, close])
  if (!target) return null
  const choose = (action: (id: string) => void) => {
    onClose()
    action(target.workstreamId)
  }
  const chooseColor = (value: WorkstreamColor) => {
    close()
    onColor(target.workstreamId, value)
  }
  const closed = state && statusGroup(state) === 'closed'
  const actions: { label: string; action: 'close' | 'reopen' }[] = []
  if (!closed) actions.push({ label: 'Close project…', action: 'close' })
  if (closed || state === 'paused')
    actions.push({ label: closed ? 'Reopen project…' : 'Resume project…', action: 'reopen' })
  if (phone)
    return (
      <Drawer
        opened
        onClose={close}
        title={target.title}
        position="bottom"
        size="auto"
        returnFocus={false}
        closeOnClickOutside
      >
        <div className="sky-workstream-menu-actions">
          <Button variant="secondary" fullWidth disabled={busy} onClick={() => choose(onOpen)}>
            Open project
          </Button>
          <Button variant="secondary" fullWidth disabled={busy} onClick={() => choose(onRelate)}>
            Relate to…
          </Button>
          {actions.map(({ label, action }) => (
            <Button
              key={action}
              variant="secondary"
              fullWidth
              disabled={busy}
              onClick={() => choose(() => onStatus(action))}
            >
              {label}
            </Button>
          ))}
          <div className="sky-workstream-color-section">
            <span>Color</span>
            <WorkstreamColorPicker color={color} onChange={chooseColor} disabled={busy} />
          </div>
          {canDelete && (
            <Button variant="danger-quiet" fullWidth disabled={busy} onClick={() => choose(onDelete)}>
              Delete project
            </Button>
          )}
        </div>
      </Drawer>
    )
  // This reference is a viewport point, not a visible control. Flip/shift position the menu without detached-element hiding.
  return (
    <Portal>
      <Menu
        opened
        onChange={(opened) => {
          if (!opened) close()
        }}
        position="bottom-start"
        width={260}
        shadow="md"
        withinPortal
        floatingStrategy="fixed"
        hideDetached={false}
        returnFocus={false}
        closeOnItemClick={false}
        closeOnClickOutside={false}
        withInitialFocusPlaceholder={false}
        middlewares={{ flip: true, shift: { padding: 8 } }}
      >
        <Menu.Target>
          <span
            aria-hidden="true"
            className="sky-workstream-menu-anchor"
            style={{
              left: Math.max(8, Math.min(window.innerWidth - 8, target.x)),
              top: Math.max(8, Math.min(window.innerHeight - 8, target.y)),
            }}
          />
        </Menu.Target>
        <Menu.Dropdown ref={attachDropdown} aria-label={`Project menu for ${target.title}`}>
          <Menu.Label className="sky-workstream-menu-title">{target.title}</Menu.Label>
          <Menu.Item disabled={busy} onClick={() => choose(onOpen)}>
            Open project
          </Menu.Item>
          <Menu.Item disabled={busy} onClick={() => choose(onRelate)}>
            Relate to…
          </Menu.Item>
          <Menu.Divider />
          {actions.map(({ label, action }) => (
            <Menu.Item key={action} disabled={busy} onClick={() => choose(() => onStatus(action))}>
              {label}
            </Menu.Item>
          ))}
          <Menu.Divider />
          <Menu.Label>Color</Menu.Label>
          <WorkstreamColorPicker color={color} onChange={chooseColor} disabled={busy} inMenu />
          {canDelete && (
            <>
              <Menu.Divider />
              <Menu.Item className="sky-workstream-menu-delete" disabled={busy} onClick={() => choose(onDelete)}>
                Delete project
              </Menu.Item>
            </>
          )}
        </Menu.Dropdown>
      </Menu>
    </Portal>
  )
}
