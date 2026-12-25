import './GroupCanvas.css'
import { Button, Menu, SegmentedControl } from '@mantine/core'
import { useEffect, useMemo, useState } from 'react'
import type { SaveCanvas } from '../../../../service/handler/people/schema.ts'
import {
  newGroupHref,
  profileHref,
  groupHref,
  type GroupDetail,
  type PeopleIndex,
} from '../../../../service/handler/people/types.ts'
import { fileHref } from '../../explorer/explorer.tsx'
import { RenderedHtml } from '../../lib/renderedHtml.tsx'
import { GroupDialog, type Dialog, type SaveFields } from '../GroupDialog.tsx'
import { peopleApi } from '../peopleApi.ts'
import { CanvasIcon } from './CanvasIcon.tsx'
import {
  card,
  changedBy,
  connect,
  count,
  createDraft,
  nameIndex,
  membersOf,
  serializeCanvas,
  sameCanvas,
  step,
  timeline,
  type Draft,
  type Timeline,
} from './draft.ts'
import { Face } from './Face.tsx'
import { GroupAssistant } from './GroupAssistant.tsx'
import { GroupMap } from './GroupMap.tsx'
import { useCanvasAssistant } from './useCanvasAssistant.ts'
import { useGroupConnections } from './useGroupConnections.ts'
import { useGroupTitle } from './useGroupTitle.ts'

// Keep an unsaved draft across navigation inside this tab. Never silently rebase it over notebook edits.
const drafts = new Map<string, { revision?: string; state: Timeline }>()

interface Props {
  index: PeopleIndex
  group: GroupDetail | null
  navigate: (to: string, replace?: boolean) => void
  refresh: () => Promise<void>
}

