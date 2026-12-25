import { ActionIcon, Button, SegmentedControl, Select, TextInput } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { Fragment, useEffect, useMemo, useState } from 'react'
import type { WorkstreamColor } from '#lib/workstreams/colors.ts'
import { defaultWorkstreamPosition } from '#lib/workstreams/layout.ts'
import type {
  Workstream,
  WorkstreamDeletionReceipt,
  WorkstreamRecord,
  WorkstreamReport,
} from '#lib/workstreams/types.ts'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import type { Point } from '../lib/canvas/camera.ts'
import { startDraft, type ProjectDraft } from './captureWizard.ts'
import { DeletedWorkDialog, type DeletedWorkView } from './DeletedWorkDialog.tsx'
import { laneOrderChanges } from './order.ts'
import { statusGroup } from './projectStatus.ts'
import { ProjectStatusDialog, type StatusTarget } from './ProjectStatusDialog.tsx'
import { proposalRelationship, relationshipChanges } from './relationshipModel.ts'
import { workstreamRequest } from './request.ts'
import { projectDraftHref, projectRoutes } from './routes.ts'
import { timelineSpan } from './timelineSpan.ts'
import { useHiddenWorkstreamDeletions } from './useHiddenWorkstreamDeletions.ts'
import { useWorkstreams } from './useWorkstreams.ts'
import { WorkstreamCapture } from './WorkstreamCapture.tsx'
import { WorkstreamDetail } from './WorkstreamDetail.tsx'
import { WorkstreamRelationshipEditor, type RelationshipEditorTarget } from './WorkstreamRelationshipEditor.tsx'
import { WorkstreamsBrowse } from './WorkstreamsBrowse.tsx'
import {
  WorkstreamsCanvas,
  type CanvasRelationship,
  type CanvasWorkstream,
  type WorkstreamView,
} from './WorkstreamsCanvas.tsx'
import { WorkstreamsMenu, type WorkstreamMenuTarget } from './WorkstreamsMenu.tsx'
import './WorkstreamsMain.css'

function initialView(): WorkstreamView {
  try {
    return localStorage.getItem('sky-workstreams-view') === 'timeline' ? 'timeline' : 'map'
  } catch {
    return 'map'
  }
}

