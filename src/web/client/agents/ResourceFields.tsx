import { NumberInput, Select, SimpleGrid, Stack, Text } from '@mantine/core'
import { useState } from 'react'
import { budgetFields, planName, plans, type AgentPlan, type Resources } from '#lib/agents/resources.ts'

export function ResourceFields({
  plan,
  change,
  actual,
}: {
  plan: AgentPlan
  change: (plan: AgentPlan) => void
  actual?: Resources
}) {
  const [custom, setCustom] = useState(planName(plan) === 'Custom')
  const { machine, work } = plan
  const select = (name: string | null) => {
    setCustom(name === 'Custom')
    if (!name || !Object.hasOwn(plans, name)) return
    const choice = plans[name as keyof typeof plans]
    change({
      ...choice,
      machine: {
        ...choice.machine,
        storage: Math.max(choice.machine.storage, actual?.storage ?? 0),
        overlay: Math.max(choice.machine.overlay, actual?.overlay ?? 0),
      },
    })
  }
  return (
    <Stack gap="sm">
      <Select
        label="Machine preset"
        allowDeselect={false}
        data={[...Object.keys(plans), 'Custom']}
        value={custom ? 'Custom' : planName(plan)}
        onChange={select}
      />
      {custom || planName(plan) === 'Custom' ? (
        <SimpleGrid cols={2} spacing="sm">
          <NumberInput
            label="Virtual CPUs"
            min={1}
            max={32}
            allowDecimal={false}
            value={machine.cpus}
            onChange={(v) => change({ ...plan, machine: { ...machine, cpus: Number(v) } })}
          />
          <NumberInput
            label="Memory (GiB)"
            min={1}
            max={128}
            decimalScale={2}
            value={machine.memory / 1024}
            onChange={(v) => change({ ...plan, machine: { ...machine, memory: Math.round(Number(v) * 1024) } })}
          />
          <NumberInput
            label="Storage (GiB)"
            min={actual?.storage ?? 24}
            max={1024}
            allowDecimal={false}
            value={machine.storage}
            onChange={(v) => change({ ...plan, machine: { ...machine, storage: Number(v) } })}
          />
          <NumberInput
            label="Overlay (GiB)"
            min={actual?.overlay ?? 8}
            max={512}
            allowDecimal={false}
            value={machine.overlay}
            onChange={(v) => change({ ...plan, machine: { ...machine, overlay: Number(v) } })}
          />
        </SimpleGrid>
      ) : (
        <Text>
          {machine.cpus} vCPUs · {machine.memory / 1024} GiB RAM · {machine.storage} GiB storage · {machine.overlay} GiB
          overlay
        </Text>
      )}
      <Text size="sm" c="dimmed">
        Storage holds container data. The overlay holds Linux changes, including repository copies and builds. Both
        disks can only grow.
      </Text>
      <SimpleGrid cols={2} spacing="sm">
        <NumberInput
          label="Minutes per attempt"
          min={1}
          max={240}
          allowDecimal={false}
          value={work.minutes}
          onChange={(v) => change({ ...plan, work: { ...work, minutes: Number(v) } })}
        />
        <NumberInput
          label="Terminal missions per attempt"
          min={1}
          max={32}
          allowDecimal={false}
          value={work.missions}
          onChange={(v) => change({ ...plan, work: { ...work, missions: Number(v) } })}
        />
        {budgetFields.map(({ key, label, value, max }) => (
          <NumberInput
            key={key}
            label={label}
            min={1}
            max={max}
            allowDecimal={false}
            placeholder={value === undefined ? 'Unlimited' : undefined}
            value={work[key] ?? value ?? ''}
            onChange={(v) => change({ ...plan, work: { ...work, [key]: v === '' ? undefined : Number(v) } })}
          />
        ))}
      </SimpleGrid>
      <Text size="sm" c="dimmed">
        The agent saves progress between attempts. Leave daily limits blank for unlimited use. Each terminal mission
        handles one objective. Limits on model requests still apply.
      </Text>
    </Stack>
  )
}
