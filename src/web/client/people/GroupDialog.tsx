import { Button, Drawer, Modal, NativeSelect, Select, Textarea, TextInput } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useState, type ReactNode } from 'react'
import { CanvasRefSchema, type Connection } from '#shared/models/Canvas/mod.ts'
import { groupKey } from '#shared/models/Group/names.ts'
import { groupHref, profileHref, type GroupDetail, type PeopleIndex } from '../../../service/handler/people/types.ts'
import { useDialogTitle } from '../lib/useDialogTitle.ts'
import { LinksInput } from '../links/links.tsx'
import { CanvasIcon } from './groups/CanvasIcon.tsx'
import {
  capitalize,
  card,
  connect,
  count,
  isSelf,
  membersOf,
  missingSelf,
  newPerson,
  referenceCard,
  replaceCard,
  relationship,
  removeCard,
  type Draft,
  type EditLink,
  type Card,
} from './groups/draft.ts'
import { Face } from './groups/Face.tsx'
import type { useCanvasAssistant } from './groups/useCanvasAssistant.ts'

export type Dialog =
  | { kind: 'add' | 'node' | 'help' | 'name' | 'save' }
  | { kind: 'card'; person: Card }
  | { kind: 'connection'; link: EditLink }

export interface SaveFields {
  name: string
  org?: string
  notes: string
}

interface Props {
  dialog?: Dialog
  changed: boolean
  assistant: ReturnType<typeof useCanvasAssistant>
  index: PeopleIndex
  group: GroupDetail | null
  draft: Draft
  suggested?: string
  edit: (update: (next: Draft) => void) => void
  open: (dialog?: Dialog) => void
  save: (fields: SaveFields) => Promise<void>
  discard: () => void
}
function Row({ person, info, onClick }: { person: Card; info?: string; onClick: () => void }) {
  return (
    <button type="button" className="row" onClick={onClick}>
      <Face p={person} size={43} />
      <span>
        <b>{person.name}</b>
        <small>{info ?? person.role}</small>
      </span>
      <CanvasIcon n="right" />
    </button>
  )
}

function choices(people: Card[], choose: (person: Card) => void) {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const { name } of people) {
    if (seen.has(name)) repeated.add(name)
    seen.add(name)
  }
  return people.map((p) => (
    <Row
      key={p.id}
      person={p}
      onClick={() => choose(p)}
      info={[p.role, repeated.has(p.name) && p.id].filter(Boolean).join(' · ')}
    />
  ))
}

