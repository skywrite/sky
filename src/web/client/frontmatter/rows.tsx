/**
 * The rows of the front matter, wherever they show: chips with completion, text committed on a
 * pause, a picker of a key's values, the raw YAML face, and the add-property field.
 */

import { Autocomplete, Textarea, TextInput } from '@mantine/core'
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { PlainDate, When } from '#universal/dates/nbdt/mod.ts'
import { chatHref } from '../chat/routes.ts'
import { LinksInput } from '../links/links.tsx'
import { momentHrefOf } from '../moments/routes.ts'
import { LocationPicker } from '../places/LocationPicker.tsx'
import {
  addEmailToPerson,
  addPerson,
  AddPersonError,
  addPersonFromEmail,
  canAddPerson,
  isEmailChip,
} from './addPerson.ts'
import { ChipsInput } from './ChipsInput.tsx'
import {
  type Completion,
  type EmailPersonDraft,
  fetchCompletions,
  fetchSuggestionResult,
  type Resolved,
  serves,
  type SuggestionResult,
  timeZones,
} from './complete.ts'
import { CHIP_KINDS, ENTITY_KINDS, type RowKind, suggestedKeys, TYPE_MARKS } from './kinds.ts'
import { readFrontmatter, removeKey, type Row, swapChip, writeChildValue, writeValue } from './model.ts'
import { isSlackChannel, type SlackRecipients } from './slackRecipients.ts'

const IDLE_COMMIT_MS = 700
const SEARCH_DEBOUNCE_MS = 80
const FOLD_LENGTH = 160
const URL_RE = /^https?:\/\/\S+$/i

/** Readable label for a frontmatter URL (`https://…slack.com/…` → `Open in Slack ↗`), keeping the full href intact. */
export function shortUrlLabel(raw: string): string {
  try {
    const parsed = new URL(raw)
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase()
    if (host === 'slack.com' || host.endsWith('.slack.com')) return 'Open in Slack ↗'
    if (host === 'mail.google.com') return 'Open in Gmail ↗'
    if (host === 'docs.google.com') return 'Open in Google Docs ↗'
    if (host === 'calendar.google.com') return 'Open in Calendar ↗'
    const tail = parsed.pathname.replace(/\/+$/, '')
    const compact = tail && tail !== '/' ? `${host}${tail}` : host
    const trimmed = compact.length > 42 ? `${compact.slice(0, 41)}…` : compact
    return `${trimmed} ↗`
  } catch {
    return raw
  }
}

/** The page for a notebook path: moments and saved chats open in their views; other files open in Explorer. */
export function hrefOf(path: string): string {
  return momentHrefOf(path) ?? chatHref(path) ?? `/explorer/${path.split('/').map(encodeURIComponent).join('/')}`
}

/** The file route for a file named beside the document. */
function fileHrefOf(file: string, name: string): string {
  const dir = file.split('/').slice(0, -1)
  const context = name.includes('/') ? `?document=${encodeURIComponent(file)}` : ''
  return `/docs/_api/file/${[...dir, ...name.split('/')].map(encodeURIComponent).join('/')}${context}`
}

const BARE_TIME_RANGE_RE = /^(\d{1,2}:\d{2})(?:\s*-\s*(\d{1,2}:\d{2}))?$/

/** What a `when` value reads as: the weekday and the length, or that it does not parse. */
function whenHint(value: string): { text: string; ok: boolean } | null {
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  const bareTime = BARE_TIME_RANGE_RE.exec(trimmed)
  if (bareTime) {
    const parseTime = (t: string): number | null => {
      const [h, m] = t.split(':').map(Number) as [number, number]
      if (!Number.isFinite(h) || !Number.isFinite(m) || m < 0 || m > 59 || h < 0 || h > 35) return null
      return h * 60 + m
    }
    const startMins = parseTime(bareTime[1]!)
    if (startMins === null) return { text: 'not a valid time', ok: false }
    if (!bareTime[2]) return null
    const endMins = parseTime(bareTime[2])
    if (endMins === null) return { text: 'not a valid time', ok: false }
    const minutes = endMins - startMins
    if (minutes <= 0) return { text: 'end must be after start', ok: false }
    const hours = Math.floor(minutes / 60)
    const rest = minutes % 60
    return { text: hours > 0 ? (rest > 0 ? `${hours} h ${rest} min` : `${hours} h`) : `${rest} min`, ok: true }
  }
  let when: When
  try {
    when = When.fromYaml(trimmed)
  } catch {
    return { text: 'not a date or a range', ok: false }
  }
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed)
  const parts: string[] = []
  if (match) {
    try {
      parts.push(new PlainDate(match[1]!).dayShort)
    } catch {
      // Ignore malformed calendar date prefix.
    }
  }
  const minutes = when.durationMinutes
  if (minutes !== null && minutes > 0) {
    const hours = Math.floor(minutes / 60)
    const rest = minutes % 60
    parts.push(hours > 0 ? (rest > 0 ? `${hours} h ${rest} min` : `${hours} h`) : `${rest} min`)
  }
  return parts.length > 0 ? { text: parts.join(' · '), ok: true } : null
}

