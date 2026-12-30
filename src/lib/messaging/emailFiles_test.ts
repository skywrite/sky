import { assert, test } from '#test'
import { attachmentPreviewUrl, mentionsAttachment } from './emailFiles.ts'

test('mentionsAttachment flags wording that promises a PDF or attachment and ignores negations and quotes', () => {
  assert({
    given: 'email bodies mentioning a PDF, generic attachment, negations, and quoted lines',
    should: 'detect real attachment mentions without false positives on negated or quoted prose',
    actual: [
      mentionsAttachment('Here you go — I put the Q1 load test results in one PDF.'),
      mentionsAttachment('Please see the attached summary before our call.'),
      mentionsAttachment('Sending Atlas-Report.pdf for your review.'),
      mentionsAttachment('The original emails had no PDF attachments. Talk tomorrow.'),
      mentionsAttachment('Sending this without an attachment for now.'),
      mentionsAttachment('> Please send the PDF\n\nSounds good, I will look at it tomorrow.'),
      mentionsAttachment('Hi Maya, could we move Thursday’s review to Tuesday?'),
    ],
    expected: [{ kind: 'pdf' }, { kind: 'file' }, { kind: 'pdf' }, null, null, null, null],
  })
})

test('attachmentPreviewUrl maps day attachment paths safely and rejects traversal or outside paths', () => {
  assert({
    given: 'day attachment paths inside the root, nested subdirectories, traversal, and unrelated files',
    should: 'return encoded /day/<date>/files/<rel> URLs only for valid day attachment files',
    actual: [
      attachmentPreviewUrl('/tmp/att/2030/04/01/Atlas Report.pdf', '/tmp/att'),
      attachmentPreviewUrl('/tmp/att/2030/04/01/nested/Chart.png', '/tmp/att'),
      attachmentPreviewUrl('/tmp/att/2030/04/01/../secret.pdf', '/tmp/att'),
      attachmentPreviewUrl('/tmp/other/2030/04/01/Atlas.pdf', '/tmp/att'),
      attachmentPreviewUrl('/Users/jane/Media/attachments/2030/04/01/Brief.pdf'),
    ],
    expected: [
      '/day/2030-04-01/files/Atlas%20Report.pdf',
      '/day/2030-04-01/files/nested/Chart.png',
      undefined,
      undefined,
      '/day/2030-04-01/files/Brief.pdf',
    ],
  })
})
