import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import {
  Command,
  CommandResult,
  Flag,
  type CommandArgs,
  type CommandDescription,
  type InferParams,
} from '#commands/mod.ts'
import { DIR_USER_DATA } from '#config'
import { requestBroker } from '#lib/agents/broker/client.ts'
import { terminalGuest } from '#lib/agents/terminal/mod.ts'
import { parseMajorToMinor } from '#lib/money/format.ts'
import { createPrivacyConnectionHost } from '#lib/money/providers.ts'
import { createMoneyStore } from '#lib/money/store.ts'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'

const params = {
  limits: Flag.bool('Show current purchasing limits instead of buying', { optional: true }),
  status: Flag.string('Check status of an existing order reference'),
  url: Flag.string('HTTPS product or checkout URL'),
  product: Flag.string('Product name'),
  seller: Flag.string('Merchant or store name'),
  variant: Flag.string('Optional variant (size, color)'),
  price: Flag.string('Unit item price in USD (e.g. 29.99)'),
  shipping: Flag.string('Optional shipping cost in USD (e.g. 5.00)'),
  tax: Flag.string('Optional tax in USD (e.g. 2.40)'),
  quantity: Flag.number('Item quantity (default 1)'),
  recipient: Flag.string('Delivery label, e.g. "Jane Doe → Home"'),
  requestId: Flag.string('Optional idempotent request key'),
}

type Params = InferParams<typeof params>

export default class MoneyBuy extends Command {
  static override description: CommandDescription = {
    name: 'money:buy',
    description: 'Buy an item or check purchasing limits via Sky Money and Privacy.com',
    params,
  }

  async run({ args: flags, context }: CommandArgs<Params>): Promise<CommandResult> {
    if (terminalGuest()) {
      if (flags.limits) {
        const res = await requestBroker({ op: 'purchasing.capabilities' })
        context.output.log(JSON.stringify(res, null, 2))
        return res.ok ? CommandResult.success(res) : CommandResult.fail(res.message)
      }
      if (flags.status) {
        const res = await requestBroker({ op: 'purchasing.status', orderRef: flags.status })
        context.output.log(JSON.stringify(res, null, 2))
        return res.ok ? CommandResult.success(res) : CommandResult.fail(res.message)
      }
      if (!flags.url || !flags.product || !flags.seller || !flags.price) {
        return CommandResult.fail('Provide --url, --product, --seller, and --price (or --limits / --status).')
      }
      const itemMinor = parseMajorToMinor(flags.price, 'USD')
      if (itemMinor === null || itemMinor <= 0) return CommandResult.fail('Enter a valid positive --price.')
      const shippingMinor = flags.shipping ? (parseMajorToMinor(flags.shipping, 'USD') ?? 0) : 0
      const taxMinor = flags.tax ? (parseMajorToMinor(flags.tax, 'USD') ?? 0) : 0
      const res = await requestBroker({
        op: 'purchasing.buy',
        requestId: flags.requestId ?? `cli-${randomUUID().slice(0, 12)}`,
        listing: {
          url: flags.url,
          seller: flags.seller,
          product: flags.product,
          ...(flags.variant ? { variant: flags.variant } : {}),
          quantity: flags.quantity ?? 1,
          observedPrice: { currency: 'USD', minor: itemMinor },
        },
        shippingMinor,
        taxMinor,
        ...(flags.recipient ? { recipientLabel: flags.recipient } : {}),
      })
      context.output.log(JSON.stringify(res, null, 2))
      return res.ok ? CommandResult.success(res) : CommandResult.fail(res.message)
    }

    const store = createMoneyStore({
      dataDir: path.join(DIR_USER_DATA, 'money'),
      privacy: createPrivacyConnectionHost(new KeychainSecretsProvider()),
    })
    if (flags.status) {
      const order = await store.checkOrderStatus(flags.status)
      context.output.log(JSON.stringify(order, null, 2))
      return CommandResult.success(order)
    }
    if (!flags.product || !flags.seller || !flags.price) {
      return CommandResult.fail('Provide --product, --seller, and --price (plus optional --url).')
    }
    const itemMinor = parseMajorToMinor(flags.price, 'USD')
    if (itemMinor === null || itemMinor <= 0) return CommandResult.fail('Enter a valid positive --price.')
    const shippingMinor = flags.shipping ? (parseMajorToMinor(flags.shipping, 'USD') ?? 0) : 0
    const taxMinor = flags.tax ? (parseMajorToMinor(flags.tax, 'USD') ?? 0) : 0
    const order = await store.proposePurchase({
      requestId: flags.requestId ?? `cli-${randomUUID().slice(0, 12)}`,
      source: { kind: 'owner', label: 'CLI' },
      listing: {
        url: flags.url,
        seller: flags.seller,
        product: flags.product,
        variant: flags.variant,
        quantity: flags.quantity ?? 1,
        observedPrice: { currency: 'USD', minor: itemMinor },
      },
      shippingMinor,
      taxMinor,
      recipientLabel: flags.recipient,
    })
    context.output.log(JSON.stringify(order, null, 2))
    return CommandResult.success(order)
  }
}
