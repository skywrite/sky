import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fixture, note } from '#lib/upgrade/fixtures.ts'
import { migrationPrompt, review } from '#lib/upgrade/review.ts'
import { digest, recordCheckpoint, setPolicy } from '#lib/upgrade/state.ts'
import { report } from '#lib/upgrade/status.ts'
import { workstreamStoragePaths } from '#lib/workstreams/storagePaths.ts'
import { assert, test } from '#test'
import { acknowledgeAppWakes, wakeContext } from './appWake.ts'
import { stageAgentContext } from './upgradeContext.ts'
import { pendingUpgradeWakes } from './upgradeWakes.ts'
import { agentWorkspace, agentWorkspaceKey } from './work/assignmentWorkspace.ts'
import { registerBuild } from './work/serverBuild.ts'
import { AssignmentStore } from './work/store.ts'

test('A guest migration can identify missed app improvements without editing the notebook or live release', async () => {
  await fixture(
    async ({ base, install }) => {
      const local = join(install.home, '.sky')
      const config = {
        DIR_HOME: install.home,
        DIR_CODE: install.code,
        DIR_BASE: install.notebook,
        DIR_STATE: join(install.home, 'data/state'),
        DIR_SKY_LOCAL: local,
      }
      const { dir, stateDir } = workstreamStoragePaths(config)
      const store = new AssignmentStore(dir, stateDir, install.notebook)
      store.agentConfigFile = join(local, 'config.jsonc')
      await note(local, 'config.jsonc', JSON.stringify({ agent: { name: 'Atlas', role: 'Review proofs' } }))
      await setPolicy(install, { mode: 'autonomous', migrate: true })
      const scratch = join(install.home, 'scratch')
      const book = join(scratch, 'book')
      await mkdir(book, { recursive: true })
      await agentWorkspace(local).saveNote('The editing tool used to be unavailable.')
      const turn = { at: '2026-03-02 10:00', text: 'Add cropping.', reply: 'The handoff failed.' }
      await note(
        stateDir,
        'agent-chat.json',
        JSON.stringify([
          { turn, answered: true, document: { body: 'attachment contents' } },
          { turn: { ...turn, text: 'uncommitted' }, pending: {} },
          { turn: { ...turn, text: 'private receipt' }, appReceipt: true },
        ]),
      )
      const version = 'a'.repeat(64)
      const release = join(local, 'app-servers/proofs/releases', version)
      const saved = await registerBuild(
        local,
        'proofs',
        {
          title: 'Proofs',
          summary: 'Review draft prints.',
          version,
          sources: [
            ['server.ts', 'const crop = false'],
            ['data.json', 'private data'],
          ],
        },
        agentWorkspaceKey,
      )
      await symlink(store.agentConfigFile, join(release, 'linked.ts'))
      const agentContext = await stageAgentContext(install, scratch, config)
      if (!agentContext) throw new Error('Expected agent context')
      const contents = await readFile(agentContext.file, 'utf8')
      const range = { buildHead: base, target: base, lastMigratedHead: base }
      const finding = { app: 'proofs', opportunity: 'Enable cropping.', evidence: 'The editor now supports cropping.' }
      const response = {
        complete: true,
        summary: 'No format changes.',
        improvements: [
          finding,
          { ...finding, app: 'unknown' },
          { ...finding, workId: 'other' },
          { ...finding, app: null },
        ],
      }
      let prompt = ''
      const assess = (guest: boolean) =>
        review(
          install.code,
          range,
          {
            candidate: install.code,
            scratch,
            book,
            agentContext: guest ? agentContext : undefined,
          },
          [],
          async (ws) => {
            prompt = migrationPrompt(ws)
            await writeFile(ws.resultPath, JSON.stringify(response))
          },
        )
      const personal = await assess(false)
      const personalPrompt = prompt
      const evaluated = await assess(true)
      assert({
        given: 'a registered app in a guest upgrade',
        should: 'review error presentation and retry safety only when evaluating the agent’s staged app evidence',
        actual: [
          personalPrompt.includes('raw diagnostics'),
          prompt.includes('raw diagnostics'),
          prompt.includes('unsafe retries'),
        ],
        expected: [false, true, true],
      })
      assert({
        given: 'a compatible build, an answered request, private data and a link outside the release',
        should: 'supply only selected evidence in guest scratch and reject invented targets or authority',
        actual: [
          await stageAgentContext({ ...install, headless: false }, scratch, config),
          personal.improvements,
          personalPrompt.includes('agent-context.json'),
          prompt.includes('agent-context.json'),
          prompt.includes('earlier upgrades'),
          contents.includes(turn.text),
          contents.includes(turn.reply),
          contents.includes('editing tool'),
          /uncommitted|private receipt|attachment contents/.test(contents),
          (await readdir(scratch)).filter((file) => file.startsWith('app-')),
          await readFile(join(scratch, 'app-proofs-server.ts'), 'utf8'),
          evaluated.improvements,
          await readdir(book),
        ],
        expected: [
          undefined,
          undefined,
          false,
          true,
          true,
          true,
          true,
          true,
          false,
          ['app-proofs-server.ts'],
          'const crop = false',
          [
            { ...finding, key: 'atlas', revision: saved.revision },
            { ...finding, app: null, key: 'atlas' },
          ],
          [],
        ],
      })
      const plan = { range, ...evaluated, before: '', after: '', edits: [] }
      const id = digest(JSON.stringify(plan))
      await note(install.state, 'plans/' + id + '.json', JSON.stringify({ id, ...plan }))
      const pending = () => pendingUpgradeWakes(install, store)
      await report(install, 'updated', 'Code only', base, undefined, { migratePending: true })
      const boot = await pending()
      await report(install, 'updated', 'Verified', base, id)
      const unverified = await pending()
      await recordCheckpoint(install, base)
      const ready = await pending()
      await acknowledgeAppWakes(ready.slice(1))
      const retry = await pending()
      const registration = join(local, 'app-servers/proofs.json')
      const original = await readFile(registration, 'utf8')
      await writeFile(registration, JSON.stringify({ ...saved.spec, workId: 'new-owner' }))
      const replaced = await pending()
      await writeFile(registration, original)
      await report(install, 'restored', 'Rollback', base)
      const rolledBack = await pending()
      await report(install, 'updated', 'Verified again', base, id)
      await acknowledgeAppWakes(retry)
      assert({
        given: 'a verified update, a partial delivery, a re-registration, a rollback and a repeated report',
        should: 'deliver each unchanged target only until its owner saves a result, without simulating a click',
        actual: [boot, unverified, ready.length, wakeContext(retry), replaced, rolledBack, await pending()],
        expected: [[], [], 2, { upgradeReview: [{ target: base, ...finding }] }, [], [], []],
      })
    },
    undefined,
    { headless: true },
  )
})
