import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assert, test } from '#test'

test('The agent runtime has no assignment execution entry point', async () => {
  const violations: string[] = []
  const root = join(import.meta.dir, '../..')
  for (const dir of ['lib/agents', 'service/handler/agents', 'commands/all/agent']) {
    const paths = await readdir(join(root, dir), { recursive: true })
    for (const name of paths) {
      if (!name.endsWith('.ts') || name.endsWith('_test.ts')) continue
      const file = join(dir, name)
      const source = await readFile(join(root, file), 'utf8')
      if (
        /(?:#test|test)\/legacy(?:Assignments|Work)|\b(?:runAssignment|runAgentAssignments|runAgentWorkload|superviseAssignment|draftAssignment|createAssignmentRuntime|workAppWakes)\b/.test(
          source,
        )
      )
        violations.push(file)
    }
  }
  assert({
    given: 'the agent, service and command entry points',
    should: 'keep the pre-upgrade execution machinery confined to historical fixtures',
    actual: violations,
    expected: [],
  })
})
