import { join } from 'node:path'
import { readJson, withProcessLock, writeJson } from '#lib/jobs/files.ts'
import { epochMillisecondsNow } from '#universal/dates/nbdt/mod.ts'
import { maxOpen, receipt, request, revisionOf, version, type Decision, type InvolvementRequest } from './protocol.ts'
import { reviewReplies, type Respondent } from './replies.ts'
import { checkSubmission } from './sky.ts'

interface Entry {
  version: string
  submitted: number
  title: string
  decision?: Decision
}
export type GuestRequests = ReturnType<typeof guestRequests>

// Private to the VM, including the owner's reply. A proposal can outlive its original worktree.
export function guestRequests(local: string, respondent?: Respondent) {
  const dir = join(local, 'involvement')
  const index = join(dir, 'requests.json')
  const list = async () => (await readJson<Entry[]>(index)) ?? []
  const file = (key: string) => join(dir, version.parse(key) + '.json')
  const isOpen = async (key: string) => (await list()).some((item) => item.version === key && !item.decision)
  const replies = respondent && reviewReplies(dir, isOpen, respondent)
  return {
    list,
    discuss: replies?.discuss,
    async pending() {
      return (await list()).filter((item) => !item.decision).map((item) => item.version)
    },
    async read(key: string) {
      if (!(await isOpen(key))) return
      const item = request.parse(await readJson(file(key)))
      if (revisionOf(item) !== key) throw new Error('The saved review changed. Submit the current fix again.')
      checkSubmission(item)
      return item
    },
    async submit(input: InvolvementRequest) {
      const item = request.parse(input)
      checkSubmission(item)
      const key = revisionOf(item)
      return withProcessLock(dir, async () => {
        const all = await list()
        const existing = all.find((e) => e.version === key)
        if (existing) return existing
        if (all.filter((e) => !e.decision).length >= maxOpen)
          throw new Error('Twelve proposals are awaiting a decision. Check their status before proposing another.')
        const entry: Entry = { version: key, title: item.review.title, submitted: epochMillisecondsNow() }
        await writeJson(file(key), item)
        await writeJson(index, [entry, ...all])
        return entry
      })
    },
    async receive(input: { version: string; decision: Decision }) {
      const reply = receipt.parse(input)
      return withProcessLock(dir, async () => {
        const all = await list()
        const entry = all.find((item) => item.version === reply.version)
        if (!entry) return false
        if (entry.decision) return JSON.stringify(entry.decision) === JSON.stringify(reply.decision)
        entry.decision = reply.decision
        await writeJson(index, all)
        replies?.cancel(reply.version)
        return true
      })
    },
  }
}
