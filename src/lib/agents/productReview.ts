import { Lexer, type Tokens } from 'marked'
import { z } from 'zod'
import type { AssignmentDetails } from './assignments.ts'
import { photoPath } from './folders/protocol.ts'

const cell = z.string().max(24000)
export const ProductList = z
  .array(
    z.strictObject({
      name: z.string().min(1).max(200),
      seller: cell,
      price: cell,
      match: cell,
      concern: cell,
      recommendation: cell,
      folder: cell,
      photo: z.string().refine(photoPath).optional(),
      uncertainPhoto: z.boolean().optional(),
    }),
  )
  .min(1)
  .max(1000)
export type Product = z.infer<typeof ProductList>[number]

// Keep all cells as text. A photo is an exact relative name in a linked folder, never a Markdown image or a URL.
const value = (cell?: Tokens.TableCell) => (cell?.text ?? '').trim().replace(/^(?:\*\*(.*)\*\*|`([^`]+)`)$/, '$1$2')
const headings = (table: Tokens.Table) => table.header.map((cell) => value(cell).toLowerCase())

const photo = (path: string) => (photoPath(path) ? path : undefined)

function evidenceRows(table: Tokens.Table) {
  const columns = headings(table)
  const file = columns.findIndex((label) => /^(?:file|photo|screenshot)(?: in .+)?$/.test(label))
  const evidence = columns.findIndex((label) => /^(?:visible )?evidence$/.test(label))
  if (file < 0 || evidence < 0) return
  const prefix = value(table.header[file]).match(/ in `([^`]+)\/`$/i)?.[1]
  return table.rows.map((row) => ({
    photo: photo((prefix ? prefix + '/' : '') + value(row[file])),
    evidence: value(row[evidence]).toLowerCase(),
  }))
}

// Older reports put file names and observations in a second table or a list. Only join unique evidence.
// A single remaining row can be offered for visual confirmation when every other row agrees in order.
function attachEvidence(products: Product[], rows: { photo?: string; evidence: string }[]) {
  if (
    rows.length !== products.length ||
    rows.some((row) => !row.photo) ||
    new Set(rows.map((row) => row.photo)).size !== rows.length
  )
    return
  const matches = products.map(({ name, seller }) => {
    const words = [name.split(',')[0], seller.replace(/\s*\(verified\)$/i, '').replace(/^ad on /i, '')]
      .map((word) => word.trim().toLowerCase())
      .filter((word) => word.length >= 4)
    return rows.filter((row) => words.some((word) => row.evidence.includes(word)))
  })
  for (const [i, options] of matches.entries()) {
    if (options.length === 1 && matches.filter((other) => other.includes(options[0])).length === 1)
      products[i].photo = options[0].photo
  }
  const missing = products.findIndex((product) => !product.photo)
  if (
    products.length >= 3 &&
    missing >= 0 &&
    !matches[missing].length &&
    products.every((product, i) => i === missing || product.photo === rows[i].photo)
  ) {
    products[missing].photo = rows[missing].photo
    products[missing].uncertainPhoto = true
  }
}

// An interim table can change within a single project revision. Use its exact feedback
// revision for both the photo endpoint and any choices, even as the next attempt starts.
export function productReport(item: AssignmentDetails) {
  if (
    item.steeringRevision &&
    item.preview?.report &&
    (item.invitations?.length || item.status === 'working' || item.status === 'queued')
  )
    return { text: item.preview.report, revision: item.steeringRevision, preview: true }
  return { text: item.draft, revision: item.revision, preview: false }
}

// Older guests can ask for access in prose. A written answer cannot change network permissions.
export function asksForWebAccess(question: string) {
  return /\b(?:permission|access|allow|enable|authorize)\b[^?\n]{0,80}\b(?:web|websites?|internet|urls?|sites?|browser|browsing)\b|\b(?:web|website|internet|browser|browsing) access\b/i.test(
    question,
  )
}

// A follow-up asking for measurements or missing information still gets photos, but needs a written answer.
export function asksForProductChoices(question: string) {
  return /\b(?:which|what|should|choose|pick|select|want|would)\b[^?\n]{0,240}\b(?:research|pursue|pass|investigate|keep|look into|follow up)\b/i.test(
    question,
  )
}

/** Project a photo-based product report into cards without changing the reviewed draft or its revision. */
export function productReview(draft: string): Product[] | undefined {
  if (!draft.includes('|') || draft.includes('[-') || draft.includes('{+')) return
  const tokens = Lexer.lex(draft)
  const tables = tokens.filter((token): token is Tokens.Table => token.type === 'table')
  const candidates = tables.filter((table) => {
    const labels = headings(table)
    return (
      labels.some((label) => /^(item|product)$/.test(label)) &&
      labels.some((label) => /^(seller|seller shown|price|retailer)$/.test(label))
    )
  })
  if (candidates.length !== 1) return
  const table = candidates[0]
  const labels = headings(table)
  const products: Product[] = table.rows.map((row) => {
    const get = (...names: string[]) => value(row[labels.findIndex((name) => names.includes(name))])
    return {
      name: get('product', 'item'),
      seller: get('seller', 'seller shown', 'retailer'),
      price: get('price', 'price and stock'),
      match: get('match'),
      concern: get('concerns', 'red flags', 'caveat'),
      recommendation: get('recommendation', 'suggestion'),
      folder: get('folder'),
      photo: photo(get('photo', 'file', 'screenshot')),
    }
  })
  if (!products.length || products.length > 1000 || products.some((p) => !p.name || p.name.length > 200)) return
  if (!products.some((p) => p.photo)) {
    const evidence = tables
      .filter((t) => t !== table)
      .map(evidenceRows)
      .filter((rows) => rows?.length === products.length)
    for (const token of tokens) {
      if (token.type !== 'list' || token.items.length !== products.length) continue
      const rows = (token as Tokens.List).items.map(({ text }) => {
        const files = [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]).filter(photoPath)
        return {
          photo: files.length === 1 ? files[0] : undefined,
          evidence: text.replace(/`[^`]*`/g, '').toLowerCase(),
        }
      })
      if (rows.every((row) => row.photo)) evidence.push(rows)
    }
    if (evidence.length === 1 && evidence[0]) attachEvidence(products, evidence[0])
  }
  return products.some((p) => p.photo) ? products : undefined
}