const NO_COMPLETIONS: Completion[] = []

/**
 * Completions for a search, a moment after it settles. While the next answer is on its way the
 * last one stays, when it answers what is typed so far; a different question's does not.
 */
export function useCompletions(
  kind: Parameters<typeof fetchCompletions>[0] | null,
  search: string,
  options: { key?: string; dir?: string },
): Completion[] {
  const [answer, setAnswer] = useState<{ search: string; items: Completion[] }>({ search: '', items: [] })
  const { key, dir } = options
  useEffect(() => {
    if (!kind) return
    let alive = true
    const timer = window.setTimeout(() => {
      void fetchCompletions(kind, search, { key, dir }).then((found) => {
        if (alive) setAnswer({ search, items: found })
      })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [kind, search, key, dir])
  return serves(answer.search, search) ? answer.items : NO_COMPLETIONS
}

export function Mark({ type }: { type: string | undefined }) {
  const mark = type ? TYPE_MARKS[type] : undefined
  return mark ? <span className="sky-prop-mark">{mark}</span> : null
}

/** A suggestion's mark column — always there, so the label keeps its column even without a mark. */
export function OptionMark({ type }: { type: string | undefined }) {
  return <span className="sky-prop-mark">{type ? (TYPE_MARKS[type] ?? '') : ''}</span>
}

/** Why a chip's name was not added, or not changed to the person it meant, said under the row. */
interface ChipProblem {
  name: string
  /** What did not happen, and why */
  text: string
  /** A profile already has the name: the People page is where to find it */
  exists: boolean
}

/** On a chip that names no one the notebook knows: adds the person in one press. */
function AddPerson({
  name,
  onAdded,
  onProblem,
}: {
  name: string
  onAdded: (hit: Resolved) => void
  onProblem: (problem: ChipProblem | null) => void
}) {
  const [busy, setBusy] = useState(false)
  const label = `Add ${name} to People`
  return (
    <button
      type="button"
      className="sky-prop-chip-add"
      title={label}
      aria-label={label}
      disabled={busy}
      // In the chips field a press on a chip goes to the field's input; this one is the button's.
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation()
        setBusy(true)
        onProblem(null)
        void addPerson(name)
          .then(onAdded, (error: unknown) =>
            onProblem({
              name,
              text: `${name} was not added. ${error instanceof Error ? error.message : 'The request could not be completed.'}`,
              exists: error instanceof AddPersonError && error.exists,
            }),
          )
          .finally(() => setBusy(false))
      }}
    >
      {busy ? 'Adding…' : 'Add'}
    </button>
  )
}

const NO_SUGGESTIONS: SuggestionResult = { items: [] }

/** Who a name or email the notebook does not know may mean, asked of the service once per value. */
function useSuggestions(name: string): SuggestionResult {
  const [answer, setAnswer] = useState<{ name: string; result: SuggestionResult }>({
    name: '',
    result: NO_SUGGESTIONS,
  })
  useEffect(() => {
    let alive = true
    void fetchSuggestionResult(name).then((result) => {
      if (alive) setAnswer({ name, result })
    })
    return () => {
      alive = false
    }
  }, [name])
  return answer.name === name ? answer.result : NO_SUGGESTIONS
}

/**
 * Under a row whose chip names no one the notebook knows: the person the name or email likely
 * means, or (for an unmatched `first.last@domain` email) a one-click prompt to add them.
 */
function DidYouMean({
  name,
  named,
  onPick,
  onCreate,
}: {
  name: string
  /** Say which chip the line is about — the row has more than one it could be */
  named: boolean
  onPick: (person: Completion) => Promise<void>
  onCreate?: (draft: EmailPersonDraft) => Promise<void>
}) {
  const { items: people, create } = useSuggestions(name)
  const [busy, setBusy] = useState(false)
  const email = isEmailChip(name)
  if (people.length === 0 && (!create || !onCreate)) return null
  if (people.length === 0 && create && onCreate) {
    const label = `Add ${create.name} to People`
    const title = `Add ${create.name}${create.org ? ` (${create.org})` : ''} to People with ${create.email}`
    return (
      <p className="sky-prop-meant">
        {named ? `${name}: add ` : 'Add '}
        <button
          type="button"
          className="sky-prop-meant-pick"
          title={title}
          aria-label={label}
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void onCreate(create).finally(() => setBusy(false))
          }}
        >
          {create.name}
        </button>
        {create.org ? ` (${create.org})` : null}?
      </p>
    )
  }
  return (
    <p className="sky-prop-meant">
      {named ? `${name}: did you mean ` : 'Did you mean '}
      {people.map((person, index) => (
        <Fragment key={person.path ?? person.value}>
          {index > 0 ? ' or ' : null}
          <button
            type="button"
            className="sky-prop-meant-pick"
            title={
              email
                ? `Change ${name} to ${person.value} and save email to profile`
                : `Change ${name} to ${person.value}`
            }
            aria-label={
              email ? `Change ${name} to ${person.value} and save email` : `Change ${name} to ${person.value}`
            }
            disabled={busy}
            onClick={() => {
              setBusy(true)
              void onPick(person).finally(() => setBusy(false))
            }}
          >
            {person.value}
          </button>
          {person.hint ? ` (${person.hint})` : null}
        </Fragment>
      ))}
      ?
    </p>
  )
}

