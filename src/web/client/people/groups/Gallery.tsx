import './Gallery.css'
import { Button } from '@mantine/core'
import { useMemo } from 'react'
import { groupKey } from '#shared/models/Group/names.ts'
import {
  groupHref,
  type GroupSummary,
  type PeopleIndex,
  type ProfileSummary,
} from '../../../../service/handler/people/types.ts'
import { CanvasIcon } from './CanvasIcon.tsx'
import { Face } from './Face.tsx'

const colors = ['blue', 'mint', 'orange', 'violet', 'red']

function Preview({ group, members }: { group: GroupSummary; members: ProfileSummary[] }) {
  const links = group.hierarchy ?? []
  const parents = new Set(links.map(([from]) => from))
  const children = new Set(links.map(([, to]) => to))
  // Draw a shared branch only when every child has exactly this set of parents.
  // Other shapes get a roster preview, without inventing connections.
  const branch =
    parents.size > 0 &&
    parents.size <= 4 &&
    children.size <= 5 &&
    links.length === parents.size * children.size &&
    members.every((p) => parents.has(p.id) !== children.has(p.id))
  const face = (p: ProfileSummary, i: number, parent = false) => (
    <span
      className="mini-face"
      key={p.id}
      style={{
        backgroundColor: 'var(--sky-workstream-' + (parent ? 'violet' : colors[i % colors.length]) + '-border)',
        color: 'var(--sky-workstream-' + (parent ? 'violet' : colors[i % colors.length]) + '-ink)',
      }}
    >
      <Face p={p} size={branch ? 39 : 51} />
    </span>
  )
  return (
    <div className="group-preview" aria-hidden="true">
      {branch ? (
        <div className="mini-tree">
          <div className="mini-row parents">
            {members.filter((p) => parents.has(p.id)).map((p, i) => face(p, i, true))}
          </div>
          <div className="mini-row children">{members.filter((p) => children.has(p.id)).map((p, i) => face(p, i))}</div>
        </div>
      ) : members.length ? (
        <div className="mini-row stack">
          {members.slice(0, 5).map((p, i) => face(p, i))}
          {members.length > 5 && <span className="more">+{members.length - 5}</span>}
        </div>
      ) : (
        <CanvasIcon n="map" s={44} />
      )}
    </div>
  )
}

export function Gallery({
  index,
  query,
  clear,
  navigate,
}: {
  index: PeopleIndex
  query: string
  clear: () => void
  navigate: (path: string) => void
}) {
  const rosters = useMemo(() => {
    const result = new Map<string, ProfileSummary[]>()
    for (const person of index.people) {
      for (const name of person.groups ?? []) {
        const key = groupKey(name)
        const members = result.get(key) ?? []
        members.push(person)
        result.set(key, members)
      }
    }
    for (const members of result.values()) members.sort((a, b) => a.name.localeCompare(b.name))
    return result
  }, [index.people])
  const needle = groupKey(query)
  const groups = index.groups
    .map((group) => ({ group, members: rosters.get(groupKey(group.name)) ?? [] }))
    .filter(
      ({ group, members }) =>
        !needle ||
        groupKey(group.name).includes(needle) ||
        (group.org && groupKey(group.org).includes(needle)) ||
        members.some((p) => [p.name, ...p.aliases].some((n) => groupKey(n).includes(needle))),
    )
  if (!groups.length)
    return (
      <div className="sky-people-empty">
        <h2>{needle ? 'No matching groups' : 'No groups yet'}</h2>
        <p>
          {needle
            ? 'Try another group, member or organization name.'
            : 'Create a group, then say or type a few names to put people on the canvas.'}
        </p>
        {needle && <Button onClick={clear}>Clear search</Button>}
      </div>
    )
  return (
    <div className="sky-group-gallery">
      {groups.map(({ group, members }) => {
        const href = groupHref(group.name)
        const names = members.slice(0, 6).map((p) => p.name.split(' ')[0])
        if (members.length > 6) names.push(members.length - 6 + ' more')
        return (
          <a
            href={href}
            key={group.name}
            aria-label={group.name}
            onClick={(e) => {
              if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
              e.preventDefault()
              navigate(href)
            }}
          >
            <Preview group={group} members={members} />
            <div className="group-summary">
              <h2>{group.name}</h2>
              <span>
                {[group.org, group.memberCount + (group.memberCount === 1 ? ' member' : ' members')]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <p>{names.length ? names.join(', ') : 'Add the first person'}</p>
              <span className="group-open">
                Open canvas <CanvasIcon n="arrow" s={17} />
              </span>
            </div>
          </a>
        )
      })}
    </div>
  )
}
