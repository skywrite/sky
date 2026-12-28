import { ActionIcon, Button, Checkbox, Modal, Switch, TextInput } from '@mantine/core'
import { useState } from 'react'
import { SourceSchema, type Workstream, type WorkstreamRecord } from '#lib/workstreams/types.ts'

export function DetailsEditor({
  item,
  busy,
  onClose,
  onSave,
}: {
  item: WorkstreamRecord
  busy: boolean
  onClose: () => void
  onSave: (patch: Partial<Workstream>) => void
}) {
  const [people, setPeople] = useState(item.stakeholders)
  const [metrics, setMetrics] = useState(item.metrics)
  const [sources, setSources] = useState(item.sources)
  return (
    <Modal opened onClose={onClose} title="Details That Help the Work" size="xl">
      <div className="sky-workstream-edit">
        <p>Add what is useful now. These details can develop over time.</p>
        <section>
          <h3>Stakeholders</h3>
          {people.map((person, index) => (
            <div className="sky-workstream-edit-card" key={person.id}>
              <div className="sky-workstream-row">
                <TextInput
                  label="Name"
                  value={person.name}
                  onChange={(event) => {
                    const name = event.currentTarget.value
                    setPeople(people.map((value, offset) => (offset === index ? { ...value, name } : value)))
                  }}
                />
                <ActionIcon
                  aria-label="Remove stakeholder"
                  onClick={() => setPeople(people.filter((_, offset) => offset !== index))}
                >
                  ×
                </ActionIcon>
              </div>
              <div className="sky-workstream-form-grid">
                <TextInput
                  label="Role"
                  placeholder="Approver, contributor, informed…"
                  value={person.role}
                  onChange={(event) => {
                    const role = event.currentTarget.value
                    setPeople(people.map((value, offset) => (offset === index ? { ...value, role } : value)))
                  }}
                />
                <TextInput
                  label="Contact, if useful"
                  value={person.contact}
                  onChange={(event) => {
                    const contact = event.currentTarget.value
                    setPeople(people.map((value, offset) => (offset === index ? { ...value, contact } : value)))
                  }}
                />
              </div>
            </div>
          ))}
          <Button
            size="sm"
            onClick={() => setPeople([...people, { id: crypto.randomUUID(), name: '', role: '', contact: '' }])}
          >
            ＋ Stakeholder
          </Button>
        </section>
        <section>
          <h3>Metrics</h3>
          {metrics.map((metric, index) => (
            <div className="sky-workstream-edit-card" key={metric.id}>
              <div className="sky-workstream-row">
                <TextInput
                  label="What are you measuring?"
                  value={metric.name}
                  onChange={(event) => {
                    const name = event.currentTarget.value
                    setMetrics(metrics.map((value, offset) => (offset === index ? { ...value, name } : value)))
                  }}
                />
                <ActionIcon
                  aria-label="Remove metric"
                  onClick={() => setMetrics(metrics.filter((_, offset) => offset !== index))}
                >
                  ×
                </ActionIcon>
              </div>
              <div className="sky-workstream-form-grid">
                {(['current', 'target', 'unit'] as const).map((field) => (
                  <TextInput
                    key={field}
                    label={field === 'current' ? 'Current' : field === 'target' ? 'Target' : 'Unit'}
                    value={metric[field]}
                    onChange={(event) => {
                      const text = event.currentTarget.value
                      setMetrics(
                        metrics.map((value, offset) => (offset === index ? { ...value, [field]: text } : value)),
                      )
                    }}
                  />
                ))}
              </div>
            </div>
          ))}
          <Button
            size="sm"
            onClick={() =>
              setMetrics([...metrics, { id: crypto.randomUUID(), name: '', target: '', current: '', unit: '' }])
            }
          >
            ＋ Metric
          </Button>
        </section>
        <section>
          <h3>Sources</h3>
          <p className="sky-workstream-hint">Link notebook documents that provide context for this project.</p>
          {sources.map((source, index) => (
            <div className="sky-workstream-edit-card" key={source.id}>
              <div className="sky-workstream-row">
                <TextInput
                  label="Notebook file"
                  value={source.path}
                  placeholder="Path to a document in your notebook"
                  onChange={(event) => {
                    const path = event.currentTarget.value
                    setSources(sources.map((value, offset) => (offset === index ? { ...value, path } : value)))
                  }}
                />
                <ActionIcon
                  aria-label="Remove source"
                  onClick={() => setSources(sources.filter((_, offset) => offset !== index))}
                >
                  ×
                </ActionIcon>
              </div>
              <TextInput
                label="Label"
                value={source.label}
                onChange={(event) => {
                  const label = event.currentTarget.value
                  setSources(sources.map((value, offset) => (offset === index ? { ...value, label } : value)))
                }}
              />
              <Switch
                label="Contains sensitive information"
                checked={source.sensitive}
                onChange={(event) => {
                  const sensitive = event.currentTarget.checked
                  setSources(sources.map((value, offset) => (offset === index ? { ...value, sensitive } : value)))
                }}
              />
              {people.some((person) => person.name.trim()) && (
                <div className="sky-workstream-source-permissions">
                  <strong>Whose input is in this source?</strong>
                  {people
                    .filter((person) => person.name.trim())
                    .map((person) => (
                      <Checkbox
                        key={person.id}
                        label={person.name}
                        checked={(source.stakeholderIds ?? []).includes(person.id)}
                        onChange={(event) => {
                          const stakeholderIds = event.currentTarget.checked
                            ? [...(source.stakeholderIds ?? []), person.id]
                            : (source.stakeholderIds ?? []).filter((id) => id !== person.id)
                          setSources(
                            sources.map((value, offset) => (offset === index ? { ...value, stakeholderIds } : value)),
                          )
                        }}
                      />
                    ))}
                </div>
              )}
            </div>
          ))}
          <Button
            size="sm"
            onClick={() => setSources([...sources, SourceSchema.parse({ id: crypto.randomUUID(), path: ' ' })])}
          >
            ＋ Source
          </Button>
        </section>
        <Button
          variant="primary"
          disabled={busy}
          onClick={() =>
            onSave({
              stakeholders: people.filter((value) => value.name.trim()),
              metrics: metrics.filter((value) => value.name.trim()),
              sources: sources.filter((value) => value.path.trim()),
            })
          }
        >
          Save details
        </Button>
      </div>
    </Modal>
  )
}
