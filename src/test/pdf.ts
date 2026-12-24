/** A real PDF with ASCII text, a full-page raster (null), or both on one page. */
export function samplePdf(pages: (string | null | { imageWithText: string })[]): Uint8Array<ArrayBuffer> {
  const kids = pages.map((_, i) => 5 + 2 * i + ' 0 R').join(' ')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' + kids + '] /Count ' + pages.length + ' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 4 >>\nstream\nAABB\nendstream',
  ]
  for (const [i, page] of pages.entries()) {
    const text = typeof page === 'string' ? page : page?.imageWithText
    let content = typeof page === 'string' ? '' : 'q 612 0 0 792 0 0 cm /Scan Do Q\n'
    if (text) {
      const lines = text.split('\n').map((line) => '(' + line.replace(/[()\\]/g, '\\$&') + ') Tj T*')
      content += 'BT /F1 6 Tf 7 TL 30 760 Td ' + lines.join(' ') + ' ET'
    }
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> /XObject << /Scan 4 0 R >> >> /Contents ' +
        (6 + 2 * i) +
        ' 0 R >>',
      '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
    )
  }
  const count = objects.length + 1
  let body = '%PDF-1.4\n'
  let table = 'xref\n0 ' + count + '\n0000000000 65535 f \n'
  for (const [i, item] of objects.entries()) {
    table += String(body.length).padStart(10, '0') + ' 00000 n \n'
    body += i + 1 + ' 0 obj\n' + item + '\nendobj\n'
  }
  return new TextEncoder().encode(
    body + table + 'trailer\n<< /Size ' + count + ' /Root 1 0 R >>\nstartxref\n' + body.length + '\n%%EOF\n',
  )
}
