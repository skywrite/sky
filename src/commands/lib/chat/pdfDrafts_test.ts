import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { assert, test } from '#test'
import { pdfDraftModelOutput } from './pdfDrafts.ts'

test('pdfDraftModelOutput', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sky-pdf-drafts-test-'))
  try {
    const pdfPath = path.join(dir, 'Atlas-Report.pdf')
    await writeFile(pdfPath, '%PDF-1.4 draft')
    const draft = { success: true, pdfPath, missingImages: [], draft: true }

    const shown = await pdfDraftModelOutput({ output: draft })
    assert({
      given: 'a draft',
      should: 'attach its PDF for the model after the result',
      actual:
        shown.type === 'content'
          ? shown.value.map((part) =>
              part.type === 'file'
                ? { type: part.type, mediaType: part.mediaType, data: part.data }
                : { type: part.type, text: 'text' in part ? part.text.startsWith(JSON.stringify(draft)) : false },
            )
          : shown,
      expected: [
        { type: 'text', text: true },
        {
          type: 'file',
          mediaType: 'application/pdf',
          data: { type: 'data', data: Buffer.from('%PDF-1.4 draft').toString('base64') },
        },
      ],
    })

    const saved = { success: true, pdfPath, missingImages: [] }
    assert({
      given: 'a final save',
      should: 'pass the result through as JSON',
      actual: await pdfDraftModelOutput({ output: saved }),
      expected: { type: 'json', value: saved },
    })

    const gone = { ...draft, pdfPath: path.join(dir, 'missing.pdf') }
    const missing = await pdfDraftModelOutput({ output: gone })
    assert({
      given: 'a draft whose file is gone',
      should: 'say the pages could not be shown',
      actual:
        missing.type === 'json' &&
        typeof missing.value === 'object' &&
        missing.value !== null &&
        'warning' in missing.value
          ? String(missing.value.warning).startsWith("The draft's pages could not be shown")
          : missing,
      expected: true,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
