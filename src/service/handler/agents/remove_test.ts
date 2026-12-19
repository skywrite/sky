import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from '#test'
import { trashAgent } from './remove.ts'

test('a failed move returns the folders already moved into Trash', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sky-trash-agent-'))
  try {
    const trash = join(root, 'trash')
    const notebook = join(root, 'notes/agents/atlas')
    const data = join(root, 'data/agents/atlas')
    for (const dir of [notebook, data]) {
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'original'), dir)
    }
    const result = await trashAgent(
      { DIR_BASE: notebook, DIR_USER_DATA: data, DIR_SKY_LOCAL: join(root, 'missing/agents/atlas') },
      trash,
    ).catch((error) => error.message)
    assert({
      given: 'a missing runtime after moving the notebook and data',
      should: 'explain the failure, restore both folders and leave no empty Trash entry',
      actual: [
        result.includes('atlas'),
        await readFile(join(notebook, 'original'), 'utf8'),
        await readFile(join(data, 'original'), 'utf8'),
        await readdir(trash),
      ],
      expected: [true, notebook, data, []],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
