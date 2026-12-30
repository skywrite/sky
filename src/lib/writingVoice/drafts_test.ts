import { mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { ToolHooks } from '#shared/models/Chat/ChatSession/mod.ts'
import { assert, test } from '#test'
import { writingDraftTools } from './draftChat.ts'
import { WritingDraftStore } from './drafts.ts'
import { currentDraftVersion, DraftVersionSchema, type WritingDraftView } from './draftTypes.ts'
import { failure, voiceFixture } from './testHelpers.ts'
import { createWritingVoiceTools } from './tools.ts'
import type { VoiceDraftInput } from './types.ts'

test('loading a saved version repairs old sent-mail links without losing the delivery record', () => {
  const receipt = { provider: 'gmail', sender: 'jane+work@example.com', target: 'alex@example.com', label: 'Alex' }
  const version = { version: 1, text: 'Atlas', author: 'sky', created: '', direction: '', accepted: false }
  const read = (url: string) => DraftVersionSchema.safeParse({ ...version, deliveries: [{ ...receipt, url }] })
  const legacy = 'https://mail.google.com/mail/u/jane%2Bwork%40example.com/#sent/abc123'
  const current = 'https://mail.google.com/mail/?authuser=jane%2Bwork%40example.com#all/abc123'
  assert({
    given: 'the old link, the current link, a different host and an extra query parameter',
    should: 'select the same sender and thread once and reject unrelated URLs',
    actual: [
      read(legacy).data?.deliveries,
      read(current).data?.deliveries,
      read(legacy.replace('mail.google.com', 'example.org')).success,
      read(current.replace('#all', '&other=1#all')).success,
    ],
    expected: [[{ ...receipt, url: current }], [{ ...receipt, url: current }], false, false],
  })
})

test('a slow AI revision cannot overwrite an owner edit and compaction preserves draft history', async () => {
  let finish: ((text: string) => void) | undefined
  let started: (() => void) | undefined
  const running = new Promise<void>((resolve) => {
    started = resolve
  })
  const f = await voiceFixture({
    draft: async () => {
      started!()
      return new Promise((resolve) => {
        finish = (draft) => resolve({ draft })
      })
    },
  })
  const store = new WritingDraftStore(f.voice, undefined, async () => 'Atlas Reply')
  try {
    const initial = await store.start(
      { meaning: 'The proposal is ready.', medium: 'Email' },
      'The proposal is ready.',
      'chat:sample',
    )
    const hooks = {
      context: { instructions: '', conversation: [{ role: 'user', content: 'Make the proposal warmer.' }] },
      writingDrafts: { list: () => [{ id: initial.id, turn: 1 }], focus: () => initial.id, link: async () => {} },
    } as unknown as ToolHooks
    const pending = writingDraftTools(hooks, store).draft({ meaning: initial.versions[0]!.text })
    await running
    await store.revise(initial.id, 1, 'The proposal is ready for Friday.', 'you', 'Include the agreed day.')
    finish!('I am glad the proposal is ready.')
    const result = await failure(pending)
    store.learn(initial.id)
    await store.idle()
    assert({
      given: 'an owner saves a newer draft while the writer is generating',
      should: 'reject the obsolete model result and learn only the owner’s saved edit',
      actual: [
        result.includes('draft changed'),
        currentDraftVersion(await store.require(initial.id)).text,
        (await store.learning.edits())[0]?.answer,
      ],
      expected: [true, 'The proposal is ready for Friday.', 'Include the agreed day.'],
    })
    await f.voice.compact()
    assert({
      given: 'learning examples compacted into rules',
      should: 'keep the full before/after history and explanation in the draft',
      actual: (await store.require(initial.id)).versions.map((v) => [v.text, v.explanation]),
      expected: [
        ['The proposal is ready.', undefined],
        ['The proposal is ready for Friday.', 'Include the agreed day.'],
      ],
    })
  } finally {
    await store.idle()
    await f.dispose()
  }
})

test('draft storage refuses paths outside its records, including symbolic links', async () => {
  const f = await voiceFixture()
  const store = new WritingDraftStore(f.voice, undefined, async () => 'Atlas Reply')
  try {
    const outside = path.join(f.root, 'outside')
    await mkdir(outside)
    await mkdir(path.join(f.store.dir), { recursive: true })
    await symlink(outside, path.join(f.store.dir, 'drafts'))
    const failed = await failure(store.start({ meaning: 'A mock draft.' }, 'A mock draft.', 'chat:sample'))
    assert({
      given: 'a drafts directory replaced with a symbolic link',
      should: 'refuse to follow it when saving a draft',
      actual: failed,
      expected: 'Draft files cannot be symbolic links.',
    })
  } finally {
    await f.dispose()
  }
})

test('an explanation saved with an edit survives a failed learning model and retries without another question', async () => {
  let fail = true
  let questions = 0
  const f = await voiceFixture({
    question: async () => {
      questions++
      throw new Error('No question should be needed.')
    },
    learn: async (example) => {
      if (fail) throw new Error('The model is temporarily unavailable.')
      return { scope: 'Email updates', text: example.answer! }
    },
  })
  const store = new WritingDraftStore(f.voice, undefined, async () => 'Atlas Reply')
  try {
    const draft = await store.start({ meaning: 'The draft is ready.' }, 'The draft is ready.', 'chat:sample')
    await store.revise(draft.id, 1, 'Please review the draft.', 'you', 'Say what I need the recipient to do.')
    store.learn(draft.id)
    await store.idle()
    const example = (await store.learning.edits(`draft:${draft.id}`))[0]!
    fail = false
    const learned = await store.learning.prepare(example.id)
    assert({
      given: 'the learning model fails after a direct edit is saved',
      should: 'retain the revision and exact explanation, then finish learning without repeating the question',
      actual: [
        currentDraftVersion(await store.require(draft.id)).text,
        example.answer,
        example.error,
        learned.lesson?.text,
        questions,
      ],
      expected: [
        'Please review the draft.',
        'Say what I need the recipient to do.',
        'The model is temporarily unavailable.',
        'Say what I need the recipient to do.',
        0,
      ],
    })
  } finally {
    await store.idle()
    await f.dispose()
  }
})

test('a draft Sky writes in chat has no record until the owner uses it, and a deleted record is written afresh', async () => {
  const f = await voiceFixture()
  const store = new WritingDraftStore(f.voice, undefined, async () => 'Atlas Reply')
  try {
    const links: { id: string; turn: number }[] = []
    let focus: string | undefined
    const hooks = {
      context: { instructions: '', conversation: [{ role: 'user', content: 'Tell Jane Doe the proposal is ready.' }] },
      writingDrafts: {
        list: () => links,
        focus: () => focus,
        link: async (id: string) => {
          links.push({ id, turn: 1 })
        },
      },
    } as unknown as ToolHooks
    const tools = writingDraftTools(hooks, store)
    const written = await tools.draft({ meaning: 'The proposal is ready.', medium: 'Email', recipient: 'Jane Doe' })
    const files = () => readdir(path.join(f.store.dir, 'drafts')).catch(() => [] as string[])
    assert({
      given: 'a new draft written through the chat tool',
      should: 'return its words under a provisional id, with no record, no link, and no file in the notebook',
      actual: [
        written.draft,
        written.unsaved,
        written.draftRevision,
        await store.get(written.draftId),
        links,
        await files(),
      ],
      expected: ['The proposal is ready.', true, 1, null, [], []],
    })
    const used = await store.adopt(
      store.initial({ meaning: written.draft }, written.draft, 'chat:sample', 'a'.repeat(32)),
    )
    links.push({ id: used.id, turn: 1 })
    focus = used.id
    await rm(path.join(f.store.dir, 'drafts', `${used.id}.md`))
    const afresh = await tools.draft({ meaning: 'The proposal is ready for Friday.' })
    assert({
      given: 'the selected draft’s file deleted from the notebook',
      should: 'write the requested words as a new draft instead of failing on the missing record',
      actual: [used.id.endsWith('_Atlas-Reply'), afresh.draft, afresh.unsaved, await files()],
      expected: [true, 'The proposal is ready for Friday.', true, []],
    })
  } finally {
    await store.idle()
    await f.dispose()
  }
})

test('asking Sky to revise an unsaved draft is its first use, and a failed revision saves nothing', async () => {
  let fail = true
  const f = await voiceFixture({
    draft: async (input) => {
      if (fail) throw new Error('The model is temporarily unavailable.')
      return { draft: `${input.meaning} Thank you for your patience.` }
    },
  })
  const store = new WritingDraftStore(f.voice, undefined, async () => 'Atlas Reply')
  try {
    const links: { id: string; turn: number }[] = []
    const hooks = {
      context: { instructions: '', conversation: [{ role: 'user', content: 'Make it warmer.' }] },
      writingDrafts: {
        list: () => links,
        focus: () => undefined,
        link: async (id: string, turn = 9) => {
          links.push({ id, turn })
        },
      },
    } as unknown as ToolHooks
    const shown: WritingDraftView = {
      ...store.initial({ meaning: 'The proposal is ready.' }, 'The proposal is ready.', 'chat:sample', 'a'.repeat(32)),
      turn: 1,
      unsaved: true,
    }
    const waiting = async () => (links.length ? [] : [shown])
    const tools = writingDraftTools(hooks, store, waiting)
    const files = () => readdir(path.join(f.store.dir, 'drafts')).catch(() => [] as string[])
    const edit = { instruction: 'Make it warmer.', draftId: shown.id, draftRevision: 1 }
    const failed = await failure(tools.draft(edit))
    const afterFailure = [await files(), links.length]
    const outdated = await failure(tools.draft({ meaning: 'Warmer.', draftId: shown.id, draftRevision: 2 }))
    fail = false
    const repeated = await failure(tools.draft(edit))
    const retry = writingDraftTools(hooks, store, waiting)
    const changedContext = await failure(
      retry.draft(edit, undefined, { ...shown.input, recipient: 'A different recipient' }),
    )
    const revised = await retry.draft(edit, undefined, shown.input)
    const saved = await store.require(revised.draftId!)
    assert({
      given: 'a revision requested for words with no record, first failing, then outdated, then succeeding',
      should: 'save nothing until the revision exists, then save the record where the words first appeared',
      actual: [
        failed.includes('temporarily unavailable'),
        afterFailure,
        outdated.includes('draft changed'),
        repeated.includes('already failed'),
        changedContext.includes('context changed'),
        revised.draftId?.endsWith('_Atlas-Reply'),
        revised.draftRevision,
        links,
        saved.versions.map((v) => [v.author, v.text, v.direction]),
        await files(),
      ],
      expected: [
        true,
        [[], 0],
        true,
        true,
        true,
        true,
        2,
        [{ id: revised.draftId, turn: 1 }],
        [
          ['sky', 'The proposal is ready.', ''],
          ['sky', 'The proposal is ready. Thank you for your patience.', 'Make it warmer.'],
        ],
        [`${revised.draftId}.md`],
      ],
    })
  } finally {
    await store.idle()
    await f.dispose()
  }
})

test('an edit the owner supplies in chat saves the unsaved draft it changes and teaches from that pair', async () => {
  const f = await voiceFixture()
  const store = new WritingDraftStore(f.voice, undefined, async () => 'Atlas Reply')
  try {
    const links: { id: string; turn: number }[] = []
    const hooks = {
      context: { instructions: '', conversation: [{ role: 'user', content: 'Use my wording.' }] },
      writingDrafts: {
        list: () => links,
        focus: () => undefined,
        link: async (id: string, turn = 9) => {
          links.push({ id, turn })
        },
      },
    } as unknown as ToolHooks
    const shown: WritingDraftView = {
      ...store.initial(
        { meaning: 'The draft is ready.' },
        'I wanted to let you know that the draft is ready.',
        'chat:sample',
        'b'.repeat(32),
      ),
      turn: 2,
      unsaved: true,
    }
    const tools = writingDraftTools(hooks, store, async () => (links.length ? [] : [shown]))
    const learned = (await tools.learn({
      source: 'chat:sample',
      medium: 'Email',
      recipient: 'Jane Doe',
      context: '',
      original: 'I wanted to let you know that the draft is ready.',
      revised: 'The draft is ready.',
    })) as { draftId: string; draftRevision: number }
    await store.idle()
    const saved = await store.require(learned.draftId)
    assert({
      given: 'the owner’s own edit of words that had no record, matched by their exact text',
      should: 'save the record with both versions at the turn the words appeared, and learn from that one pair',
      actual: [
        links,
        learned.draftRevision,
        saved.versions.map((v) => [v.author, v.text]),
        (await store.learning.edits(`draft:${learned.draftId}`)).map((edit) => [edit.original, edit.revised]),
      ],
      expected: [
        [{ id: learned.draftId, turn: 2 }],
        2,
        [
          ['sky', 'I wanted to let you know that the draft is ready.'],
          ['you', 'The draft is ready.'],
        ],
        [['I wanted to let you know that the draft is ready.', 'The draft is ready.']],
      ],
    })
  } finally {
    await store.idle()
    await f.dispose()
  }
})

test('words given to revise reach the writer in chat and in a terminal, with the request as direction', async () => {
  const inputs: VoiceDraftInput[] = []
  const f = await voiceFixture({
    draft: async (input) => {
      inputs.push(input)
      return { draft: 'The proposal is ready, and I would value your review.' }
    },
  })
  const store = new WritingDraftStore(f.voice, undefined, async () => 'Atlas Reply')
  try {
    const hooks = {
      context: { instructions: '', conversation: [{ role: 'user', content: 'Make my note to Jane warmer.' }] },
      writingDrafts: { list: () => [], focus: () => undefined, link: async () => {} },
    } as unknown as ToolHooks
    const run = (tools: Record<string, unknown>) =>
      (tools.me_voice as { execute: (input: unknown) => Promise<Record<string, unknown>> }).execute({
        action: 'draft',
        meaning: 'Make it warmer.',
        medium: 'Email',
        recipient: 'Jane Doe',
        original: 'The proposal is ready.',
      })
    const chat = await run(
      createWritingVoiceTools(store, { source: 'chat:sample', drafts: writingDraftTools(hooks, store) }),
    )
    const terminal = await run(createWritingVoiceTools(store, { source: 'terminal' }))
    assert({
      given: 'a request to revise words that no draft of the conversation holds, in chat and in a terminal',
      should: 'give the writer those words as the text to revise and the request as direction, never dropping them',
      actual: [
        inputs.map((input) => [input.meaning, input.context?.includes('Make it warmer.')]),
        [chat.success, chat.unsaved, terminal.success],
      ],
      expected: [
        [
          ['The proposal is ready.', true],
          ['The proposal is ready.', true],
        ],
        [true, true, true],
      ],
    })
  } finally {
    await store.idle()
    await f.dispose()
  }
})

test('me_voice validates draft attachments, persists them across revisions, and rejects missing files', async () => {
  const f = await voiceFixture()
  const store = new WritingDraftStore(f.voice, undefined, async () => 'Atlas PDF Reply')
  try {
    const attachmentsRoot = path.join(f.root, 'attachments')
    const dayFolder = path.join(attachmentsRoot, '2030', '04', '01')
    await mkdir(dayFolder, { recursive: true })
    const pdfPath = path.join(dayFolder, 'Atlas Report.pdf')
    await writeFile(pdfPath, '%PDF-1.4 synthetic report')

    const links: { id: string; turn: number }[] = []
    let unsaved: WritingDraftView[] = []
    const hooks = {
      context: { instructions: '', conversation: [{ role: 'user', content: 'Send Maya the report PDF.' }] },
      writingDrafts: {
        list: () => links,
        focus: () => links[0]?.id,
        link: async (id: string, turn = 1) => {
          links.push({ id, turn })
        },
      },
    } as unknown as ToolHooks
    const tools = writingDraftTools(hooks, store, async () => unsaved, { cwd: f.root, attachmentsRoot })

    const missing = await failure(
      tools.draft({
        meaning: 'Here is the PDF.',
        medium: 'Email',
        recipient: 'Maya Lin',
        attachments: [path.join(dayFolder, 'DoesNotExist.pdf')],
      }),
    )
    const created = await tools.draft({
      meaning: 'Here is the PDF.',
      medium: 'Email',
      recipient: 'Maya Lin',
      attachments: [pdfPath],
    })
    unsaved = [
      {
        ...store.initial(
          { meaning: 'Here is the PDF.', medium: 'Email', recipient: 'Maya Lin', attachments: created.attachments },
          created.draft,
          'chat:sample',
          created.draftId,
        ),
        turn: 1,
        unsaved: true,
      },
    ]
    // Simulate a later turn revising the draft without specifying attachments: preserves them.
    const revised = await writingDraftTools(hooks, store, async () => unsaved, { cwd: f.root, attachmentsRoot }).draft({
      draftId: created.draftId,
      draftRevision: 1,
      instruction: 'Make it warmer.',
    })
    const saved = await store.require(revised.draftId)
    // Explicitly passing empty attachments clears them on the saved draft.
    await writingDraftTools(hooks, store, async () => [], { cwd: f.root, attachmentsRoot }).draft({
      draftId: saved.id,
      draftRevision: saved.revision,
      instruction: 'Send without the file.',
      attachments: [],
    })
    const cleared = await store.require(saved.id)

    assert({
      given: 'a missing attachment path, then a real day-attachment PDF, a revision, and an explicit clear',
      should: 'refuse missing files, bind verified metadata and preview URL, preserve on revision, and clear on []',
      actual: [
        missing.includes('Could not attach DoesNotExist.pdf'),
        created.attachments?.map(({ name, size, url }) => ({ name, size, url })),
        saved.input.attachments?.map(({ name, url }) => ({ name, url })),
        cleared.input.attachments,
      ],
      expected: [
        true,
        [{ name: 'Atlas Report.pdf', size: 25, url: '/day/2030-04-01/files/Atlas%20Report.pdf' }],
        [{ name: 'Atlas Report.pdf', url: '/day/2030-04-01/files/Atlas%20Report.pdf' }],
        undefined,
      ],
    })
  } finally {
    await store.idle()
    await f.dispose()
  }
})

test('dismissing, restoring, and editing lessons keeps draft history intact and blocks stale or folded updates', async () => {
  const f = await voiceFixture()
  try {
    const example = await f.edited()
    const skipped = await f.learning.dismiss(example.id, example.revision)
    const afterSkip = [skipped.dismissed, (await f.learning.edits()).length, await f.drafts.learningIds()]
    const restored = await f.learning.restore(example.id, skipped.revision)
    const afterRestore = [
      restored.dismissed,
      Boolean(restored.question),
      (await f.learning.edits()).length,
      (await f.drafts.learningIds()).length,
    ]
    const answered = await f.learning.answer(example.id, restored.revision, { option: 0 })
    const edited = await f.learning.updateLesson(example.id, answered.revision, {
      text: 'Keep scheduling notes crisp and direct.',
      scope: 'Scheduling emails',
    })
    const staleEdit = await failure(
      f.learning.updateLesson(example.id, answered.revision, { text: 'Stale', scope: 'Email' }),
    )
    const forgotten = await f.learning.dismiss(example.id, edited.revision)
    const compactWhileForgotten = await f.voice.compact()
    const unforgotten = await f.learning.restore(example.id, forgotten.revision)
    await f.voice.compact()
    const foldedEdit = await failure(
      f.learning.updateLesson(example.id, unforgotten.revision, { text: 'Too late', scope: 'Email' }),
    )
    const foldedDismiss = await failure(f.learning.dismiss(example.id, unforgotten.revision))
    const rules = await f.store.rules()
    assert({
      given: 'an edit skipped, restored, answered, edited inline, forgotten, restored, and finally folded',
      should: 'toggle learning marks cleanly, keep edited wording through compaction, and refuse folded updates',
      actual: [
        afterSkip,
        afterRestore,
        edited.lesson,
        staleEdit.includes('changed'),
        [forgotten.dismissed, compactWhileForgotten.compacted],
        unforgotten.lesson,
        rules.text.includes('Keep scheduling notes crisp and direct.'),
        rules.text.includes('Scheduling emails'),
        foldedEdit.includes('writing rules'),
        foldedDismiss.includes('writing rules'),
      ],
      expected: [
        [true, 0, []],
        [undefined, true, 1, 1],
        { text: 'Keep scheduling notes crisp and direct.', scope: 'Scheduling emails' },
        true,
        [true, 0],
        { text: 'Keep scheduling notes crisp and direct.', scope: 'Scheduling emails' },
        true,
        true,
        true,
        true,
      ],
    })
  } finally {
    await f.dispose()
  }
})
