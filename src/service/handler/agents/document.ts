import { agentDocument, documentBytes, documentCharacters, documentName } from '#lib/agents/document.ts'
import { AgentError } from '#lib/agents/host.ts'

const tooLong = 'The document exceeds 60,000 characters. Attach a shorter version or paste the relevant section.'
const utf8 = new TextDecoder('utf-8', { fatal: true })

export async function wordText(bytes: Uint8Array) {
  const [{ unzipSync }, { SaxesParser }] = await Promise.all([import('fflate'), import('saxes')])
  const part = 'word/document.xml'
  let found = false
  let count = 0
  const xml = unzipSync(bytes, {
    filter(entry) {
      if (++count > 5000) throw new Error('Too many parts')
      if (entry.name !== part) return false
      if (found || entry.originalSize > 4 * 1024 * 1024) throw new Error('Invalid document body')
      found = true
      return true
    },
  })[part]
  if (!xml) throw new Error('No document body')
  // Read the current main story only. Never resolve external relationships or include deleted revisions.
  const parser = new SaxesParser({ xmlns: true })
  const pieces: string[] = []
  let hidden = 0
  let capture = false
  const word = (uri: string) =>
    uri === 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' ||
    uri === 'http://purl.oclc.org/ooxml/wordprocessingml/main'
  parser.on('doctype', () => {
    throw new Error('Unexpected document type')
  })
  parser.on('opentag', ({ local, uri }) => {
    if (!word(uri)) return
    if (local === 'del' || local === 'moveFrom') hidden++
    if (hidden) return
    if (local === 't') capture = true
    if (local === 'tab') pieces.push('\t')
    if (local === 'br' || local === 'cr') pieces.push('\n')
  })
  parser.on('closetag', ({ local, uri }) => {
    if (!word(uri)) return
    if (local === 'del' || local === 'moveFrom') hidden--
    if (local === 't') capture = false
    if (!hidden && local === 'p') pieces.push('\n')
  })
  const append = (value: string) => {
    if (capture && !hidden) pieces.push(value)
  }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.write(utf8.decode(xml)).close()
  return pieces.join('')
}

async function pdfText(bytes: Uint8Array) {
  const { getDocumentProxy, extractText } = await import('unpdf')
  const pdf = await getDocumentProxy(bytes)
  try {
    if (pdf.numPages > 100) throw new AgentError('Choose a PDF of up to 100 pages or paste the relevant section.')
    let text = ''
    for (let page = 1; page <= pdf.numPages; page++) {
      const result = await extractText(pdf, { pages: [page], mergePages: true })
      text += (page === 1 ? '' : '\n\n') + result.text
      if (text.length > documentCharacters) throw new AgentError(tooLong)
    }
    return text
  } finally {
    await pdf.loadingTask.destroy()
  }
}

/** Preview locally in the owner's installation. No original files, paths or model calls. */
export async function previewDocument(file: File) {
  const parsed = documentName.safeParse(file.name)
  if (!parsed.success) throw new AgentError('Choose a PDF, DOCX, Markdown or text file with a short filename.')
  if (file.size > documentBytes) throw new AgentError('Choose a document up to 8 MB or paste the relevant section.')
  const name = parsed.data
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const ext = name.toLowerCase().split('.').pop()
    const text = (
      ext === 'docx' ? await wordText(bytes) : ext === 'pdf' ? await pdfText(bytes) : utf8.decode(bytes)
    ).trim()
    if (text.length > documentCharacters) throw new AgentError(tooLong)
    return agentDocument.parse({ name, text })
  } catch (error) {
    if (error instanceof AgentError) throw error
    throw new AgentError(
      'Sky couldn’t read the text. Choose an unlocked document with selectable text or paste it here.',
    )
  }
}