function SlackChannelLink({ name, href, editing }: { name: string; href: string; editing?: boolean }) {
  return (
    <a
      className={editing ? undefined : 'sky-prop-chip link'}
      href={href}
      target="_blank"
      rel="noreferrer"
      title={`Open ${name} in Slack`}
      onMouseDown={editing ? (event) => event.stopPropagation() : undefined}
      onClick={editing ? (event) => event.stopPropagation() : undefined}
    >
      {name} <span aria-hidden="true">↗</span>
    </a>
  )
}

export function Chip({
  value,
  resolved,
  entity,
  file,
  kind,
  action,
  channelHref,
}: {
  value: string
  resolved?: Resolved | null
  entity: boolean
  file: string
  kind: RowKind
  /** What a chip the notebook does not know offers, after its text */
  action?: ReactNode
  channelHref?: string
}) {
  if (channelHref) return <SlackChannelLink href={channelHref} name={value} />
  if (kind === 'files') {
    return (
      <a className="sky-prop-chip file" href={fileHrefOf(file, value)} target="_blank" rel="noreferrer">
        {value}
      </a>
    )
  }
  if (resolved) {
    return (
      <a className="sky-prop-chip link" href={hrefOf(resolved.path)}>
        <Mark type={resolved.type} />
        {resolved.label ?? value}
      </a>
    )
  }
  if (kind === 'tags') return <span className="sky-prop-chip">{value}</span>
  return (
    <span
      className={`sky-prop-chip${entity && resolved === null ? ' new' : ''}`}
      title={entity && resolved === null ? 'Not in the notebook yet' : undefined}
    >
      {entity && resolved === null ? <span className="sky-prop-mark">?</span> : null}
      {value}
      {action}
    </span>
  )
}

/** Folders whose `location` is one saved place: where a person or organization is. */
const PROFILE_DIRS: ReadonlySet<string> = new Set(['people', 'people-old', 'orgs'])

