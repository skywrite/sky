/**
 * File lifecycle hook for a Moment on `/<ymd>/moments/<slug>` or `/<ymd>/moments/new`.
 * Defaults to Personal Complete and supports creating the file immediately on photo/video drop
 * even before the person types a title or story.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { BLANK_MOMENT, frontmatterOf, saveDelay } from './document.ts'
import { NEW_MOMENT } from './routes.ts'

export type MomentCategory = 'Personal' | 'Professional'

export type MomentStatusKind = 'loading' | 'blank' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict' | 'missing'

export interface MomentFile {
  kind: MomentStatusKind
  statusText: string
  problem: string | null
  path: string | null
  slug: string
  category: MomentCategory
  shown: { text: string; generation: number } | null
  changed(content: string): void
  current(): string
  currentPath(): string | null
  /** Ensure the moment exists on disk (used when dropping photos onto a blank new moment). */
  ensureCreated(fallbackTitle?: string): Promise<string | null>
  flush(): Promise<boolean>
  markDeleted(): void
  reload(): Promise<void>
  keepMine(): Promise<boolean>
  takeSaved(): void
  setCategory(category: MomentCategory): void
}

interface Opened {
  path: string | null
  slug: string
  version: number
  base: string
}

type Failure = Error & { status?: number; body?: { content?: string; version?: number } }

const POLL_MS = 5000

function contentApi(filePath: string): string {
  return `/docs/_api/content/${filePath.split('/').map(encodeURIComponent).join('/')}`
}

async function call<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const json = body === undefined ? undefined : JSON.stringify(body)
  const response = await fetch(
    url,
    json === undefined
      ? { method }
      : { method, headers: { 'content-type': 'application/json' }, body: json, keepalive: json.length < 60_000 },
  )
  const answer = (await response.json().catch(() => ({}))) as { error?: string; message?: string }
  if (!response.ok) {
    const failure: Failure = new Error(answer.error ?? answer.message ?? `The request failed (${response.status}).`)
    failure.status = response.status
    failure.body = answer as Failure['body']
    throw failure
  }
  return answer as T
}

