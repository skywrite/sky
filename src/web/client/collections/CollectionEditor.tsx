import { ActionIcon, Button, Checkbox, Modal, Textarea, TextInput } from '@mantine/core'
import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from 'react'
import {
  blank,
  count,
  fields,
  ruleLabel,
  type Field,
  type Expansion,
  type Filter,
  type Rule,
  type QueryPlan,
  type Summary,
} from '../../../service/handler/collections/types.ts'
import { SEARCH_KINDS, type SearchKind } from '../../../service/handler/search/types.ts'
import { errorText, filterOf, request } from './api.ts'
import { DocumentRows } from './DocumentRows.tsx'
import { FilterIcon } from './FilterIcon.tsx'
import { IncludedCollections } from './IncludedCollections.tsx'
import { QueryDetails } from './QueryDetails.tsx'
import { useCollectionQuery } from './useCollectionQuery.ts'
import { useMatches } from './useMatches.ts'

function ManualPicker({ filter, apply, close }: { filter: Filter; apply: (ids: string[]) => void; close: () => void }) {
  const [q, type] = useState('')
  const [ids, set] = useState(filter.include)
  const { data, issue, more } = useMatches(blank, q, undefined, true)
  return (
    <Modal centered opened onClose={close} title="Add documents" size={680}>
      <div className="skc-dialog">
        <TextInput
          size="md"
          data-autofocus
          aria-label="Find documents"
          placeholder="Find documents…"
          value={q}
          onChange={(e) => type(e.target.value)}
        />
        <p>These documents stay in the collection even when the filters change.</p>
        <div className="skc-picks">
          {issue ? (
            <p role="alert">{issue}</p>
          ) : data ? (
            <>
              <DocumentRows
                rows={data.rows}
                term={q}
                checked={(id) => ids.includes(id)}
                toggle={(id) => set(ids.includes(id) ? ids.filter((v) => v !== id) : [...ids, id])}
              />
              {!data.rows.length && <p>No documents found. Try another search.</p>}
              {data.total > data.rows.length && <Button onClick={more}>Show more</Button>}
            </>
          ) : (
            <p>Searching…</p>
          )}
        </div>
        <div className="sky-dialog-actions">
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={() => apply(ids)}>
            {ids.length ? 'Include ' + count(ids.length) : 'Done'}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

const followUpSeparator = ' · Follow-up: '
const categories: Field[] = ['series', 'tag', 'kind', 'project', 'date']
export function CollectionEditor({
  collection,
  params,
  back,
  done,
  origin,
  project,
}: {
  collection?: Summary
  params?: URLSearchParams
  back: () => void
  done: (id: string) => void
  origin?: string
  project?: string
}) {
  const kind = params?.get('kind') as SearchKind
  const [base, set] = useState<Filter>(() => {
    const initial: Filter = collection
      ? filterOf(collection)
      : {
          ...blank,
          rules:
            params?.get('kind') === 'more' ? [['kind', 'more']] : SEARCH_KINDS.includes(kind) ? [['kind', kind]] : [],
        }
    if (!collection)
      for (const field of ['tag', 'project', 'series'] as const) {
        const label = params?.get(field)
        if (label) initial.rules.push([field, label])
      }
    const add = params?.get('include'),
      remove = params?.get('exclude')
    if (add)
      return {
        ...initial,
        include: [...new Set([...initial.include, add])],
        exclude: initial.exclude.filter((id) => id !== add),
      }
    if (remove)
      return {
        ...initial,
        exclude: [...new Set([...initial.exclude, remove])],
        include: initial.include.filter((id) => id !== remove),
      }
    return initial
  })
  const [turn, follow] = useState('')
  const [conversation, converse] = useState<{ text: string; previous?: QueryPlan }[]>([])
  const [expansion, confirm] = useState<Expansion>()
  const [direct, exact] = useState(false)
  const [value, type] = useState(params?.get('q') ?? params?.get('describe') ?? '')
  const [interpret, allowAI] = useState(!!params?.get('describe'))
  const [commit, commitWhenReady] = useState(false)
  const [browse, show] = useState(false)
  const [field, pick] = useState<Field>()
  const [find, refine] = useState('')
  const [end, through] = useState('')
  const [active, select] = useState(-1)
  const [hints, suggest] = useState(true)
  const [manual, add] = useState(false)
  const [saving, save] = useState(false)
  const [name, rename] = useState(collection?.name ?? '')
  const [description, describe] = useState(collection?.description ?? '')
  const [issue, fail] = useState('')
  const [busy, wait] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    input.current?.focus({ preventScroll: true })
  }, [])
  const term = [value.trim(), ...conversation.map((turn) => turn.text)].filter(Boolean).join(followUpSeparator)
  const query = useCollectionQuery(interpret ? term : '')
  const inferred = query.plan
  const unresolved = !!conversation.length && !inferred
  const prior = unresolved ? conversation.at(-1)?.previous : undefined
  const join = base.join
  const rules: Rule[] = term ? [...base.rules, inferred?.rule ?? ['text', term]] : base.rules
  const preview = inferred ? { ...base, rules } : prior ? { ...base, rules: [...base.rules, prior.rule] } : base
  const {
    data,
    issue: problem,
    retry,
    more,
  } = useMatches(preview, inferred || unresolved ? '' : term, field, false, undefined, project)
  const options = data?.options ?? []
  const visible = !inferred && !unresolved && !browse && !!term && hints && options.length > 0
  const update = (v: string) => {
    type(v)
    converse([])
    follow('')
    allowAI(!!v && !direct)
    commitWhenReady(false)
    select(-1)
    suggest(true)
  }
  const chooseField = (next?: Field) => {
    pick(next)
    refine('')
    through('')
  }
  function focus() {
    input.current?.focus()
  }
  function close() {
    show(false)
    chooseField()
    focus()
  }
  function accept(next: Rule[]) {
    set({ ...base, rules: next, join: next.length ? join : 'all' })
    update('')
    close()
  }
  const finish = useEffectEvent(() => accept(rules))
  useEffect(() => {
    if (commit && !unresolved && !query.pending && !query.failed) finish()
  }, [commit, query.pending, query.failed, unresolved])
  function literal() {
    allowAI(false)
    converse([])
    commitWhenReady(false)
    focus()
  }
  function drop(i: number) {
    set({ ...base, rules: base.rules.filter((_, j) => i !== j) })
    select(-1)
    focus()
  }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      if (browse) close()
      else if (inferred || query.pending) literal()
      else if (visible) suggest(false)
      else update('')
      select(-1)
    }
    if (e.key === 'Backspace' && !value && base.rules.length) {
      e.preventDefault()
      drop(base.rules.length - 1)
    }
    if (visible && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      literal()
      select(e.key === 'ArrowDown' ? (active + 1) % options.length : active <= 0 ? options.length - 1 : active - 1)
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (!term || unresolved) return
      const selected = visible && options[active]
      if (!selected && query.pending) commitWhenReady(true)
      else accept(selected ? selected.rules : rules)
    }
  }
  function toggle(id: string) {
    const included = base.include.includes(id)
    const excluded = base.exclude.includes(id)
    set({
      ...base,
      include: base.include.filter((v) => v !== id),
      exclude: excluded
        ? base.exclude.filter((v) => v !== id)
        : included && !rules.length && !base.children?.length
          ? base.exclude
          : [...base.exclude, id],
    })
  }
  async function submit() {
    if (busy || unresolved || !name.trim()) return
    wait(true)
    fail('')
    try {
      const input = {
        ...base,
        rules,
        join,
        name,
        description,
        id: collection?.id,
        revision: collection?.revision,
      }
      if (collection && !expansion) {
        const impact = await request<Expansion>('impact', input)
        if (impact.grants.length) {
          confirm(impact)
          return
        }
      }
      const { id } = await request<{ id: string }>('save', { ...input, confirmation: expansion?.token })
      done(id)
    } catch (e) {
      confirm(undefined)
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  const label = collection ? 'Save changes' : 'Save collection'
  const valid = !!collection?.projectId || rules.length > 0 || base.include.length > 0 || !!base.children?.length
  const choices = data?.facets.filter(([v]) => v.toLowerCase().includes(find.toLowerCase())) ?? []
  const live = collection?.access.filter((g) => g.mode === 'live' && !g.paused).map((g) => g.name)
  const remaining = base.exclude.filter((id) => !data?.rows.some((row) => row.id === id))
  return (
    <section className="skc-editor">
      <button className="skc-link skc-back" onClick={back}>
        <FilterIcon name="back" />
        {origin ?? collection?.name ?? 'All Collections'}
      </button>
      <div className="skc-pair skc-title">
        <h1>{collection ? 'Edit ' + collection.name : 'New Collection'}</h1>
        <Button
          variant="primary"
          disabled={!data || !valid || query.pending || unresolved || !!problem}
          onClick={() => {
            fail('')
            confirm(undefined)
            if (!collection && !description)
              describe(
                (rules.length
                  ? (data?.labels ?? rules.map(ruleLabel)).join(join === 'any' ? ' or ' : ' and ')
                  : (data?.rows.map((d) => d.title).join(', ') ?? '')
                ).slice(0, 500),
              )
            if (!name && !rules.length) rename(data?.rows[0]?.title.slice(0, 90) ?? '')
            if (!name && rules[0])
              rename(
                ruleLabel(rules[0])
                  .split(' · Follow-up: ')[0]
                  .replace(/[“”]/g, '')
                  .slice(0, 90),
              )
            save(true)
          }}
        >
          {label}
        </Button>
      </div>
      <div className="skc-modes" aria-label="Build a collection">
        <button
          type="button"
          aria-pressed={!direct}
          onClick={() => {
            exact(false)
            allowAI(true)
            focus()
          }}
        >
          Describe
        </button>
        <button
          type="button"
          aria-pressed={direct}
          onClick={() => {
            exact(true)
            literal()
          }}
        >
          Search directly
        </button>
        <button type="button" onClick={() => add(true)}>
          Pick documents
        </button>
      </div>
      <div
        className="sky-search-field skc-field"
        onClick={(e) => {
          if (!(e.target as Element).closest('button')) focus()
        }}
      >
        <FilterIcon name="text" size={22} />
        <div className="skc-tokens">
          {base.rules.map((rule, i) => {
            const [k, v] = rule
            return (
              <button
                key={i}
                className="skc-token"
                title={fields[k]}
                aria-label={'Remove ' + fields[k] + ' ' + v}
                onClick={() => drop(i)}
              >
                <FilterIcon name={k} size={16} />
                <span>{ruleLabel(rule).replaceAll(' · Follow-up: ', ' · ')}</span>
                <FilterIcon name="close" size={15} />
              </button>
            )
          })}
          <Textarea
            ref={input}
            className="skc-query"
            variant="unstyled"
            autosize
            minRows={1}
            maxRows={5}
            enterKeyHint="search"
            aria-label="Search documents"
            aria-haspopup="listbox"
            aria-autocomplete="list"
            aria-controls={visible ? 'skc-options' : undefined}
            aria-activedescendant={visible && options[active] ? 'skc-' + active : undefined}
            autoComplete="off"
            placeholder={
              direct
                ? 'Search words in the notebook…'
                : base.rules.length
                  ? 'Refine search…'
                  : 'Try “meetings about a launch”'
            }
            maxLength={500}
            value={value}
            onKeyDown={onKey}
            onClick={() => suggest(true)}
            onChange={(e) => {
              update(e.target.value.replace(/[\r\n]+/g, ' '))
              show(false)
              chooseField()
            }}
          />
        </div>
        <div className="skc-actions">
          {value && (
            <ActionIcon
              aria-label="Clear search text"
              onClick={() => {
                update('')
                focus()
              }}
            >
              <FilterIcon name="close" />
            </ActionIcon>
          )}
          <ActionIcon
            aria-label="Browse filters"
            title="Browse filters"
            disabled={unresolved}
            aria-expanded={browse}
            onClick={() => {
              if (browse) close()
              else {
                if (inferred) accept(rules)
                show(true)
              }
            }}
          >
            <FilterIcon name="tune" size={20} />
          </ActionIcon>
        </div>
      </div>
      {base.rules.map(
        (rule, i) =>
          rule[0] === 'query' && (
            <div key={JSON.stringify(rule)} className="skc-refine">
              <QueryDetails rule={rule} label={data?.labels?.[i] ?? rule[1]}>
                {!term && (
                  <button
                    className="skc-link"
                    onClick={() => {
                      drop(i)
                      const [request, ...turns] = rule[1].split(followUpSeparator)
                      update(request)
                      exact(false)
                      allowAI(true)
                      converse(turns.map((text) => ({ text })))
                    }}
                  >
                    Edit search
                  </button>
                )}
              </QueryDetails>
            </div>
          ),
      )}
      {query.pending ? (
        <div className="skc-refine">
          <small role="status">Searching notebook…</small>
          <button className="skc-link" onClick={literal}>
            Search as typed
          </button>
        </div>
      ) : inferred ? (
        <div className="skc-refine" aria-label="Notebook query" role="group">
          <QueryDetails rule={inferred.rule} label={inferred.label}>
            <button
              className="skc-link"
              onClick={() => {
                accept(rules)
                show(true)
              }}
            >
              Add filter
            </button>
            <button className="skc-link" onClick={literal}>
              Search as typed
            </button>
          </QueryDetails>
        </div>
      ) : unresolved ? (
        <div className="skc-refine">
          <small role="alert">
            Couldn’t apply that refinement. {prior ? 'Showing your previous results. ' : ''}Retry or undo it before
            saving.
          </small>
          <button className="skc-link" onClick={query.retry}>
            Retry
          </button>
        </div>
      ) : query.failed ? (
        <div className="skc-refine">
          <small role="status">Couldn’t build a notebook query. Searching as typed.</small>
          <button className="skc-link" onClick={query.retry}>
            Retry
          </button>
        </div>
      ) : null}
      {!browse && (
        <div className="skc-actions skc-query-tools">
          <Checkbox
            size="sm"
            color="var(--sky-action-primary)"
            label="Include file contents in search"
            checked={!!base.searchFiles}
            onChange={(e) => set({ ...base, searchFiles: e.target.checked })}
          />
          {conversation.map(({ text }, i) => (
            <span className="skc-chip" key={i}>
              {text}
            </span>
          ))}
          {!!conversation.length && (
            <button
              className="skc-link"
              onClick={() => {
                converse(conversation.slice(0, -1))
                follow('')
              }}
            >
              Undo refinement
            </button>
          )}
        </div>
      )}
      {inferred && !direct && !browse && term.length < 486 && (
        <form
          className="skc-follow"
          onSubmit={(e) => {
            e.preventDefault()
            if (!turn.trim() || term.length + turn.trim().length + 14 > 500) return
            converse([...conversation, { text: turn.trim(), previous: inferred }])
            allowAI(true)
            commitWhenReady(false)
            follow('')
          }}
        >
          <TextInput
            aria-label="Refine this request"
            placeholder="Refine, e.g. only last quarter"
            value={turn}
            maxLength={Math.max(0, 500 - term.length - 14)}
            onChange={(e) => follow(e.target.value)}
          />
          <Button type="submit" disabled={!turn.trim()}>
            Refine
          </Button>
        </form>
      )}
      {browse ? (
        <section
          className="skc-suggestions"
          onKeyDown={(e) => {
            if (e.key === 'Escape') close()
          }}
          aria-label="Add a filter"
        >
          <div className="skc-pair">
            {field ? (
              <button className="skc-link" onClick={() => chooseField()}>
                <FilterIcon name="back" />
                {fields[field]}
              </button>
            ) : (
              <strong>Add a filter</strong>
            )}
            <ActionIcon aria-label="Close filters" onClick={close}>
              <FilterIcon name="close" />
            </ActionIcon>
          </div>
          {!field ? (
            categories.map((k) => (
              <button key={k} className="skc-option skc-category" onClick={() => chooseField(k)}>
                <FilterIcon name={k} size={20} />
                <strong>{fields[k]}</strong>
                <FilterIcon name="next" />
              </button>
            ))
          ) : field === 'date' ? (
            <div className="skc-actions">
              <TextInput
                type="date"
                label="On or after"
                max={end || undefined}
                value={find}
                onChange={(e) => refine(e.target.value)}
              />
              <TextInput
                type="date"
                label="On or before"
                min={find || undefined}
                value={end}
                onChange={(e) => through(e.target.value)}
              />
              <Button
                disabled={query.pending || (!find && !end) || !!(find && end && end < find)}
                onClick={() => {
                  const next = [...rules]
                  if (find) next.push(['date', find])
                  if (end) next.push(['until', end])
                  accept(next)
                }}
              >
                Add filter
              </Button>
            </div>
          ) : (
            <>
              <TextInput
                aria-label={'Find ' + fields[field]}
                placeholder="Filter choices…"
                value={find}
                onChange={(e) => refine(e.target.value)}
              />
              <div className="skc-values">
                {choices.map(([v, n]) => (
                  <button
                    key={v}
                    className="skc-option skc-category"
                    disabled={query.pending || rules.some(([k, t]) => k === field && t === v)}
                    onClick={() => accept([...rules, [field, v]])}
                  >
                    <FilterIcon name={field} />
                    <strong>{ruleLabel([field, v])}</strong>
                    <small>{count(n)}</small>
                  </button>
                ))}
                {data && !choices.length && (
                  <p>
                    {find ? 'No matches. Try another name.' : 'No values for this filter yet. Choose another filter.'}
                  </p>
                )}
              </div>
            </>
          )}
        </section>
      ) : visible ? (
        <section className="skc-suggestions">
          <div className="skc-pair">
            <strong>Suggested Filters</strong>
            <small className="skc-keys">↑ ↓ to move　 ↵ to select</small>
          </div>
          <div role="listbox" aria-label="Suggested Filters" id="skc-options">
            {options.map(({ rule, rules: next, count: n }, i) => (
              <button
                type="button"
                role="option"
                aria-selected={active === i}
                id={'skc-' + i}
                key={JSON.stringify(rule)}
                className="skc-option"
                onClick={() => accept(next)}
              >
                <FilterIcon name={rule[0]} size={20} />
                <span>{fields[rule[0]]}</span>
                <strong>{ruleLabel(rule)}</strong>
                <small>{count(n)}</small>
                <FilterIcon name="enter" size={16} />
              </button>
            ))}
          </div>
        </section>
      ) : (
        !term &&
        base.rules.length > 0 &&
        base.join === 'all' &&
        options.length > 0 && (
          <div className="skc-refine">
            <small>Refine by</small>
            {options.map((s) => (
              <button className="skc-chip" key={JSON.stringify(s.rule)} onClick={() => accept(s.rules)}>
                <FilterIcon name={s.rule[0]} size={16} />
                {ruleLabel(s.rule)}
              </button>
            ))}
          </div>
        )
      )}
      {!inferred && !unresolved && rules.length > 1 && (
        <div className="skc-refine">
          Match{' '}
          <select
            aria-label="Match filters"
            value={join}
            onChange={(e) => {
              const mode = e.target.value as Filter['join']
              set({ ...base, join: mode })
            }}
          >
            <option value="all">all filters</option>
            <option value="any">any filter</option>
          </select>
          <button className="skc-link" onClick={() => accept([])}>
            Clear filters
          </button>
        </div>
      )}
      <IncludedCollections
        parent={collection?.id}
        value={base.children ?? []}
        disabled={busy}
        change={(children) => set({ ...base, children })}
      />
      <div className="skc-pair skc-head">
        <div>
          <h2 role="status">
            {problem
              ? 'Results unavailable'
              : !data || (!data.count && query.pending)
                ? 'Searching…'
                : count(data.count)}
          </h2>
          {!!rules.length && <p>New matches will be added automatically.</p>}
        </div>
        <button className="skc-link" onClick={() => add(true)}>
          <FilterIcon name="plus" />
          Add documents
        </button>
      </div>
      {problem && (
        <p role="alert">
          {problem} <Button onClick={retry}>Retry</Button>
        </p>
      )}
      {data && (
        <>
          {!valid && !browse && !data.related?.length && (
            <div className="skc-empty">
              <h2>What should this collection include?</h2>
              <p>Type to see matches, pick a filter or add individual documents.</p>
              <Button onClick={() => show(true)}>Choose a filter</Button>
            </div>
          )}
          {valid && !query.pending && !data.total && (
            <div className="skc-empty">
              <h2>No matching documents</h2>
              <p>Try another search or save these filters for future matches.</p>
            </div>
          )}
          <DocumentRows
            rows={data.rows}
            term={data.highlight}
            checked={(id) => !base.exclude.includes(id)}
            toggle={toggle}
          />
          {data.total > data.rows.length && <Button onClick={more}>Show more</Button>}
          {!!data.related?.length && !query.pending && (
            <details className="skc-related" open={!!project && !valid}>
              <summary>
                {project ? 'Suggested Project Material' : 'Other Sources to Consider'} · {data.related.length}
              </summary>
              <p>Only the ones you select will be added.</p>
              <DocumentRows
                rows={data.related}
                checked={() => false}
                toggle={(id) => set({ ...base, include: [...new Set([...base.include, id])] })}
              />
            </details>
          )}
          {remaining.length > 0 && (
            <details>
              <summary>{count(remaining.length, 'other exclusion')}</summary>
              {remaining.map((id) => (
                <div className="skc-pair" key={id}>
                  {id}
                  <button className="skc-link" onClick={() => toggle(id)}>
                    Restore
                  </button>
                </div>
              ))}
            </details>
          )}
          {data.missing.map((id) => (
            <p role="alert" key={id}>
              {id} is unavailable.{' '}
              <button
                className="skc-link"
                onClick={() => set({ ...base, include: base.include.filter((v) => v !== id) })}
              >
                Remove from collection
              </button>
            </p>
          ))}
        </>
      )}
      {manual && (
        <ManualPicker
          filter={base}
          close={() => add(false)}
          apply={(include) => {
            set({ ...base, include, exclude: base.exclude.filter((id) => !include.includes(id)) })
            add(false)
          }}
        />
      )}
      <Modal centered opened={saving} title={label} onClose={() => save(false)} size={540}>
        <form
          className="skc-dialog"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <TextInput
            size="md"
            data-autofocus
            required
            label="Name"
            maxLength={90}
            value={name}
            onFocus={(e) => e.target.select()}
            onChange={(e) => rename(e.target.value)}
          />
          <TextInput
            size="md"
            label="Description (optional)"
            maxLength={500}
            value={description}
            onChange={(e) => describe(e.target.value)}
          />
          <p>
            {count(data?.count ?? 0)}
            {!collection ? ' · Private until shared' : ''}
          </p>
          {!!live?.length && <p>Future matches go to {live.join(', ')} automatically.</p>}
          {expansion && (
            <section>
              <strong>Review expanded access</strong>
              {expansion.grants.map((g, i) => (
                <div key={i}>
                  <p>
                    {g.name} · {count(g.items.length)} added now
                  </p>
                  <DocumentRows rows={g.items} sharing={{ recordings: true }} />
                </div>
              ))}
              <p>Saving approves this change and future matches under the updated rules.</p>
            </section>
          )}
          {issue && <p role="alert">{issue}</p>}
          <div className="sky-dialog-actions">
            <Button onClick={() => save(false)}>Cancel</Button>
            <Button loading={busy} disabled={!name.trim()} variant="primary" type="submit">
              {expansion ? 'Approve and save' : origin ? 'Save and select' : label}
            </Button>
          </div>
        </form>
      </Modal>
    </section>
  )
}