export function ChipsRow({
  row,
  file,
  dir,
  readOnly,
  resolved,
  slackRecipients,
  autoFocus,
  onCommit,
  onResolved,
  onSwap,
  onPlace,
}: {
  row: Row
  file: string
  dir: string
  readOnly: boolean
  resolved: Record<string, Resolved | null>
  slackRecipients?: SlackRecipients
  autoFocus: boolean
  onCommit: (chips: string[]) => void
  /** Takes where a name points once its person is added; without it no chip offers to add one */
  onResolved?: (name: string, hit: Resolved) => void
  /** Puts a person's name in place of a chip's, in the file; without it no chip offers who it may mean */
  onSwap?: (name: string, to: string) => Promise<void>
  /** Writes a profile's location: one saved place, as one value */
  onPlace?: (ref: string) => void
}) {
  const chips = Array.isArray(row.value) ? row.value : []
  const entityKind = ENTITY_KINDS[row.kind] ?? null
  const [search, setSearch] = useState('')
  const isChannel = (chip: string) => slackRecipients !== undefined && isSlackChannel(chip)
  const resolvedChip = (chip: string) => (isChannel(chip) ? undefined : resolved[chip])
  const hrefFor = (chip: string) => (isChannel(chip) ? slackRecipients?.channelHref : undefined)
  const completing = !readOnly && !isChannel(search)
  const items = useCompletions(completing ? entityKind : null, search, { dir })
  const [problem, setProblem] = useState<ChipProblem | null>(null)
  if (row.kind === 'rel') return <LinksInput values={chips} file={file} readOnly={readOnly} onChange={onCommit} />
  // A person's or organization's location is one saved place, chosen or added, never typed text
  if (
    !readOnly &&
    onPlace &&
    row.key === 'location' &&
    PROFILE_DIRS.has(dir) &&
    (row.shape !== 'seq' || chips.length <= 1)
  )
    return (
      <LocationPicker
        compact
        autoFocus={autoFocus}
        value={row.shape === 'seq' ? (chips[0] ?? '') : chips.join(', ')}
        onChange={onPlace}
      />
    )
  // A name no profile has: the chip offers to add the person, the row who the name or email may mean.
  const unresolvedPerson = (chip: string) =>
    onResolved !== undefined && row.kind === 'people' && resolvedChip(chip) === null
  const addableName = (chip: string) => unresolvedPerson(chip) && canAddPerson(chip)
  const suggestable = (chip: string) => unresolvedPerson(chip) && (canAddPerson(chip) || isEmailChip(chip))
  const addFor = (chip: string) =>
    onResolved && addableName(chip) ? (
      <AddPerson name={chip} onAdded={(hit) => onResolved(chip, hit)} onProblem={setProblem} />
    ) : null
  const take = async (chip: string, person: Completion) => {
    if (!onSwap || !person.path) return
    setProblem(null)
    const email = isEmailChip(chip)
    if (email) {
      try {
        await addEmailToPerson(person.path, chip)
      } catch (error: unknown) {
        setProblem({
          name: chip,
          text: `${chip} was not saved to ${person.value}. ${error instanceof Error ? error.message : 'The request could not be completed.'}`,
          exists: false,
        })
        return
      }
    }
    // The chip links as soon as it reads the person's name.
    onResolved?.(person.value, { type: 'person', path: person.path })
    try {
      await onSwap(chip, person.value)
    } catch (error: unknown) {
      setProblem({
        name: chip,
        text: email
          ? `${chip} was saved to ${person.value}, but could not be replaced here. ${error instanceof Error ? error.message : 'The request could not be completed.'}`
          : `${chip} was not changed to ${person.value}. ${error instanceof Error ? error.message : 'The request could not be completed.'}`,
        exists: false,
      })
    }
  }
  const createFromEmail = async (chip: string, draft: EmailPersonDraft) => {
    if (!onSwap || !onResolved) return
    setProblem(null)
    let hit: Resolved
    try {
      hit = await addPersonFromEmail(draft)
    } catch (error: unknown) {
      setProblem({
        name: chip,
        text: `${draft.name} was not added. ${error instanceof Error ? error.message : 'The request could not be completed.'}`,
        exists: error instanceof AddPersonError && error.exists,
      })
      return
    }
    onResolved(draft.name, hit)
    try {
      await onSwap(chip, draft.name)
    } catch (error: unknown) {
      setProblem({
        name: chip,
        text: `${draft.name} was added to People, but ${chip} could not be replaced here. ${error instanceof Error ? error.message : 'The request could not be completed.'}`,
        exists: false,
      })
    }
  }
  const unknownChips = onSwap ? chips.filter(suggestable) : []
  const meant = unknownChips.map((chip) => (
    <Fragment key={chip}>
      <DidYouMean
        name={chip}
        named={unknownChips.length > 1}
        onPick={(person) => take(chip, person)}
        onCreate={isEmailChip(chip) ? (draft) => createFromEmail(chip, draft) : undefined}
      />
    </Fragment>
  ))
  // Said while the name is still on the row; removing its chip takes the sentence with it.
  const problemLine =
    problem && chips.includes(problem.name) ? (
      <p className="sky-prop-problem" role="alert">
        {problem.text}
        {problem.exists ? (
          <>
            {' '}
            <a href="/people">Open People</a>
          </>
        ) : null}
      </p>
    ) : null
  if (readOnly || row.kind === 'files') {
    return (
      <div className="sky-prop-chips">
        {chips.map((chip) => (
          <span key={chip} className="sky-prop-chip-wrap">
            <Chip
              value={chip}
              resolved={resolvedChip(chip)}
              entity={entityKind !== null}
              file={file}
              kind={row.kind}
              action={addFor(chip)}
              channelHref={hrefFor(chip)}
            />
            {!readOnly && (
              <button
                type="button"
                className="sky-prop-chip-remove"
                aria-label={`Remove ${chip}`}
                onClick={() => onCommit(chips.filter((c) => c !== chip))}
              >
                ×
              </button>
            )}
          </span>
        ))}
        {chips.length === 0 && readOnly ? <span className="sky-prop-empty">—</span> : null}
        {meant}
        {problemLine}
      </div>
    )
  }
  return (
    <>
      <ChipsInput
        className="sky-prop-tags"
        chips={chips}
        options={completing ? items : NO_COMPLETIONS}
        search={search}
        onSearch={setSearch}
        onChange={onCommit}
        splitChars={row.kind === 'tags' ? [';', ','] : [',']}
        autoFocus={autoFocus}
        placeholder={row.kind === 'tags' ? 'Add tag…' : 'Add…'}
        ariaLabel={row.kind === 'tags' ? 'Tags' : undefined}
        chipLabel={(chip) => {
          const href = hrefFor(chip)
          return href ? <SlackChannelLink href={href} name={chip} editing /> : (resolvedChip(chip)?.label ?? chip)
        }}
        chipPrefix={(chip) => {
          const hit = resolvedChip(chip)
          if (hit) return <Mark type={hit.type} />
          return entityKind !== null && entityKind !== 'tags' && hit === null ? (
            <span className="sky-prop-mark">?</span>
          ) : null
        }}
        chipAction={addFor}
        renderOption={(option) => (
          <span className="sky-prop-option">
            <OptionMark type={option.type} />
            <span className="sky-prop-option-label">{option.label ?? option.value}</span>
            {option.hint || option.count ? (
              <span className="sky-prop-option-hint">{option.hint ?? `${option.count} docs`}</span>
            ) : null}
          </span>
        )}
      />
      {meant}
      {problemLine}
    </>
  )
}