export function useMomentFile(
  ymd: string,
  slug: string,
  hooks: { onCreated(slug: string): void; onStamped(content: string): void },
): MomentFile {
  const [kind, setKind] = useState<MomentStatusKind>('loading')
  const [statusText, setStatusText] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [filePath, setFilePath] = useState<string | null>(null)
  const [activeSlug, setActiveSlug] = useState<string>(slug)
  const [category, setCategoryState] = useState<MomentCategory>('Personal')
  const [shown, setShown] = useState<MomentFile['shown']>(null)
  const opened = useRef<Opened | null>(null)
  const text = useRef('')
  const categoryRef = useRef<MomentCategory>('Personal')
  const saving = useRef<Promise<boolean> | null>(null)
  const reloading = useRef<Promise<void> | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const conflict = useRef<{ content: string; version: number } | null>(null)
  const alive = useRef(true)
  const hookRef = useRef(hooks)
  hookRef.current = hooks

  const report = useCallback((next: MomentStatusKind, words: string) => {
    if (!alive.current) return
    setKind(next)
    setStatusText(words)
  }, [])

  const show = useCallback((content: string) => {
    setShown((previous) => ({ text: content, generation: (previous?.generation ?? 0) + 1 }))
  }, [])

  const save = useCallback(
    async (options: { force?: boolean; allowEmpty?: boolean; fallbackTitle?: string } = {}): Promise<boolean> => {
      window.clearTimeout(timer.current)
      timer.current = undefined
      if (reloading.current) await reloading.current
      if (saving.current) {
        if (!(await saving.current)) return false
        return save(options)
      }
      const run = async (): Promise<boolean> => {
        let overwrite = options.force === true
        let allowEmpty = options.allowEmpty === true
        while (
          opened.current &&
          (text.current !== opened.current.base || overwrite || (allowEmpty && !opened.current.path))
        ) {
          const moment = opened.current
          const content = text.current
          if (!moment.path && !allowEmpty && saveDelay(content, false) === null) {
            report('blank', '')
            return true
          }
          report('saving', 'Saving…')
          try {
            if (!moment.path) {
              const created = await call<{
                path: string
                slug: string
                content: string
                version: number
                problem: string | null
              }>(`/day/${ymd}/moments`, 'POST', {
                content,
                category: categoryRef.current,
                ...(allowEmpty ? { allowEmpty: true, title: options.fallbackTitle } : {}),
              })
              opened.current = {
                path: created.path,
                slug: created.slug,
                version: created.version,
                base: created.content,
              }
              allowEmpty = false
              if (alive.current) {
                setFilePath(created.path)
                setActiveSlug(created.slug)
                setProblem(created.problem)
              }
              const stamped =
                text.current === content ? created.content : withFrontmatterOf(text.current, created.content)
              text.current = stamped
              if (alive.current) {
                hookRef.current.onStamped(stamped)
                hookRef.current.onCreated(created.slug)
              }
            } else {
              const saved = await call<{ version: number }>(contentApi(moment.path), 'PUT', {
                content,
                version: moment.version,
                force: overwrite,
              })
              moment.version = saved.version
              moment.base = content
              overwrite = false
              conflict.current = null
            }
          } catch (cause) {
            const failure = cause as Failure
            if (failure.status === 409 && typeof failure.body?.content === 'string') {
              conflict.current = { content: failure.body.content, version: failure.body.version ?? 0 }
              report('conflict', 'Changed elsewhere')
              if (alive.current)
                setProblem(
                  'This moment was changed outside this page since it opened. Keep your version, or use the saved one.',
                )
            } else {
              report('error', 'Not saved')
              if (alive.current) setProblem(`${failure.message} Your edits are still on this page.`)
            }
            return false
          }
        }
        report(opened.current?.path ? 'saved' : 'blank', opened.current?.path ? 'Saved' : '')
        return true
      }
      saving.current = run()
      try {
        return await saving.current
      } finally {
        saving.current = null
      }
    },
    [report, ymd],
  )

  const changed = useCallback(
    (content: string) => {
      text.current = content
      const moment = opened.current
      if (!moment || conflict.current) return
      window.clearTimeout(timer.current)
      timer.current = undefined
      if (content === moment.base) {
        report(moment.path ? 'saved' : 'blank', moment.path ? 'Saved' : '')
        return
      }
      const delay = saveDelay(content, moment.path !== null)
      if (delay === null) {
        report('blank', '')
        return
      }
      report('dirty', moment.path ? 'Unsaved' : 'Not saved yet')
      timer.current = window.setTimeout(() => void save(), delay)
    },
    [report, save],
  )

  useEffect(() => {
    alive.current = true
    if (slug === NEW_MOMENT) {
      opened.current = { path: null, slug: NEW_MOMENT, version: 0, base: BLANK_MOMENT }
      text.current = BLANK_MOMENT
      categoryRef.current = 'Personal'
      setCategoryState('Personal')
      setActiveSlug(NEW_MOMENT)
      setFilePath(null)
      report('blank', '')
      show(BLANK_MOMENT)
    } else {
      void (async () => {
        try {
          const found = await call<{ path: string; category: MomentCategory | null }>(
            `/day/${ymd}/moments/${encodeURIComponent(slug)}`,
          )
          const file = await call<{ content: string; version: number }>(contentApi(found.path))
          if (!alive.current) return
          opened.current = { path: found.path, slug, version: file.version, base: file.content }
          text.current = file.content
          categoryRef.current = found.category ?? 'Personal'
          setCategoryState(categoryRef.current)
          setActiveSlug(slug)
          setFilePath(found.path)
          report('saved', 'Saved')
          show(file.content)
        } catch (cause) {
          const failure = cause as Failure
          report(failure.status === 404 ? 'missing' : 'error', '')
          if (alive.current) setProblem(failure.message)
        }
      })()
    }
    return () => {
      alive.current = false
    }
  }, [ymd, slug, report, show])

  useEffect(() => {
    const poll = window.setInterval(() => {
      const moment = opened.current
      if (!moment?.path || saving.current || timer.current !== undefined || text.current !== moment.base) return
      void call<{ content: string; version: number }>(contentApi(moment.path))
        .then((file) => {
          if (opened.current !== moment || text.current !== moment.base || file.version === moment.version) return
          moment.version = file.version
          if (!alive.current || opened.current !== moment) return
          moment.base = file.content
          text.current = file.content
          show(file.content)
          report('saved', 'Updated from file')
        })
        .catch(() => {})
    }, POLL_MS)
    return () => window.clearInterval(poll)
  }, [report, show])

  const deletedRef = useRef(false)
  useEffect(() => {
    deletedRef.current = false
  }, [ymd, slug])

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      const moment = opened.current
      if (
        deletedRef.current ||
        !moment ||
        text.current === moment.base ||
        saveDelay(text.current, moment.path !== null) === null
      )
        return
      event.preventDefault()
      void save()
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => {
      window.removeEventListener('beforeunload', beforeUnload)
      const moment = opened.current
      if (!deletedRef.current && moment && text.current !== moment.base) void save()
    }
  }, [save])

  return {
    kind,
    statusText,
    problem,
    path: filePath,
    slug: activeSlug,
    category,
    shown,
    changed,
    current: () => text.current,
    currentPath: () => opened.current?.path ?? null,
    ensureCreated: async (fallbackTitle) => {
      if (opened.current?.path) return opened.current.path
      const ok = await save({ allowEmpty: true, fallbackTitle })
      return ok ? (opened.current?.path ?? null) : null
    },
    flush: () => save(),
    markDeleted: () => {
      deletedRef.current = true
      window.clearTimeout(timer.current)
      timer.current = undefined
    },
    reload: async () => {
      const moment = opened.current
      if (!moment?.path) return
      const run = async () => {
        if (saving.current) await saving.current
        const fresh = await call<{ content: string; version: number }>(contentApi(moment.path!)).catch(() => null)
        if (!alive.current || !fresh || opened.current !== moment) return
        window.clearTimeout(timer.current)
        timer.current = undefined
        conflict.current = null
        moment.version = fresh.version
        moment.base = fresh.content
        text.current = fresh.content
        setProblem(null)
        report('saved', 'Saved')
        show(fresh.content)
      }
      const task = run()
      reloading.current = task
      try {
        await task
      } finally {
        if (reloading.current === task) reloading.current = null
      }
    },
    keepMine: () => {
      if (alive.current) setProblem(null)
      const kept = conflict.current
      if (kept && opened.current) opened.current.version = kept.version
      return save({ force: true })
    },
    takeSaved: () => {
      const kept = conflict.current
      const moment = opened.current
      if (!kept || !moment) return
      conflict.current = null
      moment.version = kept.version
      moment.base = kept.content
      text.current = kept.content
      setProblem(null)
      report('saved', 'Saved')
      show(kept.content)
    },
    setCategory: (next) => {
      const previous = categoryRef.current
      categoryRef.current = next
      setCategoryState(next)
      const moment = opened.current
      if (!moment?.path) return
      void call(`/day/${ymd}/moments/${encodeURIComponent(moment.slug)}/category`, 'PUT', { category: next }).catch(
        (cause: Error) => {
          categoryRef.current = previous
          if (alive.current) {
            setCategoryState(previous)
            setProblem(`The moment stays in its list: ${cause.message}`)
          }
        },
      )
    },
  }
}

function withFrontmatterOf(content: string, stamped: string): string {
  const frontmatter = frontmatterOf(stamped)
  if (frontmatter === null) return content
  const body = content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')
  return `---\n${frontmatter}\n---\n${body.startsWith('\n') ? body : `\n${body}`}`
}
