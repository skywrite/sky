/**
 * The front matter as the identity line and the rail both see it: its rows, where each name
 * points, and one commit that writes the body back — trimmed to the block's convention.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { type Resolved, resolveNames } from './complete.ts'
import { ENTITY_KINDS } from './kinds.ts'
import { isEmptyFrontmatter, readAttachmentEntries, readFrontmatter, type Row } from './model.ts'
import { saveFrontmatter } from './save.ts'
import { isSlackChannel, readSlackRecipients, type SlackRecipients } from './slackRecipients.ts'

export interface FrontmatterState {
  /** The body as it is; '' when the document has no block */
  body: string
  rows: Row[]
  /** Why the YAML could not be read as rows */
  error?: string
  resolved: Record<string, Resolved | null>
  slackRecipients?: SlackRecipients
  /** Points a name at a profile just added from its chip */
  learn: (name: string, hit: Resolved) => void
  /** The key whose control should take focus on its next render */
  focusKey: string | null
  setFocusKey: (key: string | null) => void
  /** Writes a new body; a body without keys removes the block */
  commit: (text: string) => void
  /** Rewrites the body from its latest text, so changes made one after another each see the last */
  update: (change: (body: string) => string) => void
  /**
   * Changes the body from either view: as update does while editing; while reading — where a
   * chip's suggestion is the one change offered — written to the file itself and shown at once
   */
  amend: (change: (body: string) => string) => Promise<void>
  /** Adopts a front matter body already written on disk by a server-side document mutation (such as attachment rename). */
  adopt: (text: string | null) => void
  readOnly: boolean
}

export function useFrontmatter(
  text: string | null,
  file: string,
  onChange?: (text: string | null) => void,
): FrontmatterState {
  // What reading wrote stands in for the text it replaced, until the page reads the file again.
  const [written, setWritten] = useState<{ file: string; over: string; text: string } | null>(null)
  const read = text ?? ''
  const body = written && written.file === file && written.over === read ? written.text : read
  const parsed = useMemo(() => readFrontmatter(body), [body])
  const rows = parsed.rows
  const slackRecipients = useMemo(() => readSlackRecipients(rows), [rows])
  const [resolved, setResolved] = useState<Record<string, Resolved | null>>({})
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const names = useMemo(() => {
    const out = new Set<string>()
    for (const row of rows) {
      if (!ENTITY_KINDS[row.kind] || row.kind === 'tags' || !Array.isArray(row.value)) continue
      for (const chip of row.value) {
        if (slackRecipients && row.key === 'to' && isSlackChannel(chip)) continue
        out.add(chip)
      }
    }
    for (const entry of readAttachmentEntries(body)) {
      for (const name of entry.rel) out.add(name)
    }
    return [...out].toSorted()
  }, [rows, body, slackRecipients])
  const namesKey = names.join('\n')
  useEffect(() => {
    if (names.length === 0) return
    let alive = true
    void resolveNames(names, file).then((found) => {
      if (alive) setResolved((previous) => ({ ...previous, ...found }))
    })
    return () => {
      alive = false
    }
  }, [namesKey, file]) // eslint-disable-line react-hooks/exhaustive-deps -- names is derived from namesKey
  const readRef = useRef(read)
  readRef.current = read
  // What the body is right now — a commit's text before the page has re-rendered with it.
  const latest = useRef(body)
  latest.current = body
  const commit = (next: string) => {
    if (!onChange) return
    // The block's text has no trailing newline; the YAML document's does.
    const trimmed = next.replace(/\n$/, '')
    latest.current = trimmed
    onChange(isEmptyFrontmatter(trimmed) ? null : trimmed)
  }
  const update = (change: (body: string) => string) => commit(change(latest.current))
  const amend = async (change: (body: string) => string) => {
    if (onChange) return update(change)
    const next = await saveFrontmatter(file, change)
    setWritten({ file, over: readRef.current, text: next })
  }
  const adopt = (next: string | null) => {
    const trimmed = (next ?? '').replace(/\n$/, '')
    latest.current = trimmed
    if (onChange) onChange(isEmptyFrontmatter(trimmed) ? null : trimmed)
    else setWritten({ file, over: readRef.current, text: trimmed })
  }
  const learn = (name: string, hit: Resolved) => setResolved((previous) => ({ ...previous, [name]: hit }))
  return {
    body,
    rows,
    error: parsed.error,
    resolved,
    slackRecipients,
    learn,
    focusKey,
    setFocusKey,
    commit,
    update,
    amend,
    adopt,
    readOnly: !onChange,
  }
}