/** A text-like row: local while typing, committed on blur, Enter, or a pause. */
export function TextRow({
  row,
  dir,
  readOnly,
  autoFocus,
  onCommit,
}: {
  row: Row
  dir: string
  readOnly: boolean
  autoFocus: boolean
  onCommit: (value: string) => void
}) {
  const value = typeof row.value === 'string' ? row.value : ''
  const [draft, setDraft] = useState(value)
  const [folded, setFolded] = useState(true)
  const committed = useRef(value)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => {
    committed.current = value
    setDraft(value)
  }, [value])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const commit = (next: string) => {
    window.clearTimeout(timer.current)
    if (next === committed.current) return
    committed.current = next
    onCommit(next)
  }
  const edit = (next: string) => {
    setDraft(next)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => commit(next), IDLE_COMMIT_MS)
  }
  const hint = row.kind === 'date' && row.key === 'when' ? whenHint(draft) : null

  if (readOnly || row.kind === 'auto') {
    if (row.kind === 'long' && value.length > FOLD_LENGTH) {
      return (
        <span className="sky-prop-long">
          {folded ? `${value.slice(0, FOLD_LENGTH).trimEnd()}… ` : `${value} `}
          <button type="button" className="sky-prop-more" onClick={() => setFolded(!folded)}>
            {folded ? 'more' : 'less'}
          </button>
        </span>
      )
    }
    return (
      <span className={`sky-prop-text${row.kind === 'auto' ? ' auto' : ''}`}>
        {URL_RE.test(value) ? (
          <a className="sky-prop-url" href={value} target="_blank" rel="noreferrer" title={value}>
            {shortUrlLabel(value)}
          </a>
        ) : (
          value || <span className="sky-prop-empty">—</span>
        )}
        {row.kind === 'auto' && value ? <span className="sky-prop-hint">kept by Sky</span> : null}
        {hint ? <span className={`sky-prop-hint${hint.ok ? '' : ' bad'}`}>{hint.text}</span> : null}
      </span>
    )
  }
  const shared = {
    variant: 'unstyled' as const,
    size: 'sm' as const,
    autoFocus,
    value: draft,
    onBlur: () => commit(draft),
  }
  if (row.kind === 'long') {
    return (
      <Textarea
        {...shared}
        className="sky-prop-input"
        autosize
        minRows={1}
        onChange={(event) => edit(event.currentTarget.value)}
      />
    )
  }
  if (row.kind === 'picker') {
    return <PickerInput row={row} dir={dir} draft={draft} autoFocus={autoFocus} onEdit={edit} onCommit={commit} />
  }
  return (
    <span className="sky-prop-text-wrap">
      <TextInput
        {...shared}
        className="sky-prop-input"
        onChange={(event) => edit(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commit(draft)
          }
        }}
      />
      {hint ? <span className={`sky-prop-hint${hint.ok ? '' : ' bad'}`}>{hint.text}</span> : null}
    </span>
  )
}

