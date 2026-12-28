import { Button, Checkbox } from '@mantine/core'
import type { AgentRef } from '#lib/datasets/protocol.ts'
import { inPlace } from '../shell/inPlace.ts'
import { ref, sameAgent } from './api.ts'
import { DatasetGrant } from './DatasetGrant.tsx'
import { useCatalog } from './useCatalog.ts'
import './DatasetsMain.css'

export function DatasetResources({
  agent,
  navigate,
}: {
  agent: AgentRef & { name: string }
  navigate: (to: string) => void
}) {
  const { catalog, error, busy, edit, reload } = useCatalog()
  return (
    <div className="sky-ds-resources">
      <p>
        Check a dataset to share its full history with {agent.name}. Choose which changes need your approval in Needs
        You.
      </p>
      {error && (
        <p role="alert">
          {error}{' '}
          <Button variant="subtle" onClick={reload}>
            Retry
          </Button>
        </p>
      )}
      {!catalog && busy && <p>Loading datasets…</p>}
      {catalog && (
        <>
          <Checkbox
            label="Allow creating and owning datasets"
            description="The agent can change its own tables. You keep access if the agent is removed."
            checked={catalog.creation.some((a) => sameAgent(a, agent))}
            disabled={busy}
            onChange={(e) =>
              void edit({
                op: 'creation',
                agent: ref(agent),
                version: catalog.version,
                enabled: e.currentTarget.checked,
              })
            }
          />
          {catalog.datasets.map((dataset) => (
            <DatasetGrant
              key={dataset.id}
              dataset={dataset}
              agent={agent}
              label={dataset.name}
              control={{ catalog, busy, edit }}
            />
          ))}
          {catalog.warnings.map((text) => (
            <p key={text}>{text}</p>
          ))}
          {!catalog.datasets.length && <p>No datasets yet. Create a table or connect a CSV to share it here.</p>}
        </>
      )}
      <a href="/datasets" onClick={(e) => inPlace(e, () => navigate('/datasets'))}>
        Open Datasets →
      </a>
    </div>
  )
}
