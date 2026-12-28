import { Checkbox, NativeSelect } from '@mantine/core'
import { noAccess, readOnly, type AgentRef, type DatasetInfo, type Rights } from '#lib/datasets/protocol.ts'
import { ref, sameAgent } from './api.ts'
import type { AccessControl } from './useCatalog.ts'

const actions = { append: 'Add rows', update: 'Edit rows', delete: 'Delete rows', schema: 'Add columns' }
const choices = [
  { value: 'off', label: 'Off' },
  { value: 'review', label: 'Ask each time' },
  { value: 'allow', label: 'Allow' },
]
export function DatasetGrant({
  agent,
  dataset,
  label,
  control,
}: {
  agent: AgentRef
  dataset: DatasetInfo
  label: string
  control: AccessControl
}) {
  const rights = dataset.grants?.find((g) => sameAgent(g.agent, agent))?.rights ?? noAccess
  const save = (value: Rights) =>
    control.edit({ op: 'grant', id: dataset.id, version: control.catalog.version, agent: ref(agent), rights: value })
  return (
    <div className="sky-ds-grant">
      {sameAgent(dataset.owner, agent) ? (
        <strong>{label} · Owner</strong>
      ) : (
        <>
          <Checkbox
            label={label}
            disabled={control.busy}
            checked={rights.read}
            onChange={(e) => void save(e.currentTarget.checked ? readOnly : noAccess)}
          />
          {rights.read && (
            <div className="sky-ds-options">
              {(Object.keys(actions) as (keyof typeof actions)[])
                .filter((key) => key !== 'schema' || dataset.provider !== 'tracking')
                .map((key) => (
                  <NativeSelect
                    key={key}
                    label={actions[key]}
                    disabled={control.busy}
                    data={choices}
                    value={rights[key]}
                    onChange={(e) => void save({ ...rights, [key]: e.currentTarget.value })}
                  />
                ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
