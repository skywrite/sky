/**
 * The menu a marked word opens: its fixes, and one quieter line under them — add the word to the dictionary, or
 * dismiss a grammar suggestion. It sits under the word, takes no focus, and goes away as soon as the person types,
 * scrolls or clicks elsewhere. The arrow keys walk it and Enter picks, but only after an arrow has chosen something:
 * in the chat's input Enter alone still sends.
 */

import { menuPlace } from './text.ts'

export interface MenuChoices {
  /** What the menu is about, for a screen reader: "Spelling: calandar". */
  label: string
  /** The fixes, best first. */
  fixes: Array<{ label: string; apply(): void }>
  /** The line under the fixes. It resolves to null when it worked, else why it did not, in words to show. */
  other: { label: string; run(): Promise<string | null> }
}

let close: (() => void) | null = null

/** Closes the open menu, if there is one. */
export function closeMenu() {
  close?.()
}

function item(label: string, className: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.setAttribute('role', 'menuitem')
  button.tabIndex = -1
  button.textContent = label
  return button
}

/** Opens the menu for the word drawn at `word` (its box on the page). */
export function openMenu(word: DOMRect, choices: MenuChoices) {
  closeMenu()
  const menu = document.createElement('div')
  menu.className = 'sky-proofread-menu'
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', choices.label)

  const items: HTMLButtonElement[] = []
  for (const fix of choices.fixes) {
    const button = item(fix.label, 'sky-proofread-fix')
    button.addEventListener('click', () => {
      closeMenu()
      fix.apply()
    })
    items.push(button)
    menu.append(button)
  }
  if (choices.fixes.length === 0) {
    const none = document.createElement('p')
    none.className = 'sky-proofread-none'
    none.textContent = 'No suggestions'
    menu.append(none)
  }

  const other = item(choices.other.label, 'sky-proofread-other')
  const problem = document.createElement('p')
  problem.className = 'sky-proofread-problem'
  problem.setAttribute('role', 'alert')
  problem.hidden = true
  other.addEventListener('click', async () => {
    other.disabled = true
    const why = await choices.other.run()
    if (why === null) {
      closeMenu()
      return
    }
    // The word stays marked and the menu stays open, saying what happened, so the person can try again.
    other.disabled = false
    problem.textContent = why
    problem.hidden = false
    place()
  })
  items.push(other)
  menu.append(other, problem)

  // A press on the menu must not take the caret out of the text.
  menu.addEventListener('mousedown', (event) => event.preventDefault())

  let active = -1
  const choose = (index: number) => {
    active = (index + items.length) % items.length
    for (const [at, button] of items.entries()) button.toggleAttribute('data-active', at === active)
  }

  const place = () => {
    const box = menu.getBoundingClientRect()
    const spot = menuPlace(
      word,
      { width: box.width, height: box.height },
      { width: window.innerWidth, height: window.innerHeight },
    )
    menu.style.left = `${spot.left}px`
    menu.style.top = `${spot.top}px`
  }

  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeMenu()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      const step = event.key === 'ArrowDown' ? 1 : -1
      choose(active === -1 ? (step === 1 ? 0 : items.length - 1) : active + step)
    } else if (event.key === 'Enter' && active !== -1) {
      event.preventDefault()
      event.stopPropagation()
      items[active]?.click()
    } else if (!['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) {
      // Any other key is the person going back to writing.
      closeMenu()
    }
  }
  const onPress = (event: Event) => {
    if (!(event.target instanceof Node) || !menu.contains(event.target)) closeMenu()
  }

  document.addEventListener('keydown', onKey, true)
  document.addEventListener('mousedown', onPress, true)
  window.addEventListener('scroll', onPress, true)
  window.addEventListener('resize', closeMenu)
  window.addEventListener('blur', closeMenu)

  close = () => {
    close = null
    document.removeEventListener('keydown', onKey, true)
    document.removeEventListener('mousedown', onPress, true)
    window.removeEventListener('scroll', onPress, true)
    window.removeEventListener('resize', closeMenu)
    window.removeEventListener('blur', closeMenu)
    menu.remove()
  }

  document.body.append(menu)
  place()
}
