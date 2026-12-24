import { Button, FocusTrap, NativeSelect } from '@mantine/core'
import { type ReactNode, useEffect, useEffectEvent, useState } from 'react'
import { inPlace } from './inPlace.ts'
import type { MoreLink } from './moreDestinations.ts'
import { SidebarIcon } from './sidebarIcon.tsx'
import './MorePanel.css'

export function MorePanel({
  groups,
  shortcuts,
  active,
  phone,
  brand,
  notices,
  navigate,
  onSearch,
  onSave,
  onClose,
}: {
  groups: { label: string; links: MoreLink[] }[]
  shortcuts: MoreLink[]
  active: string | null
  phone: boolean
  brand: ReactNode
  notices: ReactNode
  navigate: (to: string) => void
  onSearch?: () => void
  onSave: (hrefs: string[]) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState<string[] | null>(null)
  const close = useEffectEvent(onClose)
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        close()
      }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [])

  const options = groups.flatMap((group) => group.links.map((link) => ({ value: link.href, label: link.label })))
  const swap = (slot: number, href: string) => {
    setDraft((current) => {
      if (!current) return null
      const next = [...current]
      const other = current.indexOf(href)
      if (other !== -1) next[other] = current[slot]!
      next[slot] = href
      return next
    })
  }

  return (
    <>
      <div className="sky-more-panel-scrim" onClick={onClose} />
      <FocusTrap key={draft ? 'shortcuts' : 'links'}>
        <div
          id="sky-more-panel"
          className="sky-more-panel"
          role="dialog"
          aria-modal="true"
          aria-label={draft ? 'Edit shortcuts' : 'More'}
        >
          {draft ? (
            <form
              className="sky-shortcut-editor"
              onSubmit={(event) => {
                event.preventDefault()
                onSave(draft)
                onClose()
              }}
            >
              <strong>Sidebar Shortcuts</strong>
              {draft.map((href, slot) => (
                <NativeSelect
                  key={slot}
                  label={`Shortcut ${slot + 1}`}
                  value={href}
                  data={options}
                  onChange={(event) => swap(slot, event.currentTarget.value)}
                />
              ))}
              <div className="sky-shortcut-actions">
                <Button variant="secondary" onClick={() => setDraft(null)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary">
                  Save
                </Button>
              </div>
            </form>
          ) : (
            <>
              {phone ? (
                <>
                  <div className="sky-side-top sky-more-panel-brand">{brand}</div>
                  {notices}
                </>
              ) : (
                <>
                  <div className="sky-more-heading">
                    <strong>More</strong>
                    <Button
                      size="compact-sm"
                      variant="subtle"
                      onClick={() => setDraft(shortcuts.map((link) => link.href))}
                    >
                      Edit shortcuts
                    </Button>
                  </div>
                  {onSearch && (
                    <div className="sky-list" data-icons role="group" aria-label="Search">
                      <button
                        type="button"
                        className="sky-list-row sky-more-search"
                        aria-keyshortcuts="Meta+K Control+K"
                        onClick={onSearch}
                      >
                        <SidebarIcon name="search" />
                        <span className="sky-list-label">Search</span>
                        <kbd className="sky-more-shortcut">⌘K</kbd>
                      </button>
                    </div>
                  )}
                </>
              )}
              {groups.map((group) => {
                const links = group.links.filter((link) => phone || !shortcuts.some((pin) => pin.href === link.href))
                if (!links.length) return null
                return (
                  <div className="sky-list" key={group.label} data-icons role="group" aria-label={group.label}>
                    {links.map(({ href, label, icon }) => (
                      <a
                        key={href}
                        href={href}
                        className="sky-list-row"
                        data-active={active === href}
                        aria-current={active === href ? 'page' : undefined}
                        onClick={(event) => inPlace(event, () => navigate(href))}
                      >
                        <SidebarIcon name={icon} />
                        <span className="sky-list-label">{label}</span>
                      </a>
                    ))}
                  </div>
                )
              })}
            </>
          )}
        </div>
      </FocusTrap>
    </>
  )
}
