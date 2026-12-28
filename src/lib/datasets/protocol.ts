import { z } from 'zod'

const name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  // OpenAI rejects Unicode property escapes in tool schemas. Keep this check local to Zod.
  .refine((value) => !/\p{C}/u.test(value), 'Use a single line without control characters.')
export const columnName = name.refine(
  (n) => !['__proto__', 'constructor', 'prototype', 'rowid', 'oid', '_rowid_'].includes(n.toLowerCase()),
  'Choose a different column name.',
)
export const columnSchema = z.strictObject({
  name: columnName,
  type: z.enum(['text', 'number', 'date']),
  unit: name.optional(),
})
export type Column = z.infer<typeof columnSchema>
export const columnsSchema = z
  .array(columnSchema)
  .min(1, 'Add at least one column.')
  .max(100, 'A dataset can have up to 100 columns.')
  .refine(
    (cols) => new Set(cols.map((c) => c.name.toLowerCase())).size === cols.length,
    'Choose distinct column names.',
  )
export const datasetId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/)
const cell = z.union([
  z
    .string()
    .max(10000)
    .regex(/^[^\0]*$/),
  z.number().finite(),
  z.null(),
])
export const fields = z.record(columnName, cell)
export type Values = z.infer<typeof fields>
export type Row = { key: string; values: Values }
export const DATASET_PAGE_BYTES = 256_000
export const version = z.string().regex(/^[a-f0-9]{64}$/)
const scope = { id: datasetId }
const filter = z.strictObject({
  column: columnName,
  op: z.enum(['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'contains']),
  value: cell,
})
const page = {
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  revision: version.optional().describe('Pin the revision from the first page to avoid mixed results.'),
}
const where = { ...scope, ...page, filters: z.array(filter).max(12).optional() }
export const queryInput = z.strictObject({
  ...where,
  columns: z.array(columnName).min(1).max(100).optional(),
  sort: columnName.optional(),
  descending: z.boolean().optional(),
})
export const aggregateInput = z.strictObject({
  ...where,
  fn: z.enum(['count', 'sum', 'avg', 'min', 'max']),
  column: columnName.optional(),
  groupBy: columnName.optional(),
})
export const sqlInput = z.strictObject({ ...scope, ...page, sql: z.string().trim().min(1).max(2000) })
export const readAction = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list') }),
  z.strictObject({ op: z.literal('describe'), ...scope }),
  queryInput.extend({ op: z.literal('query') }),
  aggregateInput.extend({ op: z.literal('aggregate') }),
  sqlInput.extend({ op: z.literal('sql') }),
])
export const viewQuery = z.discriminatedUnion('op', [
  queryInput.extend({ op: z.literal('query') }),
  aggregateInput.extend({ op: z.literal('aggregate') }),
])
export type ViewQuery = z.infer<typeof viewQuery>
export type ReadAction = z.infer<typeof readAction>
const operation = {
  operationId: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,100}$/)
    .describe('Unique key for this change. Reuse it only for an exact retry.'),
}
const target = { ...scope, ...operation, revision: version.describe('Current dataset revision from a read.') }
const key = z.string().min(1).max(128)
const title = { name, description: z.string().trim().max(1200).optional() }
export const createInput = z.strictObject({
  ...title,
  ...operation,
  provider: z.enum(['sqlite', 'csv']),
  columns: columnsSchema,
  storage: z.enum(['data', 'state']).optional(),
})
export const appendInput = z.strictObject({ ...target, values: fields })
export const updateInput = appendInput.extend({ key })
export const deleteInput = z.strictObject({ ...target, key })
export const schemaInput = z.strictObject({ ...target, column: columnSchema })
export const mutation = z.discriminatedUnion('op', [
  appendInput.extend({ op: z.literal('append') }),
  updateInput.extend({ op: z.literal('update') }),
  deleteInput.extend({ op: z.literal('delete') }),
  schemaInput.extend({ op: z.literal('schema') }),
])
export const createAction = createInput.extend({ op: z.literal('create') })
export const datasetAction = z.discriminatedUnion('op', [...readAction.options, createAction, ...mutation.options])
export type Mutation = z.infer<typeof mutation>
export type DatasetAction = z.infer<typeof datasetAction>
export type DatasetWrite = Extract<DatasetAction, { operationId: string }>
export type DatasetChange = { op: 'dataset'; request: Mutation }
export const importInput = z
  .strictObject({
    ...title,
    ...operation,
    file: z.string().min(1).max(500).optional(),
    csv: z.string().min(1).max(12_000_000).optional(),
  })
  .refine((v) => Boolean(v.csv) !== Boolean(v.file), 'Choose a CSV file or paste CSV data.')
const mode = z.enum(['allow', 'review', 'off'])
export const rights = z.strictObject({ read: z.boolean(), append: mode, update: mode, delete: mode, schema: mode })
export type Rights = z.infer<typeof rights>
export const noAccess: Rights = { read: false, append: 'off', update: 'off', delete: 'off', schema: 'off' }
export const readOnly: Rights = { ...noAccess, read: true }
export const full: Rights = { read: true, append: 'allow', update: 'allow', delete: 'allow', schema: 'allow' }
export const agentRef = z.strictObject({ key: z.string().min(1).max(100), registration: z.string().min(1).max(128) })
export type AgentRef = z.infer<typeof agentRef>
export const policyEdit = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('grant'), ...scope, agent: agentRef, rights, version }),
  z.strictObject({ op: z.literal('transfer'), ...scope, agent: agentRef.nullable(), version }),
  z.strictObject({ op: z.literal('creation'), agent: agentRef, enabled: z.boolean(), version }),
])
export type PolicyEdit = z.infer<typeof policyEdit>
export type Grant = { agent: AgentRef; rights: Rights }
export type DatasetInfo = {
  id: string
  name: string
  description: string
  provider: 'sqlite' | 'csv' | 'tracking'
  storage: 'data' | 'state'
  owner: AgentRef | null
  source?: string
  access: Rights
  grants?: Grant[]
}
export type Catalog = {
  datasets: DatasetInfo[]
  warnings: string[]
  version: string
  creation: AgentRef[]
  agents?: (AgentRef & { name: string })[]
}
export type HistoryEntry = { id: string; at: string; actor: string; action: string; canUndo: boolean }
export type Page = {
  dataset: DatasetInfo
  revision: string
  columns: Column[]
  total: number
  rows: Row[]
  matched: number
  next?: number
  warnings: string[]
  history?: HistoryEntry[]
  from?: string
  through?: string
  updated?: string
}
export type Receipt = { id: string; changeId: string; message: string }
export type DatasetResult = Catalog | Page | Receipt
export const mutationLabel: Record<Mutation['op'], string> = {
  append: 'Add a row',
  update: 'Edit a row',
  delete: 'Delete a row',
  schema: 'Add a column',
}
export function changeDetails(input: Mutation, before?: string) {
  return [
    before && 'Current values\n' + before,
    mutationLabel[input.op],
    'key' in input ? 'Row ' + input.key : '',
    'values' in input
      ? JSON.stringify(input.values, null, 2)
      : input.op === 'schema'
        ? JSON.stringify(input.column, null, 2)
        : '',
  ]
    .filter(Boolean)
    .join('\n')
}
