import { Button, NativeSelect, SegmentedControl, TextInput } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { Selection, Summary } from '../../../service/handler/collections/types.ts'
import type { GroupDetail } from '../../../service/handler/people/types.ts'
import { newAgentHref } from '../agents/routes.ts'
import { peopleApi } from '../people/peopleApi.ts'
import { type Go, type Recipients, request, library, view, errorText, priorChoices } from './api.ts'
import { CollectionSelection } from './CollectionSelection.tsx'
import { FilterIcon } from './FilterIcon.tsx'
import { GrantReview } from './GrantReview.tsx'
export function ShareCollections({
  rows,
  params,
  navigate,
}: {
  rows: Summary[]
  params: URLSearchParams
  navigate: Go
}) {
  const id = params.get('id')
  const [isAgent, switchType] = useState(params.has('agent'))
  const [agent, choose] = useState(params.get('agent') ?? '')
  const connection = rows.flatMap((c) => c.access).find((g) => g.email && g.id === params.get('connection'))
  const groupName = params.get('group')
  const [group, members] = useState<GroupDetail>()
  const [member, selectMember] = useState('')
  const [name, rename] = useState(connection?.name ?? '')
  const [email, address] = useState(connection?.email ?? '')
  useEffect(() => {
    if (!groupName) return
    const controller = new AbortController()
    void peopleApi<GroupDetail>('/group?name=' + encodeURIComponent(groupName), undefined, controller.signal)
      .then(members)
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [groupName])
  const [selection, set] = useState<Selection>({
    ids: params.getAll('id'),
    mode: isAgent ? 'review' : 'snapshot',
    recordings: false,
  })
  const [recipients, load] = useState<Recipients>()
  const [issue, fail] = useState(
    params.has('retry') ? 'Agent created. Review these collections again to finish sharing.' : '',
  )
  const [busy, wait] = useState(false)
  const [review, open] = useState(false)
  const [result, finish] = useState<{ link?: string }>()
  const [copied, copy] = useState(false)
  const who = isAgent ? recipients?.agents.find((a) => a.key === agent)?.name : name.trim()
  const existing = [
    ...new Map(
      rows
        .flatMap((c) => c.access)
        .filter((g) => g.email)
        .map((g) => [g.email, g]),
    ).values(),
  ]
  const grants = rows
    .filter((c) => selection.ids.includes(c.id))
    .flatMap((c) => c.access.filter((g) => (isAgent ? g.agent === agent : g.email === email.toLowerCase().trim())))
  const prior = grants.length > 0
  useEffect(() => {
    const controller = new AbortController()
    void request<Recipients>('recipients', undefined, controller.signal)
      .then(load)
      .catch((e) => {
        if (!controller.signal.aborted) fail(errorText(e))
      })
    return () => controller.abort()
  }, [])
  useEffect(() => {
    document.title =
      'sky · ' + (result ? 'Shared with ' + who : 'Share Collections · ' + (isAgent ? 'Agent' : 'Connection'))
  }, [isAgent, result, who])
  async function confirm(revision: string, reviewed: Selection) {
    fail('')
    wait(true)
    try {
      const data = await request<{ link?: string }>('share', {
        ...reviewed,
        recipient: isAgent ? { agent } : { name, email: email.trim() },
        revision,
      })
      finish(data)
      open(false)
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  if (result)
    return (
      <div className="skc-done">
        <h1>{result.link ? 'Invitation ready' : 'Shared with ' + who}</h1>
        {result.link ? (
          <>
            <p>
              Send this link to {email}. They’ll need that Tailscale account and access to this device. It opens their
              shared collections.
            </p>
            <TextInput readOnly value={result.link} aria-label="Invitation link" onFocus={(e) => e.target.select()} />
            <Button
              onClick={() =>
                void navigator.clipboard
                  .writeText(result.link!)
                  .then(() => copy(true))
                  .catch(() => fail('Select the invitation link and copy it manually.'))
              }
            >
              {copied ? 'Copied' : 'Copy invitation link'}
            </Button>
          </>
        ) : (
          <p>
            Sky will sync the selected documents when the agent is running. You can check access in each collection.
          </p>
        )}
        {issue && <p role="alert">{issue}</p>}
        {groupName && (
          <Button
            onClick={() => {
              finish(undefined)
              copy(false)
              address('')
              rename('')
              selectMember('')
              choose('')
              fail('')
            }}
          >
            Choose another member
          </Button>
        )}
        <Button
          variant="primary"
          onClick={() => navigate(selection.ids.length === 1 ? view(selection.ids[0]) : library)}
        >
          Done
        </Button>
      </div>
    )
  return (
    <>
      <button
        className="skc-link skc-back"
        onClick={() => navigate(id ? view(id) : connection ? library + '/connections' : library)}
      >
        <FilterIcon name="back" />
        Collections
      </button>
      <h1>Share Collections</h1>
      {groupName && <p>{groupName} · Review each person or agent separately. Joining a group never grants access.</p>}
      <SegmentedControl
        className="skc-switch"
        value={isAgent ? 'Agent' : 'Connection'}
        data={['Connection', 'Agent']}
        onChange={(v) => {
          switchType(v === 'Agent')
          fail('')
          set({ ...selection, mode: v === 'Agent' ? 'review' : 'snapshot', recordings: false })
        }}
      />
      {isAgent ? (
        <>
          {recipients?.agents.length === 0 ? (
            <p>No agents yet.</p>
          ) : (
            <NativeSelect
              size="md"
              label="Agent"
              value={agent}
              onChange={(e) => choose(e.target.value)}
              data={[
                { value: '', label: 'Choose an agent' },
                ...(recipients?.agents ?? []).map((a) => ({ value: a.key, label: a.name + ' · ' + a.role })),
              ]}
            />
          )}
          <button className="skc-link" onClick={() => navigate(newAgentHref({ collections: selection.ids }))}>
            Create an agent
          </button>
        </>
      ) : (
        <>
          {groupName && (
            <NativeSelect
              size="md"
              label={'Member of ' + groupName}
              value={member}
              data={[
                { value: '', label: 'Choose a member' },
                ...(group?.members ?? []).map((m) => ({ value: m.id, label: m.name })),
              ]}
              onChange={(e) => {
                const person = group?.members.find((m) => m.id === e.target.value)
                selectMember(e.target.value)
                rename(person?.name ?? '')
                address(person?.emailBusiness[0] ?? person?.emailPersonal[0] ?? '')
              }}
            />
          )}
          {!groupName && existing.length > 0 && (
            <NativeSelect
              label="Connection"
              value={existing.find((g) => g.email === email)?.email ?? ''}
              data={[
                { value: '', label: 'New connection' },
                ...existing.map((g) => ({ value: g.email!, label: g.name + ' · ' + g.email })),
              ]}
              onChange={(e) => {
                address(e.target.value)
                rename(existing.find((g) => g.email === e.target.value)?.name ?? '')
              }}
            />
          )}
          <div className="skc-person">
            <TextInput size="md" label="Name" maxLength={100} value={name} onChange={(e) => rename(e.target.value)} />
            <TextInput
              size="md"
              type="email"
              label="Email address"
              value={email}
              onChange={(e) => address(e.target.value)}
            />
          </div>
          <p>
            {recipients && !recipients.tailnet
              ? 'Connect this device to Tailscale and enable Tailscale Serve for Sky to create invitation links.'
              : 'Use their Tailscale login. You’ll get a private link to send.'}
          </p>
        </>
      )}
      <CollectionSelection initial={rows} value={selection} change={set} who={who} />
      {prior && (
        <p>
          This will replace this recipient’s settings on the selected collections. Review each document and attachment
          before confirming. {grants.length > 1 && 'Select the original attachments to include again.'}
        </p>
      )}
      {issue && !review && <p role="alert">{issue}</p>}
      <div className="skc-pair skc-head">
        <small>Read only</small>
        <Button
          variant="primary"
          disabled={
            !selection.ids.length ||
            !who ||
            (!!groupName && !member && !isAgent) ||
            (!isAgent && !/^\S+@\S+\.\S+$/.test(email.trim()))
          }
          onClick={() => {
            fail('')
            open(true)
          }}
        >
          Review access
        </Button>
      </div>
      {review && who && (
        <GrantReview
          who={isAgent ? who : who + ' · ' + email}
          agent={isAgent}
          selection={{ ...selection, ...priorChoices(grants) }}
          recipient={isAgent ? { agent } : { name, email: email.trim() }}
          close={() => open(false)}
          confirm={confirm}
          label={isAgent ? 'Share collections' : prior ? 'Update access' : 'Create invitation'}
          busy={busy}
          error={issue}
        />
      )}
    </>
  )
}
