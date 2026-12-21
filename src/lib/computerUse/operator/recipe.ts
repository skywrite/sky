import { z } from 'zod'
import { digest } from '../files.ts'
import { LocalBlock } from '../mac/protocol.ts'
import { match, postcondition } from './checks.ts'
import type { Condition, Control, Decision, Observation, Step } from './contract.ts'

const slot = z.number().int().min(0).max(7)
const locator = z.string().regex(/^[a-f0-9]{64}$/)
const operation = z.discriminatedUnion('verb', [
  z.strictObject({ verb: z.literal('replace'), role: z.enum(['AXTextField', 'AXTextArea']), locator, slot }),
  z.strictObject({ verb: z.literal('select'), role: z.literal('AXRow'), locator, slot }),
  z.strictObject({ verb: z.literal('press'), role: z.literal('AXCheckBox'), locator, value: z.enum(['0', '1']) }),
])
export const recipe = z.strictObject({
  bundle: z.string().regex(/^[A-Za-z0-9.-]{2,160}$/),
  steps: z.array(operation).min(1).max(8),
})
export type Recipe = z.infer<typeof recipe>
type Operation = z.infer<typeof operation>
const key = (item: Control) =>
  digest(JSON.stringify([item.role, item.parent, item.role === 'AXRow' ? null : item.label]))
const changed = (i: number) =>
  new LocalBlock(
    'Step ' +
      (i + 1) +
      ' no longer has one matching control. Check the view and review a repaired version after a manual run.',
  )
const unsuitable = new LocalBlock(
  'Only fully checked field replacements, checkbox changes and row selections in one window can be saved. The completed task is unchanged.',
)

export function extractRecipe(steps: Step[], view: Observation, goals: Condition[]) {
  const inputs: string[] = []
  function parameter(value: string) {
    if (!inputs.includes(value)) inputs.push(value)
    return inputs.indexOf(value)
  }
  if (!steps.length || steps.some((s) => s.view.scope !== view.scope || s.control.visual)) throw unsuitable
  const controls: Control[] = []
  const labels: string[] = []
  const operations = steps.map((step) => {
    const { control, action } = step
    const identity = { role: control.role, parent: control.parent, label: control.label }
    const item = match(view, identity)
    const expected = postcondition(step)
    if (!item || !expected || match(view, expected) !== item || controls.includes(item)) throw unsuitable
    controls.push(item)
    const base = { role: item.role, locator: key(item), verb: action.verb }
    if (action.verb === 'replace' && action.text) {
      const slot = parameter(action.text)
      labels.push('Replace ' + item.label + ' with input ' + (slot + 1) + ' after local review. Verify exact text.')
      return { ...base, slot }
    }
    if (action.verb === 'select') {
      const slot = parameter(item.label)
      labels.push('Select the unique row named by input ' + (slot + 1) + '. Verify selection.')
      return { ...base, slot }
    }
    if (action.verb === 'press' && item.role === 'AXCheckBox' && (expected.value === '0' || expected.value === '1')) {
      labels.push(
        'Set ' + item.label + ' ' + (item.value === '1' ? 'on' : 'off') + ' after local review. Verify the checkbox.',
      )
      return { ...base, value: expected.value }
    }
    throw unsuitable
  })
  if (!goals.length || goals.some((goal) => !controls.some((item) => match(view, goal) === item))) throw unsuitable
  const definition = recipe.safeParse({ bundle: view.bundle, steps: operations })
  if (!definition.success) throw unsuitable
  return { definition: definition.data, labels }
}

function resolve(view: Observation, step: Operation, values: string[], index: number, allowMissing = false) {
  const hits = view.controls.filter(
    (c) => c.role === step.role && key(c) === step.locator && (step.verb !== 'select' || c.label === values[step.slot]),
  )
  if (!hits.length && allowMissing && step.verb === 'select') return
  const item = hits[0]
  if (!item || hits.length !== 1 || item.visual || view.truncated) throw changed(index)
  const id = { role: item.role, label: item.label, parent: item.parent }
  if (match(view, id) !== item) throw changed(index)
  const expected: Condition =
    step.verb === 'select'
      ? { ...id, selected: true }
      : { ...id, value: step.verb === 'press' ? step.value : values[step.slot] }
  return { item, expected }
}

export function previewRecipe(spec: Recipe, view: Observation, values: string[]) {
  if (spec.bundle !== view.bundle || view.truncated)
    throw new LocalBlock('Select the reviewed app and a complete view.')
  const n = 1 + Math.max(-1, ...spec.steps.map((s) => (s.verb === 'press' ? -1 : s.slot)))
  if (values.length !== n)
    throw new LocalBlock('Provide ' + n + ' text inputs for this version. Preview it again before any changes.')
  return spec.steps
    .map((step, i) => {
      // A search may reveal a row. Only resolve that row for dispatch after checking the search.
      const delayed =
        step.verb === 'select' && spec.steps.slice(0, i).some((s) => s.verb === 'replace' && s.slot === step.slot)
      const resolved = resolve(view, step, values, i, delayed)
      if (step.verb === 'select') return 'Select row “' + values[step.slot] + '” and verify its selection.'
      if (!resolved) throw changed(i)
      return step.verb === 'press'
        ? 'Check ' + resolved.item.label + ' is ' + (step.value === '1' ? 'on.' : 'off.')
        : 'Set ' + resolved.item.label + ' to “' + values[step.slot] + '” and check the value.'
    })
    .join(' ')
}

// Only fresh, exact matches can produce a command. A replay never accepts a model-supplied correction.
export function replayDecision(spec: Recipe, view: Observation, values: string[], completed: Set<number>): Decision {
  if (spec.bundle !== view.bundle) throw changed(0)
  const goals: Condition[] = []
  const refs: number[] = []
  for (const [i, step] of spec.steps.entries()) {
    const resolved = resolve(view, step, values, i)
    if (!resolved) throw changed(i)
    const { item, expected } = resolved
    if (!match(view, expected)) {
      if (completed.has(i)) throw changed(i)
      if (!item.enabled || !item.actions.includes(step.verb)) throw changed(i)
      return {
        kind: 'act',
        verb: step.verb,
        ref: item.ref,
        ...(step.verb === 'replace' ? { text: values[step.slot] } : {}),
        after: expected,
      }
    }
    completed.add(i)
    goals.push(expected)
    refs.push(item.ref)
  }
  return { kind: 'finish', goals, refs }
}
