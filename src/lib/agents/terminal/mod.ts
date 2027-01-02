import { randomUUID } from 'node:crypto'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { delegation } from '#lib/coding/harness.ts'
import { readSkyConfigFile } from '#shared/config/loader.ts'
import { brokerDescription, folderDescription, requestBroker } from '../broker/client.ts'
import { brokerOutput } from '../broker/output.ts'
import { brokerToolAction, type Action } from '../broker/protocol.ts'
import { diagnostic } from '../diagnostic.ts'
import { ModelRejection } from '../inference/rejection.ts'
import { managedGuest, workPolicy } from '../managedGuest.ts'
import { betweenUpdates } from '../software/activity.ts'
import { installDescription, requestPackages } from '../software/client.ts'
import { installRequest } from '../software/policy.ts'
import type { SoulScope } from '../soul.ts'
import type { TerminalResult } from './outcome.ts'

export function terminalGuest(): boolean {
  return managedGuest()
}

export const terminalMission = z.strictObject({
  objective: z
    .string()
    .trim()
    .min(1)
    .max(12000)
    .describe('A self-contained outcome or question for the terminal agent.'),
  context: z.string().trim().max(12000).optional().describe('Relevant facts, input paths and work already done.'),
  constraints: z
    .string()
    .trim()
    .max(4000)
    .optional()
    .describe('Scope and limits, including any read-only requirement.'),
  expectedOutcome: z.string().trim().max(4000).optional().describe('Deliverable, checks and evidence to return.'),
})

export type TerminalMission = z.infer<typeof terminalMission>
export type TerminalProgress = (text: string, observation?: { tool: string; failures: number }) => void
/** Host-selected context, outside the model's mission and the durable job journal. */
export type TerminalContext = { soul?: SoulScope; takeover?: 'codex' }
export type TerminalHarness = (
  mission: TerminalMission,
  signal: AbortSignal,
  progress?: TerminalProgress,
  /** Saves the work under this name until closeJob. Running the same name again continues it. */
  job?: string,
  context?: TerminalContext,
) => Promise<TerminalResult>

export const terminalDescription =
  'Delegate an objective to an autonomous agent with a terminal in your own virtual machine. ' +
  'It can investigate and repair local problems, manage user tools and services, process files, write programs and test local Sky fixes. ' +
  'For authorized public research it has a real Chromium browser on a virtual display. Ask it to open the public URL with read_public_page, follow links and report rendered evidence under its network policy. Keep queries free of private data. ' +
  'Give it the outcome even when you do not know the steps. It sees only your brief and its environment. ' +
  'If Codex is unavailable, Pi takes over the same mission automatically. Do not submit a duplicate mission. ' +
  'Use read-only investigation for questions. Respect the owner’s scope, approvals and privacy. ' +
  'Never bypass a refusal, access the parent notebook or authorize external actions through this tool. ' +
  'Review the returned evidence and outstanding issues before claiming success. Changes in the VM persist.'

export const delegateToTerminalAgent: TerminalHarness = async (mission, signal, progress, job, context) => {
  if (!terminalGuest()) throw new Error('Terminal delegation requires a managed Sky agent VM.')
  signal.throwIfAborted()
  const harness = readSkyConfigFile()?.parsed.agent?.harness ?? 'pi'
  const run = (harness === 'pi' || harness === 'codex') && delegation(harness)
  if (!run) throw new Error('The configured harness does not support guest assignments.')
  return betweenUpdates(() => run(terminalMission.parse(mission), signal, progress, job, context))
}

export async function installPackages(input: unknown, signal?: AbortSignal) {
  if (!terminalGuest()) throw new Error('Package installation requires a managed Sky agent VM.')
  return requestPackages(input, signal)
}

export const buyItemSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('limits') }),
  z.strictObject({
    action: z.enum(['propose', 'buy']),
    url: z
      .url({ protocol: /^https$/ })
      .max(2048)
      .describe('Exact HTTPS product or checkout URL.'),
    product: z.string().trim().min(1).max(256).describe('Product name.'),
    seller: z.string().trim().min(1).max(256).describe('Merchant or store name.'),
    variant: z.string().trim().min(1).max(256).optional().describe('Size, color, or variant if applicable.'),
    quantity: z.number().int().min(1).max(20).default(1),
    itemCents: z
      .number()
      .int()
      .min(1)
      .max(100_000_000)
      .describe('Unit item price in integer cents (e.g. 2999 for $29.99).'),
    shippingCents: z.number().int().min(0).max(10_000_000).optional().describe('Shipping cost in integer cents.'),
    taxCents: z.number().int().min(0).max(10_000_000).optional().describe('Estimated or live tax in integer cents.'),
    currency: z.string().trim().min(2).max(12).toUpperCase().default('USD'),
    recipientLabel: z.string().trim().min(1).max(256).optional().describe('Delivery label such as "Jane Doe → Home".'),
    requestId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9._:-]+$/)
      .optional()
      .describe('Stable retry key for idempotency.'),
  }),
  z.strictObject({
    action: z.literal('status'),
    orderRef: z.string().trim().min(1).max(160),
  }),
  z.strictObject({
    action: z.literal('receipt'),
    orderRef: z.string().trim().min(1).max(160),
  }),
])

