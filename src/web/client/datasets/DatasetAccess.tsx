import { Button, NativeSelect } from '@mantine/core'
import { useState } from 'react'
import type { DatasetInfo } from '#lib/datasets/protocol.ts'
import { inPlace } from '../shell/inPlace.ts'
import { ownerName, ref, sameAgent } from './api.ts'
import { DatasetGrant } from './DatasetGrant.tsx'
import type { AccessControl } from './useCatalog.ts'

export function DatasetAccess({
  dataset,
  control,
  navigate,
}: {
  dataset: DatasetInfo
  control: AccessControl
  navigate: (path: string) => void
}) {
  const { catalog, busy, edit } = control
  const agents = catalog.agents ?? []
  const [to, setTo] = useState('')
  const target = agents.find((a) => a.registration === to)
  const owner = ownerName(dataset, catalog)
  return (
    <>
      <h2>Owner</h2>
      <p>{owner} · You always keep access. Removing an agent leaves its records here.</p>
      {dataset.provider !== 'tracking' && (dataset.owner || agents.length > 0) && (
        <div className="sky-ds-line">
          <NativeSelect
            aria-label="New owner"
            value={to}
            onChange={(e) => setTo(e.currentTarget.value)}
            data={[
              { value: '', label: 'Choose a new owner' },
              ...(dataset.owner ? [{ value: 'me', label: 'You' }] : []),
              ...agents
                .filter((a) => !sameAgent(dataset.owner, a))
                .map((a) => ({ value: a.registration, label: a.name })),
            ]}
          />
          <Button
            variant="secondary"
            disabled={busy || (!target && to !== 'me')}
            onClick={() => {
              if (
                !window.confirm(
                  'Transfer “' +
                    dataset.name +
                    '” to ' +
                    (target?.name ?? 'you') +
                    '? The new owner gets full editing access. The former agent owner loses access.',
                )
              )
                return
              void edit({
                op: 'transfer',
                agent: target ? ref(target) : null,
                id: dataset.id,
                version: catalog.version,
              })
              setTo('')
            }}
          >
            Transfer ownership
          </Button>
        </div>
      )}
      <h2>Agent Access</h2>
      {agents.length ? (
        <p>Check an agent to share all records. “Ask each time” sends a proposal to Needs You before any change.</p>
      ) : (
        <p>
          Create an agent in{' '}
          <a href="/agents" onClick={(e) => inPlace(e, () => navigate('/agents'))}>
            Agents
          </a>{' '}
          to share this dataset.
        </p>
      )}
      {agents.map((agent) => (
        <DatasetGrant key={agent.registration} label={agent.name} agent={agent} dataset={dataset} control={control} />
      ))}
    </>
  )
}
