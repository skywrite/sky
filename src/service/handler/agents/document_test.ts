import { zipSync, strToU8 } from 'fflate'
import { agentDocument, documentBytes, documentCharacters } from '#lib/agents/document.ts'
import { assert, test } from '#test'
import { previewDocument } from './document.ts'

function word(body: string) {
  return new File(
    [
      zipSync({
        'word/document.xml': strToU8(
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
            body +
            '</w:body></w:document>',
        ),
        'word/comments.xml': strToU8('private comment'),
      }),
    ],
    'Sample.docx',
  )
}

test('a document preview includes the current wording and skips deleted text and comments', async () => {
  const data = await previewDocument(
    word(
      '<w:p><w:r><w:t>Terms &amp; dates</w:t></w:r></w:p>' +
        '<w:p><w:del><w:r><w:t>old term</w:t></w:r></w:del><w:ins><w:r><w:t>replacement</w:t></w:r></w:ins></w:p>',
    ),
  )
  assert({
    given: 'a Word file with tracked changes and a comment',
    should: 'extract only visible body text and the name',
    actual: data,
    expected: { name: 'Sample.docx', text: 'Terms & dates\nreplacement' },
  })
})

test('PDF text is extracted locally', async () => {
  const stream = 'BT /F1 12 Tf 10 20 Td (Sample agreement) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
  ]
  let pdf = '%PDF-1.4\n'
  let table = 'xref\n0 6\n0000000000 65535 f \n'
  for (const [index, obj] of objects.entries()) {
    table += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
    pdf += String(index + 1) + ' 0 obj\n' + obj + '\nendobj\n'
  }
  pdf += table + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n'
  assert({
    given: 'a one-page text PDF',
    should: 'preview the same text the agent will see',
    actual: await previewDocument(new File([pdf], 'Example.PDF')),
    expected: { name: 'Example.PDF', text: 'Sample agreement' },
  })
})

test('unsupported, unreadable or oversized attachments fail without a partial preview', async () => {
  const values = [
    new File(['bad'], 'Example.docx'),
    new File(['\0binary'], 'Example.txt'),
    new File(['text'], 'Example.exe'),
    new File(['   '], 'Empty.md'),
    new File(['x'.repeat(documentCharacters + 1)], 'Long.md'),
    new File([new Uint8Array(documentBytes + 1)], 'Long.txt'),
    word('<w:p><w:t>' + 'x'.repeat(4 * 1024 * 1024) + '</w:t></w:p>'),
  ]
  const accepted = await Promise.all(
    values.map((file) =>
      previewDocument(file).then(
        () => true,
        () => false,
      ),
    ),
  )
  assert({
    given: 'invalid files and a path masquerading as a name',
    should: 'reject them before sending',
    actual: [accepted.some(Boolean), agentDocument.safeParse({ name: '../outside.txt', text: 'text' }).success],
    expected: [false, false],
  })
})
