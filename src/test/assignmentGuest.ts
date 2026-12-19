// Built for the disposable evaluation VM. The host supplies a relay, never a provider key.
import process from 'node:process'
import { terminalMission } from '#lib/agents/terminal/mod.ts'
import { piSession } from '#lib/agents/terminal/pi.ts'
import { modelTransport, sharingModels } from '#shared/ai/sharedInference.ts'

if (process.platform !== 'linux' || !process.getuid?.() || !sharingModels())
  throw new Error('The evaluation worker requires an isolated Linux guest and inference channel.')
const { provider, model, mission } = JSON.parse(process.argv[2])
let usage
const result = await piSession(
  { provider, model, network: modelTransport() },
  '/home/sky/atlas',
  terminalMission.parse(mission),
  AbortSignal.timeout(180000),
  undefined,
  ({ tokens, cost }) => {
    usage = { tokens: tokens.total, estimatedUSD: cost }
  },
)
console.log(JSON.stringify({ result, usage }))