/** A value picked from what the key already has across the notebook — or typed. */
function PickerInput({
  row,
  dir,
  draft,
  autoFocus,
  onEdit,
  onCommit,
}: {
  row: Row
  dir: string
  draft: string
  autoFocus: boolean
  onEdit: (value: string) => void
  onCommit: (value: string) => void
}) {
  const items = useCompletions(row.key === 'tz' ? null : 'values', '', { key: row.key, dir })
  const data = useMemo(() => {
    if (row.key === 'tz') return timeZones()
    return items.map((item) => item.value)
  }, [items, row.key])
  return (
    <Autocomplete
      className="sky-prop-input"
      variant="unstyled"
      size="sm"
      autoFocus={autoFocus}
      value={draft}
      data={data}
      limit={12}
      onChange={onEdit}
      onOptionSubmit={onCommit}
      onBlur={() => onCommit(draft)}
      comboboxProps={{ withinPortal: true, shadow: 'md' }}
    />
  )
}

export function AddProperty({
  dir,
  present,
  onAdd,
}: {
  dir: string
  present: Set<string>
  onAdd: (key: string) => void
}) {
  const [search, setSearch] = useState('')
  const found = useCompletions('keys', search, { dir })
  const options = useMemo(() => {
    const seen = new Set<string>()
    const out: { value: string; count?: number }[] = []
    for (const item of [...suggestedKeys(dir).map((key) => ({ value: key })), ...found]) {
      if (present.has(item.value) || seen.has(item.value)) continue
      seen.add(item.value)
      out.push(item)
    }
    return search.length === 0 ? out : out.filter((item) => item.value.toLowerCase().includes(search.toLowerCase()))
  }, [dir, found, present, search])
  return (
    <ChipsInput
      className="sky-props-add-input"
      chips={[]}
      options={options}
      search={search}
      onSearch={setSearch}
      onChange={(next) => {
        const key = next[0]?.trim() ?? ''
        if (/^[A-Za-z_][\w-]*$/.test(key)) onAdd(key)
      }}
      splitChars={[]}
      placeholder="+ Add property"
      renderOption={(option) => (
        <span className="sky-prop-option">
          <OptionMark type={undefined} />
          <span className="sky-prop-option-label">{option.value}</span>
          {option.count ? <span className="sky-prop-option-hint">{option.count} docs</span> : null}
        </span>
      )}
    />
  )
}

