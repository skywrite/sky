import { digest } from '../files.ts'
import { LocalBlock } from '../mac/protocol.ts'
import {
  inputVerbs,
  type Observation,
  type Control,
  type Condition,
  type DesktopCommand,
  type Step,
  type Mode,
} from './contract.ts'

// The planner sees structure first. Keep the full view local for identity checks and receipts.
export function decisionView(view: Observation, requested: number[]): Observation {
  return {
    ...view,
    controls: view.controls.map((item) => {
      if (requested.includes(item.ref)) return item
      const { value, ...metadata } = item
      if (
        ['AXCheckBox', 'AXSlider', 'AXScrollBar', 'AXIncrementor', 'AXRadioButton'].includes(item.role) &&
        value !== undefined &&
        /^-?\d+(\.\d+)?$/.test(value)
      )
        return item
      if (['AXStaticText', 'AXCell', 'AXTextArea', 'AXTextField'].includes(item.role) && value && item.label === value)
        return { ...metadata, label: 'Text ' + item.ref }
      return metadata
    }),
  }
}

export function match(view: Observation, expected: Condition) {
  if (expected.app && expected.app !== view.app) return
  const rows = view.controls.filter(
    (c) =>
      c.label === expected.label &&
      (expected.role === undefined || c.role === expected.role) &&
      (expected.parent === undefined || c.parent === expected.parent),
  )
  if (rows.length !== 1 || view.truncated) return
  const row = rows[0]!
  if (
    (expected.value === undefined || row.value === expected.value) &&
    (expected.selected === undefined || row.selected === expected.selected) &&
    (expected.focused === undefined || row.focused === expected.focused)
  )
    return row
}

function identity(c: Control): Condition {
  return { role: c.role, label: c.label, parent: c.parent }
}
export function describe(c: Control) {
  const name = (c.parent ? c.parent + ' / ' : '') + c.label
  return (
    name +
    (c.value !== undefined && c.value !== c.label ? ' = ' + c.value : '') +
    (c.selected === undefined ? '' : c.selected ? ' (selected)' : ' (unselected)')
  )
}
export function safeStep(view: Observation, action: DesktopCommand, mode: Mode): Step {
  const item = view.controls.find((c) => c.ref === action.ref)
  if (
    !item ||
    !item.enabled ||
    !item.actions.includes(action.verb) ||
    mode === 'inspect' ||
    (inputVerbs.has(action.verb) && mode !== 'foreground')
  )
    throw new LocalBlock('This action is unavailable on the selected control. Check the window and control mode.')
  if (match(view, identity(item)) !== item)
    throw new LocalBlock('The requested control is ambiguous or the view is incomplete. Choose a more specific window.')
  if (
    /\b(send|publish|share|sign|delete|remove|trash|purchase|buy|pay|transfer|allow|install|execute|password|passkey|submit|erase|upload|security|permission|token|secret|verification|run script)\b/i.test(
      [item.label, item.parent].join(' '),
    )
  )
    throw new LocalBlock('This control needs a dedicated tool or manual review in the app. No input was issued.')
  if (action.verb === 'replace' && (item.value === undefined || !['AXTextField', 'AXTextArea'].includes(item.role)))
    throw new LocalBlock('This field cannot be edited safely.')
  return { view, control: item, action }
}

export function postcondition({ control: c, action: a, view }: Step) {
  const id = identity(c)
  const expected: Condition | undefined =
    a.verb === 'replace' ? { ...id, value: a.text } : a.verb === 'select' ? { ...id, selected: true } : a.after
  if ((a.verb === 'nextField' || a.verb === 'previousField') && expected?.focused !== true)
    throw new LocalBlock('A keyboard navigation step must identify the field that will receive focus.')
  if (expected && ((expected.app && expected.app !== view.app) || match(view, expected)))
    throw new LocalBlock(
      'The requested check is already true or outside this window. Inspect the current state before continuing.',
    )
  if (!expected && !['scrollUp', 'scrollDown', 'increment', 'decrement'].includes(a.verb))
    throw new LocalBlock('The next effect has no independent check. Complete this step in the app.')
  if (!expected && !Number.isFinite(Number(c.value)))
    throw new LocalBlock('This control does not expose a numeric value.')
  return expected
}
export function verifyChange(current: Observation, { view, control: c, action }: Step, expected?: Condition) {
  if (current.scope !== view.scope || current.token === view.token) return
  if (expected) return match(current, expected)
  const row = match(current, identity(c))
  if (!row || !Number.isFinite(Number(row.value))) return
  const direction = ['scrollUp', 'decrement'].includes(action.verb) ? -1 : 1
  return (Number(row.value) - Number(c.value)) * direction > 0 ? row : undefined
}

// A later process can inspect an exact expected state without saving labels, prompts, or values.
const fields = ['role', 'parent', 'value', 'selected', 'focused'] as const
function fingerprint(view: Observation, c: Condition, mask: number) {
  return digest(JSON.stringify([view.scope, c.label, ...fields.flatMap((key, i) => (mask & (1 << i) ? [c[key]] : []))]))
}
export function recoveryProof(view: Observation, c: Condition) {
  const mask = fields.reduce((n, key, i) => (c[key] === undefined ? n : n | (1 << i)), 0)
  return mask + '-' + fingerprint(view, c, mask)
}
export function provesRecovery(view: Observation, proof?: string) {
  if (view.truncated || !proof || !/^\d{1,2}-[0-9a-f]{64}$/.test(proof)) return false
  const [bits, hash] = proof.split('-')
  const mask = Number(bits)
  const hits = view.controls.filter((c) => fingerprint(view, c, mask) === hash)
  if (hits.length !== 1) return false
  const item = hits[0]!
  return (
    match(view, {
      label: item.label,
      role: mask & 1 ? item.role : undefined,
      parent: mask & 2 ? item.parent : undefined,
    }) === item
  )
}
