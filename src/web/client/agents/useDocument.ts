import { useRef, useState } from 'react'
import { documentBytes, type AgentDocument } from '#lib/agents/document.ts'
import { request } from './request.ts'

export function useDocument(supported: boolean) {
  const picker = useRef<HTMLInputElement>(null)
  const [attached, setAttached] = useState<AgentDocument>()
  const [preview, show] = useState<AgentDocument>()
  const [error, fail] = useState('')
  const [reading, read] = useState(false)
  const [attempted, attempt] = useState(false)
  function pick() {
    if (!supported) return attempt(true)
    picker.current?.click()
  }
  async function select(files: File[]) {
    if (!files.length || reading) return
    if (!supported) return attempt(true)
    if (attached || files.length > 1) {
      fail('Attach one document at a time. Remove the current document to choose another.')
      return
    }
    const file = files[0]
    if (file.size > documentBytes) {
      fail(file.name + ' is larger than 8 MB. Attach a smaller file or paste an excerpt.')
      return
    }
    const body = new FormData()
    body.set('file', file)
    read(true)
    fail('')
    try {
      show(await request<AgentDocument>('/document', { method: 'POST', body }))
    } catch (error) {
      fail(
        file.name + ' was not attached. ' + (error instanceof Error ? error.message : 'Try again or paste the text.'),
      )
    } finally {
      read(false)
    }
  }
  function clear() {
    setAttached(undefined)
    attempt(false)
    fail('')
  }
  return {
    picker,
    pick,
    needsUpdate: attempted && !supported,
    select,
    attached,
    setAttached,
    preview,
    show,
    error,
    reading,
    clear,
  }
}
