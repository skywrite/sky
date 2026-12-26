import process from 'node:process'
import { createInterface } from 'node:readline'
import { collectMessage } from '#lib/involvement/collect.ts'
import { createPrivacyConnectionHost } from '#lib/money/providers.ts'
import { createMoneyStore } from '#lib/money/store.ts'
import { KeychainSecretsProvider } from '#lib/secrets/KeychainSecretsProvider.ts'
import { createAgentsHost } from '../host.ts'
import { connect } from '../software/channel.ts'
import type { Binding } from '../software/connection.ts'
import { broker } from './dispatch.ts'

const input = createInterface({ input: process.stdin })
input.once('line', async (line) => {
  const binding = JSON.parse(line) as Binding
  const { owner, roots, binary, moneyDir } = binding
  const host = createAgentsHost({ DIR_SKY_LOCAL: owner, agentRoots: () => roots })
  const money = moneyDir
    ? createMoneyStore({ dataDir: moneyDir, privacy: createPrivacyConnectionHost(new KeychainSecretsProvider()) })
    : undefined
  const service = broker(host, binding, undefined, undefined, money)
  const channel = await connect(
    binary,
    roots,
    async (body) => {
      process.stdout.write('B')
      try {
        // Internal delivery, separate from model-facing account and purchase tools.
        if (body && typeof body === 'object' && 'op' in body && body.op === 'review.collect')
          return { review: await collectMessage(host, binding, body) }
        return await service.request(body)
      } finally {
        process.stdout.write('E')
      }
    },
    () => {
      input.close()
      process.stdin.destroy()
    },
    () => process.stdout.write('R'),
    'broker',
  )
  if (process.stdin.readableEnded) channel.stop()
  else input.once('close', channel.stop)
})
