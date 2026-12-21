import { useEffect } from 'react'
import { KEYBOARD_FRAME, useKeyboardFrame } from '../shell/useKeyboardFrame.ts'

/**
 * A phone's keyboard takes half the room a dialog had. While `on`, the dialog ends where the keys begin
 * (import.css), and the field the keyboard was raised for stays in view between its title and its buttons.
 */
export function useFieldInView(on: boolean): void {
  useKeyboardFrame(on)
  useEffect(() => {
    const reveal = () => {
      const field = document.activeElement
      if (field?.closest('.sky-confirm-scroll')) field.scrollIntoView({ block: 'nearest' })
    }
    window.addEventListener(KEYBOARD_FRAME, reveal)
    return () => window.removeEventListener(KEYBOARD_FRAME, reveal)
  }, [])
}