export function GroupDialog({
  dialog,
  changed,
  assistant,
  index,
  group,
  draft,
  suggested,
  edit,
  open,
  save,
  discard,
}: Props) {
  const { pending } = assistant
  const compact = useMediaQuery('(max-width: 1040px)')
  const kind = dialog?.kind
  const person = dialog?.kind === 'card' ? dialog.person : undefined
  const [editedName, setName] = useState<string>()
  const groupName = draft.name || suggested || ''
  const name = editedName ?? person?.name ?? (kind === 'node' ? '' : groupName)
  const [org, setOrg] = useState<string | null>(null)
  const [notes, setNotes] = useState('')
  const [query, search] = useState('')
  const [link, setLink] = useState(dialog?.kind === 'connection' ? dialog.link : undefined)
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const [changingMatch, setChangingMatch] = useState(false)
  const title = pending
    ? 'Which ' + capitalize(pending.question.key) + '?'
    : person
      ? person.name
      : kind === 'save'
        ? 'Save group'
        : kind === 'node'
          ? 'Add a card or link'
          : kind === 'add'
            ? 'Add a person'
            : kind === 'name'
              ? group
                ? 'Rename group'
                : 'Name group'
              : kind === 'help'
                ? 'Creating groups with Sky'
                : link?.original
                  ? 'Edit connection'
                  : 'New connection'
  useDialogTitle('sky · ' + title + ' · ' + (groupName || 'New group'))
  function close() {
    if (busy) return
    if (pending) assistant.cancel()
    open()
  }
  function change(fn: (next: Draft) => void) {
    edit(fn)
    close()
  }
  function buttons(label: string, disabled = false) {
    return (
      <div className="dialog-buttons">
        <Button type="button" onClick={close} disabled={busy}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" disabled={disabled} loading={busy}>
          {label}
        </Button>
      </div>
    )
  }
  const roster = membersOf(draft)
  const cards = draft.cards
  const available = (n: string) =>
    [...index.people, ...roster.filter((m) => m.create)].find((p) =>
      [p.name, ...p.aliases].some((alias) => groupKey(alias) === groupKey(n)),
    )
  const putReference = (values: string[]) => {
    const next = structuredClone(draft)
    if (person && values.length !== 1) {
      fail('Choose one link to replace this card.')
      return
    }
    for (const value of values) {
      const p = referenceCard(value)
      if (!CanvasRefSchema.safeParse(p.name).success) {
        fail('Use a name or a notebook link instead of a filename.')
        return
      }
      if (
        next.cards.some(
          (c) => c.id !== person?.id && [c.name, ...c.aliases].some((n) => groupKey(n) === groupKey(value)),
        )
      ) {
        fail('“' + value + '” is already on this canvas.')
        return
      }
      if (person) {
        const issue = replaceCard(next, person.id, p)
        if (issue) {
          fail(issue)
          return
        }
      } else next.cards.push(p)
    }
    change((d) => Object.assign(d, next))
  }
  const referenceEditor = (person?.reference || kind === 'node') && (
    <>
      {person && !index.people.some((p) => p.id === person.id) && (
        <LinksInput readOnly values={[person.name]} file={group?.id} />
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          putReference([name])
        }}
      >
        <TextInput
          data-autofocus={!person}
          label="Card name or link"
          placeholder="Product, Open role, projects/Atlas"
          maxLength={2048}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button variant="primary" type="submit" disabled={!name.trim() || name.trim() === person?.name}>
          {person ? 'Update card' : 'Add card'}
        </Button>
      </form>
      <LinksInput values={[]} onChange={putReference} file={group?.id} deferCreation />
      {error && <p role="alert">{error}</p>}
      <small>
        Cards can stand on their own or link to an existing notebook entry. Adding a card leaves group membership
        unchanged.
      </small>
    </>
  )
  let body: ReactNode
  if (pending) {
    body = (
      <>
        <p>Choose the profile you mean. No changes have been saved.</p>
        {choices(pending.question.people, (p) => assistant.choose(p.id))}
      </>
    )
  } else if (kind === 'help') {
    body = (
      <>
        <p>
          Use first names, full names or aliases. Sky checks the group and how often you interact. It asks when the
          match is unclear.
        </p>
        {[
          'Create the Atlas Leadership team. Add Maya, Theo and Priya.',
          'Theo and Priya report to Maya.',
          'Add Leo and Zoe. They report to Theo.',
          'Connect Maya and Priya with the label Co-founders.',
          'Add a card called Product.',
          'Put Leo under Product.',
          'Maya mentors Leo.',
          'Remove Leo.',
          'Undo that.',
        ].map((s) => (
          <button
            key={s}
            className="row"
            onClick={() => {
              close()
              assistant.change(s)
            }}
          >
            <span>{s}</span>
            <CanvasIcon n="right" />
          </button>
        ))}
        <p>
          Drag a card to move it. Hover over a card or focus it to reveal its arrow. Drag the arrow to another card to
          connect them, or choose a drawing tool first. Hold Shift for a line. Click a connection to label or change it.
        </p>
        <small>
          Sky draws cards while you speak. Qwen on Cerebras interprets your words as you go. OpenAI handles dictation
          and reviews the draft. These services receive the transcript and relevant names on the canvas. For ambiguous
          names, your decision model can compare the group and its roster with candidates’ roles, organizations, groups,
          tags, links to members and interaction scores. For an unnamed group, Sky uses member profiles to suggest a
          name you can edit. To suggest family connections, Sky sends the group name and counts of family roles to your
          Group connections model. Done stops listening. Save group writes the changes.
        </small>
      </>
    )
  } else if (kind === 'node') {
    body = referenceEditor
  } else if (kind === 'add') {
    const ids = new Set(roster.map((m) => m.id))
    const word = groupKey(query)
    const self = isSelf(word) && word !== 'i'
    const matches = index.people
      .filter(
        (p) =>
          !ids.has(p.id) &&
          (self
            ? p.id === index.ownerId
            : [p.name, ...p.aliases, p.title, p.current[0]?.name].some((n) => n && groupKey(n).includes(word))),
      )
      .sort((a, b) => (word && b.score - a.score) || a.name.localeCompare(b.name))
    function add(p: Card) {
      const next = structuredClone(draft)
      const ref =
        cards.find((c) => c.id === p.id) ??
        cards.find(
          (c) => c.id.startsWith('node:') && [p.name, ...p.aliases].some((n) => groupKey(n) === groupKey(c.name)),
        )
      if (ref) {
        const issue = replaceCard(next, ref.id, p)
        if (issue) {
          fail(issue)
          return
        }
      } else next.cards.push(p)
      next.recent = [p.id]
      change((d) => Object.assign(d, next))
    }
    body = (
      <>
        <TextInput
          data-autofocus
          label="Search people"
          placeholder="Name or organization"
          maxLength={300}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <div className="results">
          {choices(matches.slice(0, 80).map(card), add)}
          {matches.length > 80 && <p>Type more of the name to narrow the results.</p>}
          {!matches.length && (
            <p>
              {!word
                ? 'Type a name to add someone new.'
                : self && !index.ownerId
                  ? missingSelf
                  : self || available(query)
                    ? 'That profile is already in this group.'
                    : 'No matching profiles.'}
            </p>
          )}
          {word && !self && !available(query) && (
            <Button onClick={() => add(newPerson(query, roster))}>Add “{query.trim()}” as a new person</Button>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        <small>Sky creates new profiles only when you save the group.</small>
        <Button variant="subtle" onClick={() => open({ kind: 'node' })}>
          Add a card or link instead
        </Button>
      </>
    )
  } else if (kind === 'save' || kind === 'name') {
    const value = name.trim().replace(/\s+/g, ' ')
    const renaming = group && value !== group.name
    const duplicate = index.groups.find((g) => groupKey(g.name) === groupKey(value) && g.name !== group?.name)
    const nameOnly = kind === 'name' && !changed && !!group
    const disabled = !value || !!duplicate || (nameOnly && !renaming)
    const original = new Set(group?.members.map((m) => m.id))
    const current = new Set(roster.map((m) => m.id))
    const joined = roster.filter((m) => !original.has(m.id))
    const left = group?.members.filter((m) => !current.has(m.id)) ?? []
    body = (
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (disabled || busy) return
          if (kind === 'name' && !group) {
            change((next) => {
              next.name = value
            })
            return
          }
          setBusy(true)
          fail('')
          try {
            await save({ name: value, notes, org: org ?? undefined })
          } catch (cause) {
            fail(cause instanceof Error ? cause.message : 'The group could not be saved. Try again.')
            setBusy(false)
          }
        }}
      >
        <TextInput
          data-autofocus
          label="Group name"
          required
          maxLength={300}
          value={name}
          error={duplicate && '“' + duplicate.name + '” already exists. Choose another name.'}
          onFocus={(e) => {
            if (group && kind === 'name') e.currentTarget.select()
          }}
          onChange={(e) => {
            setName(e.target.value)
            fail('')
          }}
        />
        {group && (kind === 'name' || renaming) && (
          <small className="rename-note">
            Sky will update memberships and notebook links for “{group.name}”.{' '}
            {group.id ? 'The filename stays the same.' : 'Saving creates a group file.'}
          </small>
        )}
        {(kind === 'save' || (group && changed)) && (
          <>
            {!group && !!index.orgs.length && (
              <Select
                label="Organization (optional)"
                clearable
                searchable
                data={[...new Set(index.orgs.map((o) => o.name).filter(Boolean))].sort()}
                value={org}
                onChange={setOrg}
              />
            )}
            {!group && (
              <Textarea
                autosize
                maxLength={80000}
                minRows={2}
                label="Notes (optional)"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            )}
            <p>
              {count(roster.length)} · {draft.connections.length}{' '}
              {draft.connections.length === 1 ? 'connection' : 'connections'}
            </p>
            {draft.connectionMode === 'suggested' && !!draft.connections.length && (
              <small>Sky suggested the family connections. Check the parents and children before saving.</small>
            )}
            {(!!joined.length || !!left.length) && (
              <ul>
                {joined.map((m) => (
                  <li key={m.id}>
                    {m.create ? 'Create profile and add ' : 'Add '}
                    {m.name}
                    {!m.create && m.role ? ' · ' + m.role : ''}
                  </li>
                ))}
                {left.map((m) => (
                  <li key={m.id}>Remove {m.name} from this group</li>
                ))}
              </ul>
            )}
            <small>
              Membership changes update each person’s profile. Connections and placement are saved in the group file.
            </small>
          </>
        )}
        {error && (
          <>
            <p role="alert">{error}</p>
            <Button variant="subtle" onClick={discard}>
              Review latest group
            </Button>
          </>
        )}
        {buttons(nameOnly ? 'Rename group' : kind === 'name' && !group ? 'Apply' : 'Save group', disabled)}
      </form>
    )
  } else if (link) {
    const options = cards.map((p) => ({
      value: p.id,
      label: [p.name, p.role, cards.some((m) => m.name === p.name && p.id !== m.id) && p.id]
        .filter(Boolean)
        .join(' · '),
    }))
    const remove = (next: Draft) => {
      next.connections = next.connections.filter(
        (c) => !(c.from === link.original?.from && c.type === link.original.type && c.to === link.original.to),
      )
    }
    body = (
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const next = structuredClone(draft)
          remove(next)
          const issue = connect(next, link)
          if (issue) {
            fail(issue)
            return
          }
          change((d) => {
            d.connections = next.connections
          })
        }}
      >
        <NativeSelect
          label="From"
          data={options}
          value={link.from}
          onChange={(e) => setLink({ ...link, from: e.target.value })}
        />
        <NativeSelect
          label="Connection type"
          data={Object.entries(relationship).map(([value, label]) => ({ value, label }))}
          value={link.type}
          onChange={(e) => setLink({ ...link, type: e.target.value as Connection['type'] })}
        />
        <NativeSelect
          label="To"
          data={[{ value: '', label: 'Choose a card' }, ...options.filter((p) => p.value !== link.from)]}
          value={link.to}
          onChange={(e) => setLink({ ...link, to: e.target.value })}
        />
        <TextInput
          label="Label (optional)"
          placeholder="For example, Leads"
          maxLength={300}
          value={link.label ?? ''}
          onChange={(e) => setLink({ ...link, label: e.target.value })}
        />
        {link.type === 'hierarchy' && (
          <small>From is the parent. To is the child. A card can have several parents.</small>
        )}
        {error && <p role="alert">{error}</p>}
        {link.original && (
          <Button type="button" color="red" variant="subtle" onClick={() => change(remove)}>
            Remove connection
          </Button>
        )}
        {buttons('Apply', !link.to || link.from === link.to)}
      </form>
    )
  } else if (person) {
    const profile = index.people.find((p) => p.id === person.id)
    const alternatives = assistant.alternatives(person)
    const links = draft.connections.filter((l) => l.from === person.id || l.to === person.id)
    const groups = profile?.groups?.filter((g) => groupKey(g) !== groupKey(draft.name))
    const caption = [...new Set([person.role, profile?.current[0]?.name].filter(Boolean))].join(' · ')
    const term = groupKey(query)
    const options = term
      ? index.people
          .filter(
            (p) =>
              !cards.some((c) => c.id === p.id) &&
              [p.name, ...p.aliases, p.title, p.current[0]?.name].some((v) => v && groupKey(v).includes(term)),
          )
          .sort((a, b) => Number(groupKey(b.name) === term) - Number(groupKey(a.name) === term) || b.score - a.score)
          .slice(0, 8)
          .map(card)
      : alternatives.slice(0, 6)
    function match(pick: Card) {
      if (!person) return
      const next = structuredClone(draft)
      const issue = replaceCard(next, person.id, person.reference ? { ...pick, reference: true } : pick)
      if (issue) fail(issue)
      else change((d) => Object.assign(d, next))
    }
    const matching = (person.create || changingMatch) && (
      <section className="match-section">
        <TextInput
          label={person.create ? 'Use an existing profile' : 'Change match'}
          placeholder="Search people"
          value={query}
          onChange={(e) => search(e.target.value)}
          autoFocus={changingMatch}
        />
        {choices(options, match)}
        {term && !options.length && <small>No other profiles match “{query}”.</small>}
      </section>
    )
    const content = (
      <div className="detail-panel">
        <header className="detail-header">
          <Face p={person} size={54} />
          <div>
            <h2>{person.name}</h2>
            <small>{caption || (person.reference ? 'Canvas link' : draft.name || 'Group member')}</small>
          </div>
          <button
            type="button"
            className="panel-close"
            aria-label="Close details"
            title="Close details"
            onClick={close}
          >
            <CanvasIcon n="close" s={20} />
          </button>
        </header>
        {profile && (
          <div className="detail-actions">
            <Button
              component="a"
              variant="secondary"
              size="sm"
              href={profileHref(profile)}
              target="_blank"
              rel="noreferrer"
            >
              Open profile <CanvasIcon n="diagonal" s={14} />
            </Button>
            <Button
              size="sm"
              variant="subtle"
              aria-expanded={changingMatch}
              onClick={() => {
                search('')
                setChangingMatch(!changingMatch)
              }}
            >
              {changingMatch ? 'Cancel' : 'Change match'}
            </Button>
          </div>
        )}
        {person.create && (
          <form
            className="rename-person"
            onSubmit={(e) => {
              e.preventDefault()
              const existing = available(name)
              if (existing && existing.id !== person.id) {
                search(name.trim())
                fail('This name is already in People. Select the matching profile below.')
                return
              }
              change((next) => {
                next.cards.find((p) => p.id === person.id)!.name = name.trim()
              })
            }}
          >
            <TextInput
              label="Person name"
              maxLength={300}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                fail('')
              }}
            />
            <Button variant="secondary" size="sm" type="submit" disabled={!name.trim() || name.trim() === person.name}>
              Rename
            </Button>
          </form>
        )}
        {matching}
        {!profile && referenceEditor}
        {person.reference && !person.name.includes('/') && person.name.length <= 300 && (
          <Button
            variant="secondary"
            onClick={() => {
              const matches = profile
                ? [profile]
                : index.people.filter((p) => [p.name, ...p.aliases].some((n) => groupKey(n) === groupKey(person.name)))
              if (matches.length > 1) {
                fail('Choose a unique profile alias as the card name first.')
                return
              }
              const next = structuredClone(draft)
              const issue = replaceCard(next, person.id, matches[0] ? card(matches[0]) : newPerson(person.name, cards))
              if (issue) fail(issue)
              else change((d) => Object.assign(d, next))
            }}
          >
            {available(person.name) ? 'Add to group' : 'Create person and add to group'}
          </Button>
        )}
        {(profile || person.create) && error && <p role="alert">{error}</p>}
        <section className="details-connections">
          <div className="details-heading">
            <h3>Connections</h3>
            {cards.length > 1 && (
              <Button
                size="xs"
                variant="subtle"
                aria-label="Add connection"
                onClick={() => open({ kind: 'connection', link: { from: person.id, type: 'association', to: '' } })}
              >
                <CanvasIcon n="plus" s={16} /> Add
              </Button>
            )}
          </div>
          {links.map((c) => {
            const outgoing = c.from === person.id
            const other = cards.find((p) => p.id === (outgoing ? c.to : c.from))!
            const label =
              c.type === 'association'
                ? c.label || 'Line'
                : c.type === 'hierarchy' && !c.label
                  ? outgoing
                    ? 'Parent of'
                    : 'Child of'
                  : c.type === 'hierarchy' && c.label === 'Manages'
                    ? outgoing
                      ? 'Manages'
                      : 'Reports to'
                    : c.type === 'directional' && !c.label
                      ? outgoing
                        ? 'Outgoing arrow'
                        : 'Incoming arrow'
                      : (outgoing ? '→ ' : '← ') + (c.label || relationship[c.type])
            return (
              <Row
                key={JSON.stringify(c)}
                person={other}
                info={label}
                onClick={() => open({ kind: 'connection', link: { ...c, original: c } })}
              />
            )
          })}
          {!links.length && (
            <p>
              {cards.length > 1
                ? 'Drag the arrow on a card to another person, or choose Add.'
                : 'Add another card to create a connection.'}
            </p>
          )}
        </section>
        {!!groups?.length && (
          <section className="details-groups">
            <h3>Other Groups</h3>
            <div>
              {groups.map((g) => (
                <a key={g} href={groupHref(g)} target="_blank" rel="noreferrer">
                  {g}
                </a>
              ))}
            </div>
          </section>
        )}
        <div className="detail-foot">
          <Button size="sm" variant="subtle" color="red" onClick={() => change((next) => removeCard(next, person.id))}>
            {person.reference ? 'Remove from canvas' : 'Remove from group'}
          </Button>
        </div>
      </div>
    )
    return compact ? (
      <Drawer
        opened
        onClose={close}
        position="bottom"
        size="auto"
        withCloseButton={false}
        aria-label={person.name}
        padding={0}
      >
        <div className="sky-group-editor">{content}</div>
      </Drawer>
    ) : (
      <aside className="person-inspector" role="dialog" aria-label={person.name}>
        {content}
      </aside>
    )
  }
  return (
    <Modal opened centered onClose={close} title={title} size="md">
      <div className="sky-group-editor">
        <div className="dialog-content">{body}</div>
      </div>
    </Modal>
  )
}