export type BuyItemInput = z.infer<typeof buyItemSchema>

/** Model providers require an object at the root of a tool schema, so the union sits inside `request`. */
export const buyItemInput = z.strictObject({ request: buyItemSchema })

export function purchaseRequest(input: BuyItemInput, requestId: string, automatic: boolean): Action {
  if (input.action === 'limits') return { op: 'purchasing.capabilities' }
  if (input.action === 'status') return { op: 'purchasing.status', orderRef: input.orderRef }
  if (input.action === 'receipt') return { op: 'purchasing.receipt', orderRef: input.orderRef }
  const listing = {
    url: input.url,
    seller: input.seller,
    product: input.product,
    ...(input.variant ? { variant: input.variant } : {}),
    quantity: input.quantity,
    observedPrice: { currency: input.currency, minor: input.itemCents },
  }
  return {
    op: automatic && input.action === 'buy' ? 'purchasing.buy' : 'purchasing.propose',
    requestId,
    listing,
    ...(input.shippingCents !== undefined ? { shippingMinor: input.shippingCents } : {}),
    ...(input.taxCents !== undefined ? { taxMinor: input.taxCents } : {}),
    ...(input.recipientLabel ? { recipientLabel: input.recipientLabel } : {}),
  }
}

export const buyItemDescription =
  'Request approval for a purchase, buy items within your limits, or check purchasing permissions through the owner’s private Money broker and Privacy.com single-use cards. ' +
  'For a live app checkout use SKY_APP_PAYMENTS instead. Never create an order here for that same intent. ' +
  'Put the action and its fields inside request. ' +
  'Use action="limits" first to inspect your approval mode, remaining budget, and allowed stores. ' +
  'Use action="propose" for review without checkout whenever approval is requested. ' +
  'Use action="buy" with the exact HTTPS product/checkout URL, store, item name, and price in integer cents: ' +
  'if your rules allow automatic checkout for this purchase, Sky issues a single-use Privacy card and completes virtual-browser checkout; ' +
  'otherwise (when set to Approve every purchase or outside your automatic rules) Sky queues an approval request in Needs You and Money without charging anything. ' +
  'Use action="status" or action="receipt" to check an order without ever retrying a charge.'

export function createTerminalTools(progress?: (text: string) => void): ToolSet {
  if (!terminalGuest()) return {}
  const output = brokerOutput()
  const automatic = workPolicy().automaticCheckout
  return {
    agent_broker: tool({
      description: folderDescription + ' ' + brokerDescription,
      inputSchema: z.strictObject({ request: brokerToolAction }),
      execute: async ({ request }, options) => {
        if (!automatic && request.op === 'purchasing.purchase')
          return {
            ok: false,
            diagnostic: diagnostic('parent.broker', request.op, 'review'),
            message: 'The owner reviews every order in Money.',
          }
        const input = !automatic && request.op === 'purchasing.buy' ? { ...request, op: 'purchasing.propose' } : request
        return output.remember(options.toolCallId, await requestBroker(input, options.abortSignal))
      },
      toModelOutput: output.toModelOutput,
    }),
    buy_item: tool({
      description: buyItemDescription,
      inputSchema: buyItemInput,
      execute: ({ request }, options) => {
        const id = ('requestId' in request && request.requestId) || `buy-${randomUUID().slice(0, 12)}`
        return requestBroker(purchaseRequest(request, id, automatic), options.abortSignal)
      },
    }),
    install_packages: tool({
      description: installDescription,
      inputSchema: installRequest,
      execute: (input, options) => installPackages(input, options.abortSignal),
    }),
    delegate_to_terminal_agent: tool({
      description: terminalDescription,
      inputSchema: terminalMission,
      execute: async (mission: TerminalMission, execution?: { abortSignal?: AbortSignal }) => {
        const signal = execution?.abortSignal ?? new AbortController().signal
        try {
          const result = await delegateToTerminalAgent(mission, signal, progress)
          return { success: result.outcome === 'completed', ...result }
        } catch (error) {
          signal.throwIfAborted()
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Terminal delegation failed.',
            ...(error instanceof ModelRejection && { diagnostic: error.problem }),
            recovery: 'Inspect any partial changes in the VM before retrying.',
          }
        }
      },
    }),
  }
}
