import { type DragEvent, useRef, useState } from 'react'

/** The two ways a file of your own gets in: picked from this computer, or dropped anywhere on the page. */
export function useAddFiles(onAdd: (files: File[]) => void) {
  const picker = useRef<HTMLInputElement>(null)
  const depth = useRef(0)
  const [dragging, setDragging] = useState(false)
  const holdsFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files')
  const drop = {
    onDragEnter: (event: DragEvent) => {
      if (!holdsFiles(event)) return
      event.preventDefault()
      depth.current++
      setDragging(true)
    },
    onDragOver: (event: DragEvent) => {
      if (!holdsFiles(event)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave: (event: DragEvent) => {
      if (!holdsFiles(event)) return
      depth.current = Math.max(0, depth.current - 1)
      if (depth.current === 0) setDragging(false)
    },
    onDrop: (event: DragEvent) => {
      if (!holdsFiles(event)) return
      event.preventDefault()
      depth.current = 0
      setDragging(false)
      onAdd([...event.dataTransfer.files])
    },
  }
  return { picker, dragging, drop, onAdd, pick: () => picker.current?.click() }
}

export type AddFiles = ReturnType<typeof useAddFiles>