/** The raw YAML, typed straight into the block: committed on blur or a pause. */
export function YamlFace({
  text,
  readOnly,
  onCommit,
}: {
  text: string
  readOnly: boolean
  onCommit: (text: string) => void
}) {
  const [draft, setDraft] = useState(text)
  const committed = useRef(text)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => {
    committed.current = text
    setDraft(text)
  }, [text])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const commit = (next: string) => {
    window.clearTimeout(timer.current)
    if (next === committed.current) return
    committed.current = next
    onCommit(next)
  }
  const error = readFrontmatter(draft).error
  if (readOnly) return <pre className="sky-props-yaml">{text}</pre>
  return (
    <div className="sky-props-yaml-edit">
      <Textarea
        variant="unstyled"
        autosize
        minRows={2}
        className="sky-props-yaml-input"
        value={draft}
        spellCheck={false}
        onChange={(event) => {
          const next = event.currentTarget.value
          setDraft(next)
          window.clearTimeout(timer.current)
          timer.current = window.setTimeout(() => commit(next), IDLE_COMMIT_MS)
        }}
        onBlur={() => commit(draft)}
      />
      {error ? <p className="sky-props-error">{error}</p> : null}
    </div>
  )
}

/** One row's chrome: the key, its control, and — editing — the remove button; a map's children beneath. */
export function PropRow({
  row,
  file,
  readOnly,
  resolved,
  slackRecipients,
  focusKey,
  body,
  commit,
  amend,
  parentKey,
  onResolved,
}: {
  row: Row
  file: string
  readOnly: boolean
  resolved: Record<string, Resolved | null>
  slackRecipients?: SlackRecipients
  focusKey: string | null
  body: string
  commit: (text: string) => void
  /** Changes the document from either view — reading included; without it no chip offers who a name may mean */
  amend?: (change: (body: string) => string) => Promise<void>
  parentKey?: string
  /** Takes where a name points once its person is added from the row */
  onResolved?: (name: string, hit: Resolved) => void
}) {
  const dir = file.split('/')[0] ?? ''
  const id = parentKey ? `${parentKey}.${row.key}` : row.key
  const isChips = CHIP_KINDS.has(row.kind) || row.kind === 'files'
  let control: ReactNode
  if (row.kind === 'map') control = null
  else if (isChips) {
    control = (
      <ChipsRow
        row={row}
        file={file}
        dir={dir}
        readOnly={readOnly}
        resolved={resolved}
        slackRecipients={slackRecipients}
        autoFocus={focusKey === id}
        onCommit={(chips) => commit(writeValue(body, row.key, row.kind, chips))}
        onResolved={onResolved}
        onSwap={amend ? (name, to) => amend((text) => swapChip(text, row.key, name, to)) : undefined}
        onPlace={(ref) => commit(writeValue(body, row.key, row.kind, ref))}
      />
    )
  } else {
    control = (
      <TextRow
        row={row}
        dir={dir}
        readOnly={readOnly}
        autoFocus={focusKey === id}
        onCommit={(value) =>
          commit(
            parentKey ? writeChildValue(body, parentKey, row.key, value) : writeValue(body, row.key, row.kind, value),
          )
        }
      />
    )
  }
  return (
    <div className={`sky-prop${parentKey ? ' sub' : ''}`} data-key={id} data-kind={row.kind}>
      <span className="sky-prop-key">{row.key}</span>
      <div className="sky-prop-value">{control}</div>
      {!readOnly && !parentKey && row.shape !== 'missing' ? (
        <button
          type="button"
          className="sky-prop-remove"
          aria-label={`Remove ${row.key}`}
          title="Remove"
          onClick={() => commit(removeKey(body, row.key))}
        >
          ×
        </button>
      ) : null}
      {row.kind === 'map' && row.children ? (
        <div className="sky-prop-children">
          {row.children.map((child) => (
            <Fragment key={child.key}>
              <PropRow
                row={child}
                file={file}
                readOnly={readOnly}
                resolved={resolved}
                focusKey={focusKey}
                body={body}
                commit={commit}
                parentKey={row.key}
              />
            </Fragment>
          ))}
        </div>
      ) : null}
    </div>
  )
}