export function GroupCanvas({ index, group, navigate, refresh }: Props) {
  const key = group?.name ?? ''
  const initial = useMemo(() => createDraft(group, index.people), [group, index.people])
  const [state, set] = useState(() => drafts.get(key)?.state ?? timeline(initial))
  const [revision, setRevision] = useState(() => drafts.get(key)?.revision ?? group?.revision)
  const [dialog, open] = useState<Dialog>()
  const [mode, modeTo] = useState('canvas')
  const names = useMemo(
    () => nameIndex(index.people.map(card), index.people, index.ownerId),
    [index.people, index.ownerId],
  )
  const current = state.current
  const changed = !sameCanvas(current, initial)
  const assistant = useCanvasAssistant(state, set, names, group?.name)
  const { draft: preview, live, pending, thinking, notify } = assistant
  const editing = !!assistant.text.trim() || thinking
  const locked = live || editing
  const originalIds = useMemo(() => new Set(group?.members.map((m) => m.id)), [group])
  const infer = !group || !!preview.connectionMode || membersOf(preview).some((p) => !originalIds.has(p.id))
  const proposal = useGroupConnections(preview, index.ownerId, infer && !assistant.playing && !editing && !pending)
  const draft = live && proposal ? proposal : preview
  useEffect(() => {
    if (!proposal || preview !== current || locked || pending || dialog) return
    // Undo must return to an ordinary draft, without immediately suggesting the same links again.
    set(changedBy({ ...state, current: { ...current, connectionMode: 'manual' } }, proposal))
    if (proposal.connections.length && !assistant.notice)
      notify('Sky suggested family connections. You can edit them or undo.')
  }, [proposal, preview, current, locked, pending, dialog, state, notify, assistant.notice])
  const inspecting = dialog?.kind === 'card' && !pending
  useEffect(() => {
    if (locked && inspecting) open(undefined)
  }, [locked, inspecting])
  const roster = membersOf(draft)
  const suggested = useGroupTitle(assistant.playing || editing ? current : draft)
  const title = draft.name || suggested || 'New group'
  const problem = group?.conflict
    ? 'Several files share this group name. Give each file a unique name before editing.'
    : group?.canvasError

  useEffect(() => {
    document.title = 'sky · ' + title + (mode === 'canvas' ? ' · Canvas' : ' · Members')
  }, [title, mode])
  useEffect(() => {
    if (changed) drafts.set(key, { revision, state })
    else drafts.delete(key)
  }, [changed, state, key, revision])
  useEffect(() => {
    if (!changed && !locked) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [changed, locked])
  function edit(change: (next: Draft) => void) {
    const next = structuredClone(current)
    change(next)
    if (dialog?.kind === 'connection') next.connectionMode = 'manual'
    set(changedBy(state, next))
    assistant.cancel()
  }
  function history(action: 'undo' | 'redo') {
    open(undefined)
    assistant.cancel()
    set(step(state, action))
  }
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (pending || (dialog && !inspecting)) return
      if (inspecting && event.key === 'Escape') {
        open(undefined)
        return
      }
      if (event.key === 'Escape') {
        assistant.cancel()
        return
      }
      if (locked || (event.target as Element)?.closest('input,textarea,select,[contenteditable]')) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        history(event.shiftKey ? 'redo' : 'undo')
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  })

  function discard() {
    if (changed && !confirm('Discard this draft and load the latest group?')) return
    assistant.cancel()
    drafts.delete(key)
    open(undefined)
    set(timeline(initial))
    setRevision(group?.revision)
    void refresh()
  }
  async function save(fields: SaveFields) {
    const body: SaveCanvas = {
      ...fields,
      originalName: group && fields.name !== group.name ? group.name : undefined,
      revision,
      members: membersOf(current).map(({ name, id, create }) => ({ name, id, create })),
      canvas: group && !changed ? group.canvas : serializeCanvas(current, index.people),
    }
    const saved = await peopleApi<{ name: string }>('/group/canvas', body)
    drafts.delete(key)
    open(undefined)
    if (!group || group.name !== saved.name) navigate(groupHref(saved.name), true)
    else await refresh()
  }

  function play() {
    modeTo('canvas')
    assistant.play()
  }
  function listen() {
    modeTo('canvas')
    assistant.listen()
  }
  const add = () => open({ kind: 'add' })
  if (problem)
    return (
      <main className="sky-main sky-people-main">
        <h1>{title}</h1>
        <p role="alert">{problem}</p>
        {group?.id && <Button onClick={() => navigate(fileHref(group.id!))}>Open notebook file</Button>}
        <Button onClick={() => navigate('/groups')}>Back to Groups</Button>
        <h2>Members</h2>
        {group?.members.map((p) => (
          <a key={p.id} className="sky-people-row" href={profileHref(p)}>
            {p.name}
          </a>
        ))}
      </main>
    )
  return (
    <div className="sky-group-editor">
      <main className="sky-main sky-group-canvas">
        <header className="sky-group-canvas-header">
          <div className="group-name">
            <button className="crumb" onClick={() => navigate('/groups')}>
              <CanvasIcon n="left" s={15} />
              Groups
            </button>
            <div className="title-line">
              <h1>
                {live ? (
                  <span title={title}>{title}</span>
                ) : (
                  <button
                    title={group ? 'Rename group' : suggested && !draft.name ? 'Edit suggested name' : 'Name group'}
                    onClick={() => open({ kind: 'name' })}
                    disabled={locked}
                  >
                    <span>{title}</span>
                    {group && <CanvasIcon n="pencil" s={17} />}
                  </button>
                )}
              </h1>
              <span>{count(roster.length)}</span>
            </div>
          </div>
          <div className="head-actions">
            <SegmentedControl
              value={mode}
              onChange={(value) => {
                open(undefined)
                modeTo(value)
              }}
              disabled={live}
              data={[
                {
                  value: 'canvas',
                  label: (
                    <span>
                      <CanvasIcon n="map" s={16} />
                      Canvas
                    </span>
                  ),
                },
                {
                  value: 'list',
                  label: (
                    <span>
                      <CanvasIcon n="list" s={16} />
                      List
                    </span>
                  ),
                },
              ]}
            />
            <Button
              variant="secondary"
              size="sm"
              className="add-person"
              aria-label="Add person"
              disabled={locked}
              onClick={add}
            >
              <CanvasIcon n="people" />
              <span>Add person</span>
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={locked || (!!group && !changed && !group.legacyCanvas)}
              onClick={() => open({ kind: 'save' })}
            >
              {group && !changed && !group.legacyCanvas ? 'Saved' : 'Save group'}
            </Button>
            <Menu shadow="md" width={224} position="bottom-end">
              <Menu.Target>
                <button className="smoothed" aria-label="Group options" disabled={locked}>
                  <CanvasIcon n="dot" s={21} />
                </button>
              </Menu.Target>
              <Menu.Dropdown>
                {group && (
                  <Menu.Item leftSection={<CanvasIcon n="pencil" s={16} />} onClick={() => open({ kind: 'name' })}>
                    Rename group
                  </Menu.Item>
                )}
                <Menu.Item
                  onClick={() => {
                    modeTo('canvas')
                    open({ kind: 'node' })
                  }}
                >
                  Add card or link
                </Menu.Item>
                {group && <Menu.Item onClick={() => modeTo('list')}>Members and notes</Menu.Item>}
                {group && !!group.memberCount && (
                  <Menu.Item onClick={() => navigate('/collections/share?group=' + encodeURIComponent(group.name))}>
                    Share collections
                  </Menu.Item>
                )}
                {group && <Menu.Item onClick={() => navigate(newGroupHref)}>Create group</Menu.Item>}
                {!group && <Menu.Item onClick={() => open({ kind: 'name' })}>Name group</Menu.Item>}
                <Menu.Item onClick={play}>Play example</Menu.Item>
                <Menu.Item onClick={() => open({ kind: 'help' })}>Canvas help</Menu.Item>
                {changed && (
                  <Menu.Item color="red" onClick={discard}>
                    Discard draft
                  </Menu.Item>
                )}
              </Menu.Dropdown>
            </Menu>
          </div>
        </header>
        {revision !== group?.revision && (
          <div role="alert">
            The group changed while you were away. Your draft is still here.{' '}
            <Button onClick={discard}>Review latest group</Button>
          </div>
        )}
        <div className="group-workspace">
          <div className={'map-area ' + mode}>
            {mode === 'canvas' ? (
              <GroupMap
                draft={draft}
                focus={assistant.focus}
                move={(person, point) =>
                  edit((next) => {
                    next.positions = next.positions.filter((p) => p.node !== person)
                    next.positions.push({ node: person, ...point })
                  })
                }
                select={(id) => open({ kind: 'card', person: current.cards.find((p) => p.id === id)! })}
                draw={(link) => {
                  const existing = current.connections.find(
                    (c) =>
                      c.type === link.type &&
                      ((c.from === link.from && c.to === link.to) ||
                        (link.type === 'association' && c.from === link.to && c.to === link.from)),
                  )
                  if (existing) {
                    open({ kind: 'connection', link: { ...existing, original: existing } })
                    return
                  }
                  const next = structuredClone(current)
                  const issue = connect(next, link)
                  if (issue) assistant.notify(issue)
                  else set(changedBy(state, next))
                }}
                wireEdit={(link) => open({ kind: 'connection', link })}
                arrange={() =>
                  edit((next) => {
                    next.positions = []
                    if (!next.connections.length) next.connectionMode = 'arrange'
                  })
                }
                undo={state.past.length ? () => history('undo') : undefined}
                redo={state.future.length ? () => history('redo') : undefined}
                play={play}
                voice={listen}
                live={live}
                transient={locked}
                emptyAdd={add}
                selected={dialog?.kind === 'card' ? dialog.person.id : undefined}
              />
            ) : (
              <div className="roster">
                <div className="roster-info">
                  {group?.org && <strong>{group.org}</strong>}
                  {group?.html && <RenderedHtml className="sky-people-prose" html={group.html} />}
                  {group?.id && (
                    <a className="sky-people-source" href={fileHref(group.id)} target="_blank" rel="noreferrer">
                      Open notebook file ↗
                    </a>
                  )}
                  {group && !!group.memberCount && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => navigate('/collections/share?group=' + encodeURIComponent(group.name))}
                    >
                      Share collections
                    </Button>
                  )}
                </div>
                <div className="roster-h">Members</div>
                {!roster.length && <p>Add your first person by voice or name.</p>}
                {roster.map((person) => {
                  const profile = index.people.find((p) => p.id === person.id)
                  const href = profile && profileHref(profile)
                  return (
                    <div key={person.id} className="row">
                      <Face p={person} />
                      <span>
                        {href ? (
                          <a
                            href={href}
                            onClick={(event) => {
                              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                              event.preventDefault()
                              navigate(href)
                            }}
                          >
                            <b>{person.name}</b>
                          </a>
                        ) : (
                          <b>{person.name}</b>
                        )}
                        <small>{person.role}</small>
                      </span>
                      <Button
                        variant="subtle"
                        size="sm"
                        disabled={locked}
                        aria-label={'View ' + person.name}
                        onClick={() => open({ kind: 'card', person })}
                      >
                        Details
                      </Button>
                    </div>
                  )
                })}
              </div>
            )}
            <GroupAssistant assistant={assistant} help={() => open({ kind: 'help' })} startVoice={listen} play={play} />
          </div>
          {(dialog || pending) && (
            <GroupDialog
              key={dialog?.kind === 'card' ? dialog.person.id : (dialog?.kind ?? pending?.question.key)}
              dialog={dialog}
              assistant={assistant}
              changed={changed}
              index={index}
              draft={current}
              suggested={suggested}
              group={group}
              edit={edit}
              open={open}
              save={save}
              discard={discard}
            />
          )}
        </div>
      </main>
    </div>
  )
}