export function WorkstreamsMain({
  projectName,
  navigate,
  draftId,
  draftParent,
}: {
  projectName: string | null
  draftId?: string
  draftParent?: string
  navigate: (path: string, replace?: boolean) => void
}) {
  const {
    report,
    routes,
    runs,
    communications,
    error,
    notice,
    busy,
    setError,
    setNotice,
    refresh,
    act,
    replaceReport,
  } = useWorkstreams(projectName)
  const id = projectName && routes.idFor(projectName)
  const selectProject = (key: string, activityId?: string) => navigate(routes.href(key, activityId))
  const savedHref = (item: WorkstreamRecord) =>
    projectRoutes([...(report?.items ?? []).filter((other) => other.id !== item.id), item], report?.deleted).href(
      item.id,
    )
  // A blank sub-project takes its parent from the URL only when the draft first mounts.
  const creating = !!draftId && (!draftParent || !!report)
  const parentId = draftParent && routes.idFor(draftParent)
  const openDraft = (key: string, parent?: string) => navigate(projectDraftHref(key, parent && routes.nameFor(parent)))
  const [opening, setOpening] = useState<{ draft: ProjectDraft; from: string | null }>()
  const fresh = opening?.draft.requestId === draftId ? opening : undefined
  const returnProject = fresh?.from ?? parentId
  // A history visit must read saved edits, never replay the original request from the canvas.
  useEffect(() => {
    if (opening && !fresh) setOpening(undefined)
  }, [opening, fresh])
  const [view, setView] = useState<WorkstreamView>(initialView)
  const switchView = (next: WorkstreamView) => {
    setView(next)
    try {
      localStorage.setItem('sky-workstreams-view', next)
    } catch {
      /* Optional preference. */
    }
    if (id) navigate('/projects')
  }
  const [filter, setFilter] = useState('active')
  const [person, setPerson] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [menu, setMenu] = useState<{ target: WorkstreamMenuTarget; item: WorkstreamRecord } | null>(null)
  const [statusTarget, setStatusTarget] = useState<StatusTarget | null>(null)
  const [relationshipEditor, setRelationshipEditor] = useState<RelationshipEditorTarget | null>(null)
  const [latestDeletionId, setLatestDeletionId] = useState<string | null>(null)
  const [deletedView, setDeletedView] = useState<DeletedWorkView>(null)
  const { hidden: hiddenDeletions, hide: hideDeletions } = useHiddenWorkstreamDeletions()
  const deleted = report?.deleted ?? []
  const visibleDeletions = deleted.filter((receipt) => hiddenDeletions[receipt.id] !== receipt.revision)
  const primaryDeletion = visibleDeletions.find((receipt) => receipt.id === latestDeletionId) ?? visibleDeletions[0]
  const selected = report?.items.find((item) => item.id === id)
  useEffect(() => {
    if (selected && projectName !== routes.nameFor(selected.id))
      navigate(routes.href(selected.id) + window.location.search + window.location.hash, true)
  }, [selected, projectName, routes, navigate])
  // Keep the canvas mounted so its camera survives a visit to a project.
  const sheet = useMediaQuery('(max-width: 900px)', false, { getInitialValueInEffect: false })
  const selectedTitle = selected?.title
  useEffect(() => {
    if (creating) return
    const title = statusTarget
      ? statusTarget.multiple
        ? 'Close projects'
        : statusTarget.items[0].title
      : (selectedTitle ?? 'Projects')
    document.title = `sky · ${title}`
  }, [selectedTitle, creating, statusTarget])
  const openMenu = (target: WorkstreamMenuTarget) => {
    const item = report?.items.find((candidate) => candidate.id === target.workstreamId)
    if (!busy && item) setMenu({ target, item })
  }
  const deleteWorkstream = (workstreamId: string) => {
    const item = menu?.item
    if (!item || item.id !== workstreamId) return
    setMenu(null)
    void act(async () => {
      await workstreamRequest<WorkstreamDeletionReceipt>(`/${encodeURIComponent(item.id)}/delete`, 'POST', {
        revision: item.revision,
      })
      setLatestDeletionId(item.id)
      if (id === item.id) navigate('/projects')
    })
  }
  const restoreWorkstream = (receipt: WorkstreamDeletionReceipt) =>
    void act(async () => {
      const restored = await workstreamRequest<WorkstreamRecord>(`/${encodeURIComponent(receipt.id)}/restore`, 'POST', {
        revision: receipt.revision,
      })
      setSearch('')
      setPerson(null)
      setFilter('all')
      setDeletedView(null)
      navigate(savedHref(restored))
      setNotice(`Restored “${restored.title}”. Ongoing Sky help is off.`)
    })
  const purgeWorkstream = (receipt: WorkstreamDeletionReceipt) =>
    void act(async () => {
      await workstreamRequest(`/${encodeURIComponent(receipt.id)}/purge`, 'POST', { revision: receipt.revision })
      setDeletedView(null)
      if (id === receipt.id) navigate('/projects')
    })
  const patch = (item: WorkstreamRecord, changes: Partial<Workstream>) => {
    const fields: Record<string, unknown> = { ...changes }
    for (const key of ['start', 'due', 'parentId'] as const)
      if (key in changes && changes[key] === undefined) fields[key] = null
    return workstreamRequest<WorkstreamRecord>(`/${item.id}`, 'PUT', { revision: item.revision, patch: fields })
  }
  const relate = (fromId: string, toId?: string) => {
    const source = report?.items.find((work) => work.id === fromId)
    if (!source || busy) return
    setError('')
    setMenu(null)
    setRelationshipEditor({ source, toId })
  }
  const reviewRelationship = (fromId: string, proposalId: string) => {
    const source = report?.items.find((work) => work.id === fromId)
    const proposal = source?.proposals.find((value) => value.id === proposalId)
    if (!source || !proposal || busy) return
    setError('')
    setRelationshipEditor({
      source,
      proposal,
      toId: proposal.targetId,
      relationship: proposalRelationship(source, proposal) ?? undefined,
    })
  }
  const inspectRelationship = (relationship: CanvasRelationship) => {
    if (relationship.proposalId) return reviewRelationship(relationship.fromId, relationship.proposalId)
    const source = report?.items.find((work) => work.id === relationship.fromId)
    if (!source || busy) return
    setError('')
    setRelationshipEditor({ source, relationship })
  }
  const saveRelationship = (relationship: CanvasRelationship | null) =>
    void act(async () => {
      if (!relationshipEditor) return
      const { source, proposal, relationship: previous } = relationshipEditor
      if (proposal && relationship)
        await workstreamRequest(`/${source.id}/proposals/${proposal.id}/accept`, 'POST', {
          revision: source.revision,
          relation: {
            kind: relationship.kind === 'parent' ? 'part-of' : relationship.kind,
            targetId: relationship.toId,
            reason: relationship.kind === 'prerequisite' ? proposal.reason : relationship.reason,
            activityId: relationship.activityId,
            requiredActivityId: relationship.requiredActivityId,
            requiredResult: relationship.kind === 'prerequisite' ? relationship.reason : undefined,
          },
        })
      else await patch(source, relationshipChanges(source, relationship, previous))
      setRelationshipEditor(null)
      setNotice(relationship ? 'Relationship saved.' : 'Relationship removed.')
    })
  const move = (workstreamId: string, point: Point) =>
    act(async () => {
      await workstreamRequest('/layout', 'PUT', {
        id: workstreamId,
        ...point,
        order: report?.layout[workstreamId]?.order,
      })
    })
  const schedule = (workstreamId: string, activityId: string, days: number) => {
    if (!days) return
    const item = report?.items.find((candidate) => candidate.id === workstreamId)
    if (!item) return
    return act(async () => {
      await patch(item, {
        activities: item.activities.map((activity) =>
          activity.id !== activityId
            ? activity
            : {
                ...activity,
                ...(activity.start ? { start: PlainDate.from(activity.start).addDays(days).ymd } : {}),
                ...(activity.end ? { end: PlainDate.from(activity.end).addDays(days).ymd } : {}),
                ...(activity.due ? { due: PlainDate.from(activity.due).addDays(days).ymd } : {}),
              },
        ),
      })
      setNotice('Planned dates updated.')
    })
  }
  const createdOrder = useMemo(
    () => [...(report?.items ?? [])].sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id)),
    [report],
  )
  const ranks = Object.fromEntries(
    createdOrder.map((item, index) => [item.id, report?.layout[item.id]?.order ?? index]),
  )
  const ordered = [...createdOrder].sort(
    (a, b) => ranks[a.id]! - ranks[b.id]! || a.created.localeCompare(b.created) || a.id.localeCompare(b.id),
  )
  const defaultPositions = new Map(createdOrder.map((item, index) => [item.id, defaultWorkstreamPosition(index)]))
  const changeColor = (workstreamId: string, color: WorkstreamColor) =>
    void act(async () => {
      const saved = report?.layout[workstreamId]
      const position = saved ?? defaultPositions.get(workstreamId)
      if (!position) return
      await workstreamRequest('/layout', 'PUT', {
        id: workstreamId,
        color,
        ...(!saved ? { x: position.x, y: position.y } : {}),
      })
    })
  const reorder = (workstreamId: string, beforeId: string | null) => {
    const changes = laneOrderChanges(
      ordered.map((item) => item.id),
      workstreamId,
      beforeId,
      ranks,
    )
    if (!Object.keys(changes).length) return
    return act(async () => {
      for (const [id, order] of Object.entries(changes)) {
        const position = report?.layout[id] ?? defaultPositions.get(id)!
        await workstreamRequest('/layout', 'PUT', { id, x: position.x, y: position.y, order })
      }
      setNotice('Timeline order updated.')
    })
  }
  const visible = useMemo(
    () =>
      ordered.filter(
        (item) =>
          (filter === 'all' || statusGroup(item.state) === filter) &&
          (!person || item.stakeholders.some((stakeholder) => stakeholder.name === person)) &&
          (!search || `${item.title} ${item.outcome}`.toLowerCase().includes(search.toLowerCase())),
      ),
    [ordered, filter, person, search],
  )
  const closable = visible.filter((item) => statusGroup(item.state) !== 'closed')
  const canvasItems: CanvasWorkstream[] = visible.map((item) => {
    const needsDecision = item.activities.some(
      (activity) =>
        activity.kind === 'decision' &&
        activity.state !== 'done' &&
        activity.state !== 'canceled' &&
        (item.sky.decisionPolicies[activity.id]?.mode !== 'delegate' ||
          activity.decisionAnalysis?.outcome === 'escalated'),
    )
    return {
      id: item.id,
      title: item.title,
      outcome: item.outcome,
      status: item.state,
      assistance: item.sky.mode,
      needsAttention: statusGroup(item.state) === 'active' && (needsDecision || !!item.sky.error),
      attention: needsDecision
        ? 'A decision needs you'
        : item.sky.error
          ? 'Sky needs attention'
          : item.proposals.some((proposal) => proposal.kind === 'relation')
            ? 'Sky suggests a relationship'
            : '',
      position: report?.layout[item.id] ?? defaultPositions.get(item.id),
      color: report?.layout[item.id]?.color ?? 'blue',
      parentId: item.parentId,
      relations: item.relations,
      span: view === 'timeline' ? timelineSpan(item) : undefined,
      activities: item.activities
        .filter((activity) => activity.state !== 'canceled' && !activity.subworkstreamId)
        .map((activity) => ({
          id: activity.id,
          title: activity.title,
          kind: activity.kind === 'decision' ? 'decision' : 'action',
          status: activity.state,
          start: activity.start ?? activity.due,
          end: activity.end ?? activity.due,
          requires: activity.requires,
        })),
    }
  })
  const people = [
    ...new Set(report?.items.flatMap((item) => item.stakeholders.map((stakeholder) => stakeholder.name)) ?? []),
  ]
  const start = (parent?: string, intent = '') => {
    const draft = startDraft(intent, parent)
    setOpening({ draft, from: id })
    openDraft(draft.requestId, parent)
  }
  const deletionNotice = (receipt: WorkstreamDeletionReceipt) => (
    <div className="sky-workstreams-notice sky-workstreams-delete-notice" role="status" key={receipt.revision}>
      <span>
        {receipt.purging ? 'Finish deleting' : 'Deleted'} “{receipt.title}”.
      </span>
      <Button
        size="sm"
        variant="primary-quiet"
        disabled={busy || receipt.purging}
        aria-label={`Undo delete ${receipt.title}`}
        onClick={() => restoreWorkstream(receipt)}
      >
        Undo
      </Button>
      <Button
        size="sm"
        variant="danger-quiet"
        disabled={busy}
        aria-label={`Delete permanently ${receipt.title}`}
        onClick={() => {
          setError('')
          setDeletedView(receipt)
        }}
      >
        Delete permanently…
      </Button>
      <Button size="sm" disabled={busy} aria-label="Hide deletion notices" onClick={() => hideDeletions(deleted)}>
        Hide
      </Button>
    </div>
  )

  // Keep notices with the open project.
  const inDialog = !!selected
  const messages = (error || notice) && (
    <>
      {error && (
        <div className="sky-workstreams-alert sky-workstreams-operation-error" role="alert">
          <span>{error}</span>
          <ActionIcon aria-label="Dismiss error" onClick={() => setError('')}>
            ×
          </ActionIcon>
        </div>
      )}
      {notice && (
        <div className="sky-workstreams-notice sky-workstreams-notice-dismissable" role="status">
          <span>{notice}</span>
          <ActionIcon aria-label="Dismiss notice" onClick={() => setNotice('')}>
            ×
          </ActionIcon>
        </div>
      )}
    </>
  )

  return (
    <>
      <main
        className="sky-main sky-workstreams"
        data-detail-open={!!selected}
        hidden={creating}
        inert={creating}
        style={creating ? { display: 'none' } : undefined}
      >
        <header className="sky-workstreams-header">
          <div>
            <h1>Projects</h1>
            <span className="sky-workstreams-subtitle">See the whole picture. Move the work forward.</span>
          </div>
          <SegmentedControl
            value={view}
            onChange={(value) => switchView(value as WorkstreamView)}
            data={[
              { value: 'map', label: 'Map' },
              { value: 'timeline', label: 'Timeline' },
            ]}
          />
          {deleted.length > 0 && (
            <Button
              size="sm"
              aria-label="View deleted work"
              onClick={() => {
                setError('')
                setDeletedView('list')
              }}
            >
              Deleted Work ({deleted.length})
            </Button>
          )}
          <Button variant="primary" onClick={() => start()}>
            ＋ New project
          </Button>
        </header>
        {(report?.items.length ?? 0) > 0 && (
          <div className="sky-workstreams-toolbar">
            <TextInput
              aria-label="Find a project"
              placeholder="Find a project"
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value)}
              size="sm"
            />
            <Select
              aria-label="Project status filter"
              value={filter}
              onChange={(value) => setFilter(value ?? 'active')}
              data={[
                { value: 'active', label: 'Active work' },
                { value: 'paused', label: 'Paused' },
                { value: 'closed', label: 'Closed' },
                { value: 'all', label: 'All work' },
              ]}
              size="sm"
            />
            {people.length > 0 && (
              <Select
                aria-label="Filter by stakeholder"
                placeholder="Everyone"
                clearable
                value={person}
                onChange={setPerson}
                data={people}
                size="sm"
              />
            )}
            <span className="sky-workstreams-count">
              {visible.length} project{visible.length === 1 ? '' : 's'}
            </span>
            <WorkstreamsBrowse items={visible} onSelect={selectProject} onMenu={openMenu} busy={busy} />
            {closable.length > 1 && (
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => setStatusTarget({ action: 'close', items: closable, multiple: true })}
              >
                Close projects…
              </Button>
            )}
          </div>
        )}
        {!inDialog && messages}
        {primaryDeletion && deletionNotice(primaryDeletion)}
        {!!report?.errors.length && (
          <details className="sky-workstreams-alert">
            <summary>
              {report.errors.length} project file{report.errors.length === 1 ? '' : 's'} could not be read
            </summary>
            {report.errors.map((problem) => (
              <p key={problem.path}>
                {problem.path}: {problem.message}
              </p>
            ))}
          </details>
        )}
        <div className="sky-workstreams-body">
          {!report ? (
            <div className="sky-workstreams-loading">Loading your projects…</div>
          ) : (
            <WorkstreamsCanvas
              items={canvasItems}
              statusFilter={filter}
              view={view}
              selected={relationshipEditor?.source.id ?? id}
              holdCamera={!!relationshipEditor}
              today={report.today}
              onSelect={selectProject}
              onMenu={openMenu}
              onRelate={relate}
              onInspectRelationship={inspectRelationship}
              relationshipPreviews={(report?.items ?? []).flatMap((work) =>
                work.proposals.flatMap((proposal) => {
                  const relationship = proposalRelationship(work, proposal)
                  return relationship &&
                    (relationship.fromId === (relationshipEditor?.source.id ?? id) || relationship.toId === id)
                    ? [relationship]
                    : []
                }),
              )}
              onMove={move}
              onSchedule={schedule}
              onReorder={reorder}
              onAdd={(intent) => start(undefined, intent)}
              hasWorkstreams={report.items.length > 0}
              onClearFilters={() => {
                setSearch('')
                setPerson(null)
                setFilter('all')
              }}
              disabled={busy}
            />
          )}
          {selected && !creating && (
            <Fragment key={selected.id}>
              <WorkstreamDetail
                item={selected}
                all={report?.items ?? []}
                runs={runs}
                communications={communications}
                busy={busy}
                act={act}
                patch={patch}
                onClose={() => navigate('/projects')}
                onReopen={() => setStatusTarget({ action: 'reopen', items: [selected] })}
                onSelect={selectProject}
                onSubstream={() => start(selected.id)}
                onNew={() => start()}
                onView={switchView}
                onMenu={openMenu}
                onRelate={relate}
                onReviewRelationship={reviewRelationship}
                onInspectRelationship={inspectRelationship}
                navigate={navigate}
                notice={setNotice}
                dialog={!sheet}
                banner={inDialog ? messages : undefined}
              />
            </Fragment>
          )}
          {id && report && !selected && (
            <aside className="sky-workstream-detail">
              <Button onClick={() => navigate('/projects')}>‹ All projects</Button>
              <p>This project is unavailable.</p>
            </aside>
          )}
        </div>
        <WorkstreamsMenu
          target={menu?.target ?? null}
          onClose={() => setMenu(null)}
          onOpen={(workstreamId) => {
            setMenu(null)
            selectProject(workstreamId)
          }}
          onDelete={deleteWorkstream}
          state={menu?.item.state}
          onStatus={(action) => {
            if (menu) setStatusTarget({ action, items: [menu.item] })
          }}
          onRelate={relate}
          color={menu ? report?.layout[menu.target.workstreamId]?.color : undefined}
          onColor={changeColor}
          canDelete={!menu?.item.project}
          busy={busy}
        />
        {statusTarget && (
          <ProjectStatusDialog
            target={statusTarget}
            current={report?.items ?? []}
            projectHref={routes.href}
            act={act}
            busy={busy}
            onClose={() => setStatusTarget(null)}
            onChanged={(changed, message) => {
              replaceReport(
                (report) =>
                  report && {
                    ...report,
                    items: report.items.map((item) => changed.find((result) => result.id === item.id) ?? item),
                  },
              )
              setNotice(message)
            }}
          />
        )}
        <DeletedWorkDialog
          view={deletedView}
          receipts={deleted}
          busy={busy}
          error={error}
          onView={setDeletedView}
          onRestore={restoreWorkstream}
          onPurge={purgeWorkstream}
        />
        {relationshipEditor && (
          <WorkstreamRelationshipEditor
            target={relationshipEditor}
            all={report?.items ?? []}
            busy={busy}
            error={error}
            onClose={() => setRelationshipEditor(null)}
            onSave={saveRelationship}
            onRemove={() => saveRelationship(null)}
            onOpen={(workstreamId) => {
              setRelationshipEditor(null)
              selectProject(workstreamId)
            }}
          />
        )}
      </main>
      {creating && (
        <WorkstreamCapture
          key={draftId}
          draftId={draftId}
          fresh={fresh?.draft}
          parentId={parentId}
          resume={openDraft}
          openProject={(key) => navigate(routes.href(key), true)}
          busy={busy}
          onClose={() => navigate(returnProject ? routes.href(returnProject) : '/projects', true)}
          onCreate={async (input) => {
            const { position, collectionIssue, ...item } = await workstreamRequest<
              WorkstreamRecord & { position?: WorkstreamReport['layout'][string]; collectionIssue?: string }
            >('/create', 'POST', input)
            // Publish the durable result before navigation or any longer Sky run.
            // A status read started before creation must not hide it again.
            replaceReport((current) => {
              if (!current) return current
              const layout = { ...current.layout }
              if (position) {
                // Match the server's saved legacy positions before insertion changes any fallback indexes.
                const peers = [...current.items].sort(
                  (a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id),
                )
                peers.forEach((peer, index) => {
                  layout[peer.id] ??= defaultWorkstreamPosition(index)
                })
                layout[item.id] = position
              }
              return {
                ...current,
                items: [...current.items.filter((existing) => existing.id !== item.id), item],
                layout,
              }
            })
            setSearch('')
            setPerson(null)
            setFilter('active')
            navigate(savedHref(item), true)
            if (collectionIssue) setError(collectionIssue)
            else if (item.sky.mode !== 'off') {
              setNotice('Sky is starting with the context you shared.')
              void workstreamRequest(`/${item.id}/run`, 'POST', {})
                .then(() => refresh())
                .catch((problem: Error) => setError(problem.message))
                .finally(() =>
                  setNotice((current) => (current === 'Sky is starting with the context you shared.' ? '' : current)),
                )
            }
          }}
        />
      )}
    </>
  )
}
