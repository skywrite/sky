import { readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { exists } from '#shared/fs/mod.ts'
import DecisionDocument from '#shared/models/Decision/mod.ts'
import { dayFile, readDay } from '#shared/nbfs/mod.ts'
import { assert, test } from '#test'
import { futureFixture } from './testHelpers.ts'

test('Record a call outside the wizard, preserving the notebook and the unfinished analysis', async () => {
  const f = await futureFixture()
  try {
    const run = await f.wizard.start({ statement: 'Who leads sales?', decided: false })
    await f.settled(run.id)
    const answers = { frame: 1, care: 'full', category: 'Personal', wants: [1, 2], call: 2 }
    const { open } = await f.wizard.progress(run.id, { answers, step: 'answer' })
    const name = open!
    const entry = f.store.notebook()!.decisions.find(name)!
    const before = await readFile(entry.path, 'utf8')
    const edited =
      before
        .replace('---\n', '---\n# A comment\ncustom: keep\n')
        .replace('target:\n', 'target: 2030-07-01\n')
        .replaceAll('2030-06-18', '2030-05-01') + '\n\n## Extra\n\nMy own **notes**.\n'
    await writeFile(entry.path, edited)
    f.store.notebook()!.decisions.set(entry.path, edited)
    const { decision } = await f.store.decision(name)
    const route = `/decision/${name}/decide`
    const input = {
      revision: decision.revision,
      decision: 'Rotate leads.',
      why: 'We need coverage.',
      when: '2030-05-17',
      inForce: true,
      firstStep: 'Publish the schedule',
    }
    const day = (ymd: string) => path.join('time', dayFile(ymd))
    await f.tracking.put(
      day(input.when),
      '---\ntz: America/New_York\nstarted: 08:00\n---\n\n# 2030-05-17\n\n## Personal Complete\n-\n',
    )
    const saved = await f.post(route, input)
    const detail = await (await f.app.request(`/decision/${name}`)).json()
    const file = path.join(f.root, detail.decision.file)
    const content = await readFile(file, 'utf8')
    const doc = DecisionDocument.fromMarkdown(content)
    const made = await readDay(input.when, f.store.dirs.timeDir)
    const today = await readDay('2030-06-18', f.store.dirs.timeDir)
    assert({
      given: 'a choice made outside the wizard and recorded later, after manual edits',
      should: 'keep the name, notes, first date, category, analysis and recoverable original, and end the wizard',
      actual: [
        saved.status,
        (await saved.json()).warnings,
        detail.decision.file,
        detail.decision.state,
        doc.identified?.date,
        doc.decided?.date,
        doc.decided?.timezone,
        doc.target,
        doc.firstStep,
        content.includes('## Decision\n\nRotate leads.\n\nBecause: We need coverage.'),
        content.includes('## Options being weighed'),
        content.includes('# A comment'),
        doc.yaml.custom,
        content.includes('My own **notes**.'),
        await exists(entry.path),
        (await readFile(path.join(f.store.dirs.trashDir, path.basename(entry.path)), 'utf8')) === edited,
        made.lists.find((list) => list.items.some((item) => item.includes(`decisions/${name} -> Decided`)))?.title,
        today.lists.find((list) => list.items.includes(`[Publish the schedule](/future/decisions/${name})`))?.title,
        (await f.wizard.list()).length,
        detail.weighing.run,
        detail.weighing.recordedSeparately,
        detail.weighing.answers,
        f.items.length,
        (await f.post(route, input)).status,
        (await f.post(`/decisions/wizard/${run.id}/progress`, { answers, step: 'call' })).status,
      ],
      expected: [
        200,
        [],
        `decisions/2030/in-force/05/${name}.md`,
        'inForce',
        '2030-05-01',
        '2030-05-17',
        'America/New_York',
        undefined,
        input.firstStep,
        true,
        true,
        true,
        'keep',
        true,
        false,
        true,
        'Personal Complete',
        'Personal Todos',
        0,
        null,
        true,
        answers,
        0,
        409,
        404,
      ],
    })
  } finally {
    await f.dispose()
  }
})

test('Mark as decided follows the original day entry even when the wizard and an older client disagree', async () => {
  const f = await futureFixture()
  try {
    const run = await f.wizard.start({ statement: 'Who leads sales?', decided: false })
    await f.settled(run.id)
    const answers = { frame: 1, care: 'full', category: 'Personal' }
    const { open } = await f.wizard.progress(run.id, { answers, step: 'wants' })
    await f.wizard.progress(run.id, { answers: { ...answers, category: 'Professional' }, step: 'answer' })
    const { decision, today } = await f.store.decision(open!)
    const saved = await f.post(`/decision/${open}/decide`, {
      revision: decision.revision,
      decision: 'Rotate leads.',
      when: today,
      category: 'Professional',
      firstStep: 'Share the roster',
    })
    const day = await readDay(today, f.store.dirs.timeDir)
    const listFor = (words: string) => day.lists.find((list) => list.items.some((item) => item.includes(words)))?.title
    assert({
      given: 'a personal entry followed by a different choice in a draft and a stale category in the request',
      should: 'keep both the decision and first step in Personal without adding category metadata',
      actual: [
        saved.status,
        listFor(`decisions/${open} -> Identified`),
        listFor(`decisions/${open} -> Decided`),
        listFor('Share the roster'),
        f.store.notebook()!.decisions.find(open!)!.value.yaml.category,
      ],
      expected: [200, 'Personal Complete', 'Personal Complete', 'Personal Todos', undefined],
    })
  } finally {
    await f.dispose()
  }
})

test('A direct decision save refuses stale inputs and destination collisions without changing files', async () => {
  const f = await futureFixture()
  try {
    const { decision } = await f.store.decision('Which-Race')
    const route = '/decision/Which-Race/decide'
    const input = { revision: decision.revision, when: '2030-06-17', decision: 'Enter the city race.' }
    const file = path.join(f.root, decision.file)
    const old = await readFile(file, 'utf8')
    const destination = await f.tracking.put('decisions/2030/decided/06/Which-Race.md', 'Another record')
    const status = async (patch: object) => (await f.post(route, { ...input, ...patch })).status
    const failures = await Promise.all([
      status({ decision: ' ' }),
      status({ when: '2030-06-19' }),
      status({ when: '2030-02-30' }),
      status({ firstStep: ' ' }),
      status({}),
    ])
    await writeFile(file, old + 'Hand edit.')
    assert({
      given: 'a pending file edited outside Sky, invalid fields, an occupied destination and a cross-site request',
      should: 'refuse each save and preserve both files',
      actual: [
        failures,
        await status({ inForce: true }),
        (await f.post(route, input, { origin: 'https://example.com' })).status,
        await readFile(file, 'utf8'),
        await readFile(destination, 'utf8'),
      ],
      expected: [[400, 400, 400, 400, 409], 409, 403, old + 'Hand edit.', 'Another record'],
    })
  } finally {
    await f.dispose()
  }
})

test('Simultaneous saves of an open decision from the list and the detail page write just once', async () => {
  const f = await futureFixture()
  try {
    const { decision } = await f.store.decision('Which-Race')
    const input = { revision: decision.revision, when: '2030-06-18', decision: 'Enter the city race.' }
    const saves = await Promise.all(
      [false, true].map((inForce) => f.post('/decision/Which-Race/decide', { ...input, inForce })),
    )
    const today = await readFile(path.join(f.root, 'time', dayFile(input.when)), 'utf8')
    assert({
      given: 'two saves naming different destinations',
      should: 'make one call and write just one day line',
      actual: [
        saves.map((r) => r.status).sort(),
        today.split('decisions/Which-Race -> Decided').length - 1,
        (await f.store.report()).decisions.filter((item) => item.name === decision.name).length,
      ],
      expected: [[200, 409], 1, 1],
    })
  } finally {
    await f.dispose()
  }
})
