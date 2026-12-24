import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { dayDir } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'
import { createPromises, type FindPromises, type PromiseEvidence } from './promises.ts'

const today = new PlainDate('2026-01-13')

const summary = (rows: string, done = 'Nothing yet.') => `---
type: summary
---

# Summary

## Commitments Made

| What | To | When |
| --- | --- | --- |
${rows}

## Done

${done}

## Where Things Stand

- Atlas is on track.
`

test('createPromises()', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sky-promises-'))
  const time = path.join(root, 'time')
  const write = async (day: string, text: string) => {
    const dir = path.join(time, dayDir(new PlainDate(day)))
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'summary.md'), text)
  }
  try {
    await write('2026-01-12', summary('| Send the **signed** quote | Jane Doe | Thursday |\n| Call the bank | - |  |'))
    await write('2025-12-01', summary('| Something from long ago | John Smith | |'))
    const seen: PromiseEvidence[] = []
    let found: Awaited<ReturnType<FindPromises>> = [
      {
        commitment: 0,
        line: 'You promised {to} the signed quote',
        todo: 'Send Jane Doe the signed quote',
        personal: false,
        due: '2026-01-15',
      },
      { commitment: 0, line: 'You promised {to} the quote again', todo: 'Again', personal: false, due: null },
      {
        commitment: 7,
        line: 'You promised {to} something nobody wrote down',
        todo: 'Nothing',
        personal: false,
        due: null,
      },
      { commitment: 0, line: 'You promised somebody something', todo: 'Nothing', personal: false, due: null },
    ]
    const promises = createPromises({
      file: path.join(root, 'state/promises.json'),
      notebook: root,
      timeDir: time,
      today: () => today,
      find: async (evidence) => {
        seen.push(evidence)
        return found
      },
    })
    const first = await promises.open()
    await promises.settled()
    const read = await promises.open()
    await promises.settled()
    assert({
      given: 'two weeks of summaries with one commitment to a named person',
      should: 'hand over that row, with what the day says was done and where things stood',
      actual: seen,
      expected: [
        {
          commitments: [
            {
              day: '2026-01-12',
              words: 'Send the signed quote',
              to: 'Jane Doe',
              due: 'Thursday',
              file: 'time/2026/01-12/summary.md',
            },
          ],
          days: [{ day: '2026-01-12', done: 'Nothing yet.', standing: '- Atlas is on track.' }],
        },
      ].map((evidence) => ({
        ...evidence,
        commitments: evidence.commitments.map((each) => ({ ...each, file: seen[0]!.commitments[0]!.file })),
      })),
    })
    assert({
      given: 'answers that repeat a promise, name none or leave out who it was made to',
      should: 'keep the one that stands on a recorded commitment, and say how far the summaries go',
      actual: [first.promises, read.through, read.promises.map(({ line, due }) => [line, due])],
      expected: [[], '2026-01-12', [['You promised {to} the signed quote', '2026-01-15']]],
    })

    found = []
    await write('2026-01-13', summary('', '- Sent the signed quote to Jane.'))
    const meanwhile = await promises.open()
    await promises.settled()
    assert({
      given: 'a new summary that says it was done',
      should: 'keep the promise until that summary has been read, then drop it',
      actual: [meanwhile.promises.length, (await promises.open()).promises.length, seen.length],
      expected: [1, 0, 2],
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
