import { Button, Stack, TextInput } from '@mantine/core'
import { useCallback, useEffect, useState } from 'react'
import type { AgentLesson, AgentLessonsDocument, LessonCommand } from '#lib/agents/lessons.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { request } from '../request.ts'

const MAX_LESSON_CHARS = 400

type CommandBody =
  | { action: 'add'; lesson: string }
  | { action: 'edit'; id: string; lesson: string }
  | { action: 'retire'; id: string; active: boolean }

export function LessonsSettings({ agent, onSaved }: { agent: AgentSummary; onSaved: (message: string) => void }) {
  const path = '/' + agent.key + '/lessons'
  const [doc, setDoc] = useState<AgentLessonsDocument>()
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const [newLesson, setNewLesson] = useState('')
  const [editingId, setEditingId] = useState<string>()
  const [editText, setEditText] = useState('')
  const [reloadTick, setReloadTick] = useState(0)

  const reload = useCallback(() => {
    setError('')
    setReloadTick((tick) => tick + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void request<AgentLessonsDocument>(path, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return
        setDoc(data)
        setError('')
      })
      .catch((cause) => {
        if (controller.signal.aborted) return
        setError(cause instanceof Error ? cause.message : 'Could not load saved lessons.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [path, agent.registration, reloadTick])

  async function send(body: CommandBody, toast: string) {
    if (!doc || busy) return
    setBusy(true)
    setError('')
    try {
      const payload: LessonCommand = {
        ...body,
        registration: agent.registration,
        expectedRevision: doc.revision,
      }
      const next = await request<AgentLessonsDocument>(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      setDoc(next)
      if (body.action === 'add') {
        setAdding(false)
        setNewLesson('')
      }
      if (body.action === 'edit') {
        setEditingId(undefined)
        setEditText('')
      }
      onSaved(toast)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save lessons. Refresh and try again.')
    } finally {
      setBusy(false)
    }
  }

  function startEdit(entry: AgentLesson) {
    setEditingId(entry.id)
    setEditText(entry.lesson)
    setAdding(false)
    setError('')
  }

  const lessons = doc?.lessons ?? []
  const activeLessons = lessons.filter((entry) => entry.active)
  const retiredLessons = lessons.filter((entry) => !entry.active)

  return (
    <div className="sky-as-block" aria-label="Lessons Learned">
      <div className="sky-as-block-head">
        <span>Lessons Learned</span>
        {doc && !adding && (
          <Button
            size="sm"
            variant="default"
            disabled={busy}
            onClick={() => {
              setAdding(true)
              setEditingId(undefined)
              setError('')
            }}
          >
            Add lesson
          </Button>
        )}
      </div>
      <div className="sky-as-block-pad">
        <Stack gap="sm">
          <p className="sky-as-block-note" style={{ marginBottom: 0 }}>
            Saved in <code className="sky-as-code">me/lessons.md</code> and carried across future assignments and chats.
            These are preferences only and never expand permissions, grant tools or broker access, or waive review.
          </p>

          {error && (
            <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span>{error}</span>
              <Button size="xs" variant="default" disabled={busy} onClick={reload}>
                Refresh
              </Button>
            </div>
          )}

          {loading && !doc && <p role="status">Loading lessons…</p>}

          {adding && (
            <Stack gap="xs">
              <TextInput
                label="New preference"
                placeholder="Keep weekly summaries under five bullets."
                value={newLesson}
                maxLength={MAX_LESSON_CHARS}
                disabled={busy}
                onChange={(event) => setNewLesson(event.currentTarget.value)}
              />
              <div className="sky-agent-buttons">
                <Button
                  size="sm"
                  disabled={busy || !newLesson.trim()}
                  onClick={() => void send({ action: 'add', lesson: newLesson.trim() }, 'Saved lesson.')}
                >
                  Save lesson
                </Button>
                <Button
                  size="sm"
                  variant="default"
                  disabled={busy}
                  onClick={() => {
                    setAdding(false)
                    setNewLesson('')
                  }}
                >
                  Cancel
                </Button>
              </div>
            </Stack>
          )}

          {doc && !lessons.length && !adding && (
            <p className="sky-as-block-note" style={{ marginBottom: 0 }}>
              No lessons saved yet. Durable preferences from your assignment feedback appear here automatically, or you
              can add one above.
            </p>
          )}

          {[...activeLessons, ...retiredLessons].map((entry) => {
            const editing = editingId === entry.id
            return (
              <div key={entry.id} className="sky-as-set-row">
                <div className="sky-as-set-txt" style={{ flex: 1 }}>
                  {editing ? (
                    <Stack gap="xs">
                      <TextInput
                        aria-label="Edit lesson"
                        value={editText}
                        maxLength={MAX_LESSON_CHARS}
                        disabled={busy}
                        onChange={(event) => setEditText(event.currentTarget.value)}
                      />
                      <div className="sky-agent-buttons">
                        <Button
                          size="sm"
                          disabled={busy || !editText.trim()}
                          onClick={() =>
                            void send({ action: 'edit', id: entry.id, lesson: editText.trim() }, 'Updated lesson.')
                          }
                        >
                          Save
                        </Button>
                        <Button
                          size="sm"
                          variant="default"
                          disabled={busy}
                          onClick={() => {
                            setEditingId(undefined)
                            setEditText('')
                          }}
                        >
                          Cancel
                        </Button>
                      </div>
                    </Stack>
                  ) : (
                    <>
                      <div
                        className="sky-as-set-label"
                        style={entry.active ? undefined : { opacity: 0.65, textDecoration: 'line-through' }}
                      >
                        {entry.lesson}
                      </div>
                      <div className="sky-as-set-sub">
                        Saved {entry.created}
                        {entry.sourceAssignmentId ? ` · From ${entry.sourceAssignmentId}` : ''}
                      </div>
                    </>
                  )}
                </div>
                {!editing && (
                  <div className="sky-as-set-ctl">
                    {!entry.active && <span className="sky-as-chip">Retired</span>}
                    <Button size="sm" variant="default" disabled={busy} onClick={() => startEdit(entry)}>
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="default"
                      disabled={busy}
                      onClick={() =>
                        void send(
                          { action: 'retire', id: entry.id, active: !entry.active },
                          entry.active ? 'Retired lesson.' : 'Restored lesson.',
                        )
                      }
                    >
                      {entry.active ? 'Retire' : 'Restore'}
                    </Button>
                  </div>
                )}
              </div>
            )
          })}
        </Stack>
      </div>
    </div>
  )
}
