import { spyOn } from 'bun:test'
import { asSchema } from 'ai'
import { assert, test } from '#test'
import * as broker from '../broker/client.ts'
import * as guest from '../managedGuest.ts'
import { defaultWorkPolicy } from '../workPolicy.ts'
import { createTerminalTools } from './mod.ts'

/** The tools chat registers in a managed VM whose owner reviews every order, with a broker that only records. */
async function withTools(
  check: (tools: ReturnType<typeof createTerminalTools>, sent: () => unknown[]) => Promise<void>,
) {
  const managed = spyOn(guest, 'managedGuest').mockReturnValue(true)
  const policy = spyOn(guest, 'workPolicy').mockReturnValue({ ...defaultWorkPolicy, automaticCheckout: false })
  const requests = spyOn(broker, 'requestBroker').mockResolvedValue({ ok: true, message: 'Recorded.' })
  try {
    await check(createTerminalTools(), () => requests.mock.calls.map(([request]) => request))
  } finally {
    requests.mockRestore()
    policy.mockRestore()
    managed.mockRestore()
  }
}

test('Every terminal tool offered to chat has a provider-compatible schema', async () => {
  await withTools(async (tools) => {
    const invalid: string[] = []
    for (const [name, item] of Object.entries(tools)) {
      const root = await asSchema(item.inputSchema).jsonSchema
      if (root.type !== 'object' || root.oneOf || root.anyOf || root.allOf || /\\[pP]\{/.test(JSON.stringify(root)))
        invalid.push(name)
    }
    assert({
      given: 'the terminal tools offered to chat',
      should: 'use object roots and omit Unicode property escapes that OpenAI rejects',
      actual: { purchasing: 'buy_item' in tools, invalid },
      expected: { purchasing: true, invalid: [] },
    })
    const broker = asSchema(tools.agent_broker!.inputSchema)
    const accepts = async (query: string) =>
      (
        await broker.validate!({
          request: { op: 'folder.list', folder: '00000000-0000-4000-8000-000000000001', query },
        })
      ).success
    assert({
      given: 'a folder search with and without hidden characters',
      should: 'still validate the query locally',
      actual: [await accepts('Café'), await accepts('Ca\u200bfé')],
      expected: [true, false],
    })
  })
})

test('The registered chat purchasing tool validates strictly and sends the inner request', async () => {
  await withTools(async (tools, sent) => {
    const { inputSchema, execute } = tools.buy_item!
    const listing = {
      action: 'buy',
      url: 'https://example.org/lamp',
      product: 'Lamp',
      seller: 'Example',
      itemCents: 2400,
      requestId: 'lamp-1',
    }
    const inputs = {
      limits: { request: { action: 'limits' } },
      buy: { request: listing },
      flat: { action: 'limits' },
      'unknown field in request': { request: { action: 'limits', extra: 1 } },
      'missing listing': { request: { action: 'buy' } },
      'unknown field beside request': { request: { action: 'limits' }, extra: 1 },
    }
    const accepted: string[] = []
    for (const [name, input] of Object.entries(inputs)) {
      const parsed = await asSchema(inputSchema).validate!(input)
      if (!parsed.success) continue
      accepted.push(name)
      await execute!(parsed.value, { toolCallId: name, messages: [], context: {} })
    }
    assert({
      given: 'wrapped and malformed calls while the owner reviews every order',
      should: 'accept only the wrapped ones, fill in the defaults and downgrade the purchase to a proposal',
      actual: { accepted, sent: sent() },
      expected: {
        accepted: ['limits', 'buy'],
        sent: [
          { op: 'purchasing.capabilities' },
          {
            op: 'purchasing.propose',
            requestId: 'lamp-1',
            listing: {
              url: listing.url,
              seller: 'Example',
              product: 'Lamp',
              quantity: 1,
              observedPrice: { currency: 'USD', minor: 2400 },
            },
          },
        ],
      },
    })
  })
})
